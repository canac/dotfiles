import $ from "jsr:@david/dax@0.43.2";
import { assert } from "./cli.ts";
import { stripPrefix } from "./strings.ts";

export interface GitHubRepo {
  org: string;
  repo: string;
}

export async function branchExists(branch: string): Promise<boolean> {
  const result =
    await $`git show-ref --quiet refs/heads/${branch} refs/remotes/origin/${branch}`
      .noThrow();
  return result.code === 0;
}

export async function currentGitHubRepo(): Promise<GitHubRepo> {
  const remoteUrl = await $`git remote get-url origin`.text();
  const match = remoteUrl.match(
    /https:\/\/github\.com\/(?<org>.+?)\/(?<repo>.+?)(?:\.git)?$/,
  );
  assert(match?.groups, "origin URL does not match a GitHub repo");
  return { org: match.groups.org, repo: match.groups.repo };
}

export function worktreeDir(): Promise<string> {
  return $`git rev-parse --show-toplevel`.text();
}

/**
 * Return the path of the worktree that has `branch` checked out, if any.
 */
export async function branchWorktreeDir(
  branch: string,
): Promise<string | undefined> {
  let dir: string | undefined;
  for (const line of await $`git worktree list --porcelain`.lines()) {
    dir = stripPrefix(line, "worktree ") ?? dir;
    if (line === `branch refs/heads/${branch}`) {
      return dir;
    }
  }
  return undefined;
}

export async function primaryBranch(): Promise<string> {
  const ref = await $`git symbolic-ref --short refs/remotes/origin/HEAD`.text();
  return stripPrefix(ref, "origin/") ?? ref;
}
