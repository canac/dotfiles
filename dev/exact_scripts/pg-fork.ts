import $ from "jsr:@david/dax@0.43.2";
import {
  command,
  constant,
  message,
  object,
  option,
  or,
} from "jsr:@optique/core@1.3";
import { run } from "jsr:@optique/run@1.3";
import { exists } from "jsr:@std/fs@1.0.19";
import { join } from "jsr:@std/path@1.0.4";
import { parse as parseToml } from "jsr:@std/toml@1.0.1";
import { z } from "jsr:@zod/zod@4.1.8";
import { assert } from "./lib/cli.ts";
import { branchWorktreeDir, primaryBranch, worktreeDir } from "./lib/git.ts";
import { safeLinesFromFile } from "./lib/readables.ts";

const COMMENT_PREFIX = "pg-fork:";
const ENV_MARKER = "# managed by pg-fork";

const settingsSchema = z.object({
  template: z.string({ error: "Set template to the database to fork" }),
  envVar: z.string({
    error:
      "Set envVar to the environment variable that holds the database name",
  }),
  migrate: z.string().optional(),
});

type Settings = z.infer<typeof settingsSchema>;

/**
 * Load the pg-fork.toml settings from the worktree root.
 */
async function loadConfig(
  dir: string,
): Promise<Settings> {
  const path = join(dir, "pg-fork.toml");
  const result = settingsSchema.safeParse(
    parseToml(await Deno.readTextFile(path)),
  );
  if (!result.success) {
    throw new Error(
      `Invalid ${path}:\n${z.prettifyError(result.error)}`,
    );
  }
  return result.data;
}

function escapeSql(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

async function query(sql: string): Promise<string[]> {
  const lines =
    await $`psql --set=ON_ERROR_STOP=1 --quiet --tuples-only --no-align --field-separator=${"\t"} --command ${sql}`
      .lines();
  return lines.filter((line) => line.length > 0);
}

/**
 * Resolve to true when `yes` is set or the user accepts the prompt. Throws when stdin is not a TTY.
 */
async function confirm(yes: boolean, prompt: string): Promise<boolean> {
  if (yes) {
    return true;
  }
  if (!Deno.stdin.isTerminal()) {
    throw new Error(`${prompt} Pass --yes to confirm non-interactively.`);
  }
  return await $.confirm(prompt, { default: false });
}

function envFile(dir: string): string {
  return join(dir, ".env.local");
}

function joinLines(lines: string[]): string {
  return lines.map((line) => `${line}\n`).join("");
}

/**
 * Return the contents of .env.local with the managed line set to `line`, or null if the user declines to replace an
 * unmanaged definition of `envVar`.
 */
async function setEnvLine(
  path: string,
  envVar: string,
  line: string,
  yes: boolean,
): Promise<string | null> {
  const lines = await Array.fromAsync(safeLinesFromFile(path));
  let index = lines.findIndex((existing) => existing.endsWith(ENV_MARKER));
  if (index === -1) {
    index = lines.findIndex((existing) => existing.startsWith(`${envVar}=`));
    if (
      index !== -1 &&
      !await confirm(yes, `Replace "${lines[index]}" in ${path}?`)
    ) {
      return null;
    }
  }
  if (index === -1) {
    lines.push(line);
  } else {
    lines[index] = line;
  }
  return joinLines(lines);
}

/**
 * Remove managed lines from .env.local.
 */
async function removeEnvLines(dir: string) {
  const path = envFile(dir);
  const lines = await Array.fromAsync(safeLinesFromFile(path));
  const kept = lines.filter((line) => !line.endsWith(ENV_MARKER));
  if (kept.length === lines.length) {
    return;
  }
  if (kept.length === 0) {
    await Deno.remove(path);
  } else {
    await Deno.writeTextFile(path, joinLines(kept));
  }
}

const MAX_DB_NAME_LENGTH = 36;

/**
 * Convert `name` into a lowercase identifier suitable for a database name.
 */
async function sanitizeDbName(name: string): Promise<string> {
  let sanitized = name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "_")
    .replaceAll(/^_|_$/g, "");
  if (/^\d/.test(sanitized)) {
    sanitized = `_${sanitized}`;
  }
  if (sanitized.length <= MAX_DB_NAME_LENGTH) {
    return sanitized;
  }
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(name),
  );
  const hash = Array.from(new Uint8Array(digest).slice(0, 4))
    .map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const prefix = sanitized.slice(0, MAX_DB_NAME_LENGTH - hash.length - 1)
    .replace(/_$/, "");
  return `${prefix}_${hash}`;
}

async function dropDatabase(db: string) {
  await query(`DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`);
}

/**
 * Return true when `dir` is a Rails app.
 */
function isRails(dir: string): Promise<boolean> {
  return exists(join(dir, "bin", "rails"), { isFile: true });
}

/**
 * Run the `migrate` command against the template database.
 */
async function migrateTemplate(
  dir: string,
  settings: Settings,
  yes: boolean,
) {
  const { template } = settings;
  const command = settings.migrate ??
    (await isRails(dir) ? "bin/rails db:migrate" : undefined);
  if (command === undefined) {
    return;
  }

  const branch = await primaryBranch();
  const primary = await branchWorktreeDir(branch);
  if (primary === undefined) {
    console.warn(
      `Skipping ${template} migration because no worktree has ${branch} checked out`,
    );
    return;
  }
  const dirty = await $`git -C ${primary} status --porcelain`.text() !== "";
  if (
    dirty &&
    !await confirm(
      yes,
      `${primary} has uncommitted changes. Migrate ${template} anyway?`,
    )
  ) {
    console.warn(
      `Skipping ${template} migration because ${primary} has uncommitted changes`,
    );
    return;
  }
  console.log(`Migrating ${template} database`);
  await $`sh -c ${command}`.cwd(primary).env(settings.envVar, template);
}

