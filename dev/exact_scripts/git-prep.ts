import $ from "jsr:@david/dax@0.43.2";
import { message, object, option } from "jsr:@optique/core@1.3";
import { run } from "jsr:@optique/run@1.3";
import { mapNotNullish } from "jsr:@std/collections@1.4.0";
import { encodeHex } from "jsr:@std/encoding@1.0.10/hex";
import { exists } from "jsr:@std/fs@1.0.19";
import { join } from "jsr:@std/path@1.0.4";
import { parse as parseToml } from "jsr:@std/toml@1.0.1";
import { z } from "jsr:@zod/zod@4.1.8";
import { assert, home } from "./lib/cli.ts";
import { currentGitHubRepo, worktreeDir } from "./lib/git.ts";
import { stripPrefix } from "./lib/strings.ts";

const ENV_FILE = ".env.local";
const FNOX_CONFIG = "fnox.toml";
const FNOX_LOCAL_CONFIG = "fnox.local.toml";
const SECRETS_TASK = "dev-secrets";

const taskInfoSchema = z.object({
  run: z.array(z.unknown()),
  file: z.string().nullable(),
});

const fnoxConfigSchema = z.object({
  profiles: z.record(z.string(), z.unknown()).optional(),
});

/**
 * Execute `generate` and return the path of the cached file, which is keyed by the hash of `spec`.
 */
async function execCached(
  label: string,
  spec: Uint8Array<ArrayBuffer> | string,
  regenerate: boolean,
  generate: () => Promise<string>,
): Promise<string> {
  const hash = encodeHex(
    await crypto.subtle.digest(
      "SHA-256",
      typeof spec === "string" ? new TextEncoder().encode(spec) : spec,
    ),
  );
  const cacheDir = join(home(), ".cache", "generator");
  const cacheFile = join(cacheDir, `${hash}.env`);
  if (!regenerate && await exists(cacheFile)) {
    return cacheFile;
  }

  console.log(`Generating secrets from ${label}`);
  const env = await generate();
  await Deno.mkdir(cacheDir, { recursive: true });
  const tempFile = await Deno.makeTempFile({ dir: cacheDir });
  await Deno.chmod(tempFile, 0o600);
  await Deno.writeTextFile(tempFile, env);
  await Deno.rename(tempFile, cacheFile);
  return cacheFile;
}

/**
 * Run the repo's dev-secrets mise task that outputs dotenv and return the path of its cached output, or null if the
 * repo doesn't define the task.
 */
async function generateTaskSecrets(
  repoDir: string,
  regenerate: boolean,
): Promise<string | null> {
  const result = await $`mise task info ${SECRETS_TASK} --json`.cwd(repoDir)
    .quiet("both").noThrow();
  if (result.code !== 0) {
    return null;
  }

  const info = taskInfoSchema.parse(JSON.parse(result.stdout));
  const spec = JSON.stringify({
    run: info.run,
    file: info.file === null ? null : await Deno.readTextFile(info.file),
  });
  return execCached(
    SECRETS_TASK,
    spec,
    regenerate,
    () => $`mise run --quiet ${SECRETS_TASK}`.cwd(repoDir).text(),
  );
}

/**
 * Sync every profile of the fnox config in `dir`, if any, to its age-encrypted local file so that secrets are available
 * offline. Skipped when the local file already exists unless `regenerate` is set.
 */
async function syncSecrets(dir: string, regenerate: boolean) {
  const configPath = join(dir, FNOX_CONFIG);
  if (
    !await exists(configPath) ||
    (!regenerate && await exists(join(dir, FNOX_LOCAL_CONFIG)))
  ) {
    return;
  }

  const { profiles } = fnoxConfigSchema.parse(
    parseToml(await Deno.readTextFile(configPath)),
  );
  for (const profile of ["default", ...Object.keys(profiles ?? {})]) {
    await $`fnox --config ${FNOX_CONFIG} --profile ${profile} sync --provider sync-age --force --local-file`
      .cwd(dir);
  }
}

/**
 * Read the secrets files and return their combined dotenv contents.
 */
async function loadSecrets(envFiles: string[]): Promise<string> {
  const envs = await Promise.all(
    envFiles.map(async (file) => (await Deno.readTextFile(file)).trim()),
  );
  return envs.filter((env) => env.length > 0).join("\n");
}

/**
 * Write the secrets to the top of .env.local so that the user's lines below them take precedence.
 */
