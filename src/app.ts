import { execFile, spawn, type ChildProcess } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { SetupError } from "./types.js";

const execute = promisify(execFile);
const WINDOWS = process.platform === "win32";
/** Time to close files and connections before the app is stopped by force. */
const GRACE = 5000;
const MOST_OUTPUT = 20_000;

export interface App {
  stop(): Promise<void>;
}

/** What has to be stopped or removed. */
export const running = new Set<App>();
/** For Ctrl+C: leave nothing behind. */
export const stopAll = async (): Promise<void> => {
  await Promise.all([...running].map((app) => app.stop()));
};

/** The status with which the app answers, or undefined when nothing is there. */
async function statusOf(url: URL): Promise<number | undefined> {
  try {
    const answer = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(5000) });
    await answer.body?.cancel();
    return answer.status;
  } catch {
    return undefined;
  }
}

/** Start the app and wait until it answers. Without a command, it has to be running. */
export async function startApp(command: string | undefined, dir: string, url: URL, timeout: number): Promise<App> {
  const isThere = (await statusOf(url)) !== undefined;
  if (command === undefined) {
    if (!isThere) throw new SetupError(`Nothing answers at ${url.origin}. Start the app first, or set "start" to the command that starts it`);
    return { stop: async () => {} };
  }
  // It could be another version, and then every result would be about that one.
  if (isThere) throw new SetupError(`Something already answers at ${url.origin}, so nobody knows which version that is. Stop it first, or leave out "start" to use it`);

  const [child, output] = run(command, dir);
  let code: number | null | undefined;
  child.once("exit", (given) => (code = given));
  let stopping: Promise<void> | undefined;
  const app: App = { stop: () => (stopping ??= stopTree(child).then(() => waitUntilGone(url)).finally(() => running.delete(app))) };
  running.add(app);
  let status: number | undefined;
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(100)) {
    status = await statusOf(url);
    // A proxy answers with 502 while the app behind it is still starting.
    if (status !== undefined && status < 500) return app;
    if (code !== undefined) break;
  }
  // Stopping the app gives it a code too, so look before.
  const ended = code;
  await app.stop();
  const what = ended !== undefined ? `"${command}" ended with code ${ended} before the app answered at ${url.origin}` : `The app did not answer at ${url.origin} within ${timeout / 1000} seconds${status ? `, only with status ${status}` : ""}`;
  throw new SetupError(`${what}${lastLines(output())}`);
}

/** Run a command until it ends. */
export async function runOnce(command: string, dir: string, env: NodeJS.ProcessEnv = {}): Promise<void> {
  const [child, output] = run(command, dir, env);
  // A command that asks something would wait forever.
  child.stdin?.end();
  const app: App = { stop: () => stopTree(child) };
  running.add(app);
  const code = await new Promise((resolve) => child.once("close", resolve));
  running.delete(app);
  if (code !== 0) throw new SetupError(`"${command}" ended with code ${code}${lastLines(output())}`);
}

function run(command: string, dir: string, env: NodeJS.ProcessEnv = {}): [ChildProcess, () => string] {
  // On Linux and macOS, "detached" makes a group with this program and what it starts.
  // The input stays open, because some servers, such as the one of esbuild, stop when it is closed.
  const child = spawn(command, { shell: true, cwd: dir, env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, detached: !WINDOWS });
  let output = "";
  for (const stream of [child.stdout!, child.stderr!]) stream.setEncoding("utf8").on("data", (text: string) => (output = (output + text).slice(-MOST_OUTPUT)));
  child.on("error", (error) => (output += error.message));
  return [child, () => output];
}

function lastLines(output: string): string {
  const lines = output.replace(/\u001B\[[\d;]*m/g, "").split(/\r?\n/).filter((line) => line.trim());
  return lines.length ? `. It said:\n${lines.slice(-12).map((line) => `  ${line}`).join("\n")}` : "";
}

async function stopTree(child: ChildProcess): Promise<void> {
  const { pid } = child;
  if (pid === undefined) return;
  if (WINDOWS) {
    await execute("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true }).catch(() => {});
  } else {
    const signal = (name: NodeJS.Signals | 0): boolean => {
      try {
        // A negative number means the whole group.
        return process.kill(-pid, name);
      } catch {
        return false;
      }
    };
    signal("SIGTERM");
    for (const end = Date.now() + GRACE; Date.now() < end && signal(0); ) await sleep(50);
    signal("SIGKILL");
  }
  for (const stream of [child.stdin, child.stdout, child.stderr]) stream?.destroy();
}

/** The next version needs the same address. */
async function waitUntilGone(url: URL): Promise<void> {
  for (const end = Date.now() + GRACE; Date.now() < end; await sleep(100)) if ((await statusOf(url)) === undefined) return;
  throw new SetupError(`The app still answers at ${url.origin} after it was stopped. Stop it by hand`);
}