async function setup() {
  const [method] = await query("SHOW file_copy_method");
  if (method === "clone") {
    console.log("file_copy_method is already clone");
    return;
  }
  console.log("Setting file_copy_method to clone");
  await query("ALTER SYSTEM SET file_copy_method = 'clone'");
  await query("SELECT pg_reload_conf()");
}

async function create(yes: boolean) {
  const dir = await worktreeDir();
  const settings = await loadConfig(dir);
  const { template, envVar } = settings;
  const existingDb = await getFork(dir);
  let forkedDb = existingDb;
  if (forkedDb === undefined) {
    const branch = await $`git branch --show-current`.text();
    assert(branch, "pg-fork requires a checked out branch");
    forkedDb = await sanitizeDbName(`${template}_${branch}`);
  }
  const envPath = envFile(dir);
  const envContents = await setEnvLine(
    envPath,
    envVar,
    `${envVar}=${forkedDb} ${ENV_MARKER}`,
    yes,
  );
  if (envContents === null) {
    return;
  }

  if (existingDb === undefined) {
    await migrateTemplate(dir, settings, yes);
    console.log(`Cloning ${template} database to ${forkedDb}`);
    await query(
      `CREATE DATABASE "${forkedDb}" TEMPLATE "${template}" STRATEGY FILE_COPY`,
    );
    await query(
      `COMMENT ON DATABASE "${forkedDb}" IS ${escapeSql(COMMENT_PREFIX + dir)}`,
    );
  } else {
    console.log(`${forkedDb} already exists, reusing it`);
  }

  await Deno.writeTextFile(envPath, envContents);
}

async function drop(yes: boolean) {
  const dir = await worktreeDir();
  const db = await getFork(dir);
  if (db === undefined) {
    console.log(`${dir} is not forked`);
    return;
  }
  if (!await confirm(yes, `Drop database ${db}?`)) {
    return;
  }
  console.log(`Dropping ${db}`);
  await dropDatabase(db);
  await removeEnvLines(dir);
}

async function recreate(yes: boolean) {
  const dir = await worktreeDir();
  const db = await getFork(dir);
  if (db !== undefined) {
    if (!await confirm(yes, `Drop and recreate database ${db}?`)) {
      return;
    }
    console.log(`Dropping ${db}`);
    await dropDatabase(db);
  }
  await create(yes);
}

/**
 * Return the forked database that belongs to `dir`, if any.
 */
async function getFork(dir: string): Promise<string | undefined> {
  const [db] = await query(`
    SELECT d.datname FROM pg_database d
    JOIN pg_shdescription s ON s.objoid = d.oid AND s.classoid = 'pg_database'::regclass
    WHERE s.description = ${escapeSql(COMMENT_PREFIX + dir)}
    ORDER BY d.datname
    LIMIT 1`);
  return db;
}

interface Fork {
  db: string;
  dir: string;
}

/**
 * Return every forked database and the worktree directory it belongs to.
 */
async function getForks(): Promise<Fork[]> {
  const rows = await query(`
    SELECT d.datname, substr(s.description, ${COMMENT_PREFIX.length + 1})
    FROM pg_database d
    JOIN pg_shdescription s ON s.objoid = d.oid AND s.classoid = 'pg_database'::regclass
    WHERE starts_with(s.description, ${escapeSql(COMMENT_PREFIX)})
    ORDER BY d.datname`);
  return rows.map((row) => {
    const [db, dir] = row.split("\t");
    return { db, dir };
  });
}

async function list() {
  const forks = await getForks();
  const width = Math.max(0, ...forks.map(({ db }) => db.length));
  for (const { db, dir } of forks) {
    const missing = await exists(dir, { isDirectory: true })
      ? ""
      : " (missing)";
    console.log(`${db.padEnd(width)}  ${dir}${missing}`);
  }
}

async function prune(yes: boolean) {
  for (const { db, dir } of await getForks()) {
    if (
      !await exists(dir, { isDirectory: true }) &&
      await confirm(yes, `Drop database ${db} (${dir} no longer exists)?`)
    ) {
      console.log(`Dropping ${db} (${dir} no longer exists)`);
      await dropDatabase(db);
    }
  }
}

const yes = option("-y", "--yes", {
  description: message`Skip confirmation prompts`,
});

const parser = or(
  command(
    "setup",
    object({ type: constant("setup") }),
    { description: message`Configure Postgres for instant forks` },
  ),
  command(
    "create",
    object({ type: constant("create"), yes }),
    { description: message`Fork the main database for a worktree` },
  ),
  command(
    "drop",
    object({ type: constant("drop"), yes }),
    { description: message`Drop a worktree's forked database` },
  ),
  command(
    "recreate",
    object({ type: constant("recreate"), yes }),
    { description: message`Drop and create a worktree's forked database` },
  ),
  command(
    "list",
    object({ type: constant("list") }),
    { description: message`List forked databases and their worktrees` },
  ),
  command(
    "prune",
    object({ type: constant("prune"), yes }),
    { description: message`Drop forked databases whose worktree is gone` },
  ),
);

const config = run(parser, {
  programName: "pg-fork",
  description:
    message`Give worktrees their own Postgres database cloned from the project's main database`,
  help: "both",
  completion: "command",
  termWidth: "auto",
});

switch (config.type) {
  case "setup":
    await setup();
    break;
  case "create":
    await create(config.yes);
    break;
  case "drop":
    await drop(config.yes);
    break;
  case "recreate":
    await recreate(config.yes);
    break;
  case "list":
    await list();
    break;
  case "prune":
    await prune(config.yes);
    break;
}
