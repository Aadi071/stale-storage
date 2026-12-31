import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { check, defaults, save, type Config, type Report, type Snapshot } from "../src/index.js";
import type { Data, SnapshotResult } from "../src/types.js";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
const servers: Server[] = [];
const folders: string[] = [];

export function cleanUp(): void {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
}

export function folder(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(path.join(tmpdir(), "stale-storage-test-"));
  folders.push(dir);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

type Answer = { status?: number; html?: string; json?: unknown; headers?: Record<string, string> };

/** An app on a free port. `script` gives the script of each page. */
export async function serve(answer: (path: string, request: IncomingMessage, body: string) => Answer | string | undefined): Promise<string> {
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    const given = answer(request.url!, request, body);
    const { status = 200, html, json, headers = {} } = given === undefined ? { status: 404, html: "nothing here" } : typeof given === "string" ? { html: `<!doctype html><link rel="icon" href="data:,"><h1>App</h1><script>${given}</script>` } : given;
    response.writeHead(status, { "content-type": json === undefined ? "text/html; charset=utf-8" : "application/json", ...headers }).end(json === undefined ? html : JSON.stringify(json));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://localhost:${(server.address() as AddressInfo).port}`;
}

export const stored = (localStorage: Record<string, unknown>, indexedDB: Data["indexedDB"] = []): Data => ({
  localStorage: Object.entries(localStorage).map(([name, value]) => ({ name, value: typeof value === "string" ? value : JSON.stringify(value) })),
  indexedDB,
});

export const snapshot = (name: string, data: Data, more: Partial<Snapshot> = {}): string =>
  JSON.stringify({ format: 1, name, date: "2026-01-05T10:00:00.000Z", playwright: "1.60.0", removed: [], lost: [], cookies: [], origins: [{ origin: "http://localhost:1", ...data }], ...more });

interface Setup {
  config?: Partial<Config>;
  /** Snapshots by their name. */
  old?: Record<string, Data>;
  /** The body of the seed script, with `page`. */
  seed?: string;
  files?: Record<string, string>;
}

const settings = (url: string, { config = {}, seed }: Setup): Config => ({ ...defaults(), baseUrl: url, timeout: 5000, ...(seed !== undefined && { seed: "seed.mjs" }), ...config });
const filesOf = ({ seed, files = {}, old = {} }: Setup): Record<string, string> => ({
  ...(seed !== undefined && { "seed.mjs": `export default async (page, context) => { ${seed} };` }),
  ...Object.fromEntries(Object.entries(old).map(([name, data]) => [`snapshots/${name}.json`, snapshot(name, data)])),
  ...files,
});

/** Check an app that is already running. */
export async function run(url: string, setup: Setup): Promise<Report & { first: SnapshotResult }> {
  const report = await check({ config: settings(url, setup), dir: folder({ ...filesOf(setup), "package.json": "{}" }) });
  return { ...report, first: report.snapshots[0]! };
}

/** Save the data of an app that is already running, and read the file. */
export async function saveFrom(url: string, setup: Setup) {
  const dir = folder({ ...filesOf(setup), "package.json": '{ "version": "1.2.0" }' });
  const saved = await save({ config: settings(url, setup), dir });
  return { ...saved, dir, text: readFileSync(path.join(dir, saved.file), "utf8") };
}

export function cli(args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    // The variables of a real job must not get into the tests.
    const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GITHUB_/.test(name)));
    const child = spawn(process.execPath, [path.join(ROOT, "dist/cli.js"), ...args], { cwd, env: { ...clean, ...env } });
    let [stdout, stderr] = ["", ""];
    child.stdout.on("data", (data) => (stdout += data));
    child.stderr.on("data", (data) => (stderr += data));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}
