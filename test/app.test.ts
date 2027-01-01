import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, expect, test } from "vitest";
import { startApp } from "../src/app.js";
import { defaults, open, save } from "../src/index.js";
import { cleanUp, folder, serve, snapshot, stored } from "./fixture.js";

afterAll(cleanUp);

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
const answers = (url: string): Promise<boolean> => fetch(url).then(() => true, () => false);
const app = (body: string): string => `import { createServer } from "node:http"; createServer((q, s) => s.writeHead(200, { "content-type": "text/html" }).end(${JSON.stringify(body)})).listen(process.env.PORT ?? Number(process.argv[2]), "localhost");`;

test("the app and everything it started are stopped", async () => {
  const port = await freePort();
  const url = `http://localhost:${port}`;
  // A script that starts another program, as "npm run preview" does.
  const dir = folder({ "app.mjs": app("hi"), "outer.mjs": `import { spawn } from "node:child_process"; spawn(process.execPath, ["app.mjs", "${port}"], { stdio: "inherit" });` });
  const running = await startApp("node outer.mjs", dir, new URL(url), 30_000);
  expect(await answers(url)).toBe(true);
  await running.stop();
  expect(await answers(url)).toBe(false);
});

test("an app that does not start", async () => {
  const url = new URL(`http://localhost:${await freePort()}`);
  const dir = folder({ "bad.mjs": 'console.error("no database"); process.exit(3)', "slow.mjs": "setInterval(() => {}, 1000)" });
  await expect(startApp("node bad.mjs", dir, url, 30_000)).rejects.toThrow(/ended with code 3 before the app answered.*\n {2}no database/);
  await expect(startApp("node slow.mjs", dir, url, 1500)).rejects.toThrow("did not answer at");
  await expect(startApp(undefined, dir, url, 1000)).rejects.toThrow("Nothing answers at");
});

test("an app that stops when its input is closed, as the server of esbuild does", async () => {
  const port = await freePort();
  const url = `http://localhost:${port}`;
  const dir = folder({ "app.mjs": `${app("hi")} process.stdin.on("end", () => process.exit()).resume();` });
  const running = await startApp(`node app.mjs ${port}`, dir, new URL(url), 30_000);
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(await answers(url)).toBe(true);
  await running.stop();
  expect(await answers(url)).toBe(false);
});

test("another version that is still running is not used by mistake", async () => {
  await expect(startApp("node x.mjs", folder(), new URL(await serve(() => "")), 1000)).rejects.toThrow("Something already answers");
});

test("F9: a snapshot of an old version, from its git tag", async () => {
  const port = await freePort();
  const page = (version: string): string => app(`<h1>${version}</h1><script>localStorage.version = document.querySelector("h1").textContent</script>`);
  const dir = folder({ "web/package.json": '{ "version": "2.0.0" }', "web/build.mjs": 'import { copyFileSync, readFileSync, writeFileSync } from "node:fs"; copyFileSync("source.mjs", "built.mjs"); writeFileSync(process.env.STALE_STORAGE_PROJECT + "/seen.txt", readFileSync("package.json"));', "web/source.mjs": page("one") });
  const git = (...args: string[]): string => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_COMMITTER_DATE: "2026-02-03T04:05:06Z" } });
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "one");
  git("tag", "v1.0.0");
  const web = path.join(dir, "web");
  writeFileSync(path.join(web, "source.mjs"), page("two"));
  writeFileSync(path.join(web, "seed.mjs"), 'export default (page) => page.goto("/")');

  const config = { ...defaults(), baseUrl: `http://localhost:${port}`, start: `node built.mjs ${port}`, prepare: "node build.mjs", seed: "seed.mjs" };
  const { file, snapshot } = await save({ config, dir: web, tag: "v1.0.0" });
  expect(file).toBe("snapshots/v1.0.0.json");
  expect(snapshot).toMatchObject({ name: "v1.0.0", date: "2026-02-03T04:05:06.000Z", origins: [{ localStorage: [{ name: "version", value: "one" }] }] });
  // The files of the user stay as they were, and nothing is left behind.
  expect(readFileSync(path.join(web, "source.mjs"), "utf8")).toBe(page("two"));
  expect(existsSync(path.join(web, "built.mjs"))).toBe(false);
  expect(existsSync(path.join(web, "seen.txt"))).toBe(true);
  expect(git("worktree", "list").trim().split("\n")).toHaveLength(1);

  await expect(save({ config, dir: web, tag: "v1.0.0" })).rejects.toThrow("snapshots/v1.0.0.json is already there");
  await expect(save({ config, dir: web, tag: "v9" })).rejects.toThrow('There is no tag "v9"');
  await expect(save({ config: { ...config, prepare: 'node -e "process.exit(4)"' }, dir: web, tag: "v1.0.0", force: true })).rejects.toThrow("ended with code 4");
  expect(git("worktree", "list").trim().split("\n")).toHaveLength(1);
  await expect(save({ config, dir: folder({ "seed.mjs": "export default () => {}" }), tag: "v1.0.0" })).rejects.toThrow("is not in a git repository");
});

test("open: the app with old data, to look at it", async () => {
  const url = await serve(() => "document.querySelector('h1').textContent = localStorage.cart ?? 'empty'");
  const dir = folder({ "snapshots/v1.json": snapshot("v1", stored({ cart: "[1]" })) });
  const said: string[] = [];
  let title: string | null = null;
  await open({ config: { ...defaults(), baseUrl: url }, dir, name: "v1", page: "/cart", headed: false, onProgress: (text) => said.push(text), until: async (page) => void (title = await page.textContent("h1")) });
  expect(title).toBe("[1]");
  expect(said.at(-1)).toBe(`${url}/cart is open with data from v1. Close the window to end`);
  await expect(open({ config: { ...defaults(), baseUrl: url }, dir, name: "v2" })).rejects.toThrow("There is no snapshot snapshots/v2.json");
});