async function writeEnvFile(repoDir: string, secrets: string) {
  const envPath = join(repoDir, ENV_FILE);
  if (secrets.length === 0 && !await exists(envPath)) {
    return;
  }

  await $`ensure-lines --prepend ${envPath} git-prep`.stdinText(secrets);
  console.log(`Synced secrets to ${ENV_FILE}`);
}

interface File {
  source: string;
  name: string;
}

interface SetupRepoOptions {
  repoDir: string;
  secrets: string;
  copiedFiles: File[];
  isNew: boolean;
  regenerate: boolean;
}

/**
 * Apply all changes to a specific git repo.
 */
async function setupRepo(
  { repoDir, secrets, copiedFiles, isNew, regenerate }: SetupRepoOptions,
) {
  console.group(`Setting up repo ${repoDir}`);

  for (const { source, name } of copiedFiles) {
    console.log(`Synced ${name}`);
    await Deno.copyFile(source, join(repoDir, name));
  }

  if (!copiedFiles.some((file) => file.name === FNOX_CONFIG)) {
    await syncSecrets(repoDir, regenerate);
  }

  await writeEnvFile(repoDir, secrets);

  const gitDir = await $`git rev-parse --path-format=absolute --git-common-dir`
    .cwd(repoDir).text();
  const gitExcludePath = join(gitDir, "info", "exclude");
  const ignoredFiles = [
    ENV_FILE,
    ...copiedFiles.map((file) => file.name),
  ];
  await $`ensure-lines ${gitExcludePath}`.stdinText(ignoredFiles.join("\n"));
  console.log(
    `Ignored ${ignoredFiles.length} file(s) in git [${
      ignoredFiles.join(", ")
    }]`,
  );

  if (isNew) {
    await $`mise trust --quiet`.cwd(repoDir);
    if (
      (await $`mise task info setup --local`.cwd(repoDir).quiet("both")
        .noThrow()).code === 0
    ) {
      await $`mise task run setup`.cwd(repoDir).noThrow();
    }
  }

  console.groupEnd();
}

const parser = object({
  new: option("--new", {
    description: message`Run setup tasks`,
  }),
  all: option("--all", {
    description: message`Prep every worktree`,
  }),
  regenerate: option("--regenerate", {
    description: message`Regenerate cached secrets`,
  }),
});

async function main() {
  const config = run(parser, {
    programName: "git-prep",
    description: message`Set up worktrees with personalized customizations`,
    help: "both",
    completion: "command",
    termWidth: "auto",
  });

  const { repo } = await currentGitHubRepo();
  const envConfigDir = join(home(), ".config", "git-prep", repo);
  const hasConfigDir = await exists(envConfigDir);
  const repoDir = await worktreeDir();
  if (config.new) {
    await $`mise trust --quiet`.cwd(repoDir);
  }
  const taskSecrets = await generateTaskSecrets(repoDir, config.regenerate);
  assert(
    hasConfigDir || taskSecrets !== null,
    `git-prep files is not configured for ${repo}`,
  );

  const envFiles: string[] = taskSecrets === null ? [] : [taskSecrets];
  const copiedFiles: File[] = [];
  if (hasConfigDir) {
    await syncSecrets(envConfigDir, config.regenerate);

    for await (const entry of Deno.readDir(envConfigDir)) {
      if (!entry.isFile) {
        continue;
      }

      const source = join(envConfigDir, entry.name);
      if (entry.name.startsWith("secrets_")) {
        // Executable secrets_* files are generators, others are static dotenv
        const stat = await Deno.stat(source);
        envFiles.push(
          ((stat.mode ?? 0) & 0o100) === 0 ? source : await execCached(
            entry.name,
            await Deno.readFile(source),
            config.regenerate,
            () => $`${source}`.text(),
          ),
        );
        continue;
      }

      if (entry.name === FNOX_CONFIG) {
        envFiles.push(
          await execCached(
            entry.name,
            await Deno.readFile(source),
            config.regenerate,
            () =>
              $`fnox --config ${FNOX_CONFIG} export --format env`
                .cwd(envConfigDir).text(),
          ),
        );
      }

      copiedFiles.push({ source, name: entry.name });
    }
  }

  const options = {
    secrets: await loadSecrets(envFiles),
    copiedFiles,
    isNew: config.new,
    regenerate: config.regenerate,
  };
  const repoDirs = config.all
    ? mapNotNullish(
      await $`git worktree list --porcelain`.lines(),
      (line) => stripPrefix(line, "worktree "),
    )
    : [repoDir];
  for (const dir of repoDirs) {
    await setupRepo({ ...options, repoDir: dir });
  }
}

main();
