import { assert } from "./lib/cli.ts";
import { linesFromReadable, safeLinesFromFile } from "./lib/readables.ts";

async function main() {
  const prepend = Deno.args.includes("--prepend");
  const args = Deno.args.filter((arg) => arg !== "--prepend");
  assert(
    args.length === 1 || args.length === 2,
    "Usage: ensure-lines [--prepend] [file] [manager]",
  );

  const file = args[0];
  const manager = args[1] ?? "chezmoi";

  const sentinelStart = `# begin managed by ${manager}`;
  const sentinelEnd = `# end managed by ${manager}`;

  const fileLines = await Array.fromAsync(safeLinesFromFile(file));
  const startIndex = fileLines.indexOf(sentinelStart);
  const endIndex = startIndex === -1
    ? -1
    : fileLines.indexOf(sentinelEnd, startIndex);
  let beforeLines: string[];
  let afterLines: string[];
  if (startIndex === -1) {
    beforeLines = prepend ? [] : fileLines;
    afterLines = prepend ? fileLines : [];
  } else {
    beforeLines = fileLines.slice(0, startIndex);
    afterLines = endIndex === -1 ? [] : fileLines.slice(endIndex + 1);
  }
  const managedLines = await Array.fromAsync(
    linesFromReadable(Deno.stdin.readable),
  );

  const lines = managedLines.some((line) => line.length > 0)
    ? [
      ...beforeLines,
      sentinelStart,
      ...managedLines,
      sentinelEnd,
      ...afterLines,
    ]
    : [...beforeLines, ...afterLines];
  await Deno.writeTextFile(file, lines.join("\n") + "\n");
}

main();
