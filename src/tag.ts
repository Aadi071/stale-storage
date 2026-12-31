import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { running, type App } from "./app.js";
import { SetupError } from "./types.js";

const execute = promisify(execFile);

export interface OldVersion {
  /** The folder of the app in that version. */
  dir: string;
  /** When that version was made. */
  date: string;
  remove(): Promise<void>;
}

async function git(dir: string, ...args: string[]): Promise<string> {
  const { stdout } = await execute("git", args, { cwd: dir, maxBuffer: 1 << 26 });
  return stdout.trim();
}

/** Put the files of a tag into a folder of its own. The folder of the user stays as it is. */
export async function openTag(dir: string, tag: string): Promise<OldVersion> {
  let commit: string;
  try {
    commit = await git(dir, "rev-parse", "--verify", "--end-of-options", `${tag}^{commit}`);
  } catch (error) {
    const { code, stderr = "" } = error as { code?: unknown; stderr?: string };
    if (code === "ENOENT") throw new SetupError("Git was not found, and --tag needs it");
    throw new SetupError(/not a git repository/.test(stderr) ? `${dir} is not in a git repository, so there are no tags` : `There is no tag "${tag}". In a CI job, get the tags first: git fetch --tags`);
  }
  const date = new Date(await git(dir, "log", "-1", "--format=%cI", commit)).toISOString();
  const inside = await git(dir, "rev-parse", "--show-prefix");
  const folder = await realpath(await mkdtemp(path.join(tmpdir(), "stale-storage-")));
  const tree = path.join(folder, "app");
  const remove = async (): Promise<void> => {
    running.delete(leftover);
    // On Windows, files of a program that has just ended can stay locked for a moment.
    for (let i = 0; i < 10; i++) {
      if (await rm(folder, { recursive: true, force: true }).then(() => true, () => false)) break;
      await sleep(300);
    }
    await git(dir, "worktree", "prune").catch(() => {});
  };
  const leftover: App = { stop: remove };
  running.add(leftover);
  try {
    await git(dir, "worktree", "add", "--detach", tree, commit);
  } catch (error) {
    await remove();
    throw new SetupError(`Git could not get the files of "${tag}": ${((error as { stderr?: string }).stderr ?? "").trim().split("\n").at(-1)}`);
  }
  return { dir: path.join(tree, inside), date, remove };
}
