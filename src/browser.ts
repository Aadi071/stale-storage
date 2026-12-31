import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Browser, BrowserType } from "@playwright/test";
import { createJiti } from "jiti";
import type { Config } from "./config.js";
import { SetupError } from "./types.js";

type Playwright = { chromium: BrowserType };

export interface Opened {
  browser: Browser;
  /** The version of Playwright. */
  version: string;
}

/** Start the browser with the Playwright of the project, so that its version is used. */
export async function launch(dir: string, name: Config["browser"], headed = false): Promise<Opened> {
  const { playwright, version } = await findPlaywright(dir);
  try {
    return { version, browser: await playwright.chromium.launch({ headless: !headed, ...(name !== "chromium" && { channel: name }) }) };
  } catch (error) {
    const { message } = error as Error;
    const isMissing = /Executable doesn't exist|is not found at/.test(message);
    throw new SetupError(isMissing ? `The browser "${name}" is not installed. Run: npx playwright install ${name}${name === "chromium" ? '\nOr use the Chrome that you have, with "browser": "chrome"' : ""}` : `The browser did not start: ${message.split("\n")[0]}`);
  }
}

async function findPlaywright(dir: string): Promise<{ playwright: Playwright; version: string }> {
  for (const from of [path.join(path.resolve(dir), "stale-storage.js"), import.meta.url]) {
    const { resolve } = createRequire(from);
    for (const name of ["@playwright/test", "playwright", "playwright-core"]) {
      let [file, manifest] = ["", ""];
      try {
        [file, manifest] = [resolve(name), resolve(`${name}/package.json`)];
      } catch {
        continue;
      }
      const loaded = (await import(pathToFileURL(file).href)) as Playwright & { default: Playwright };
      const { version } = JSON.parse(readFileSync(manifest, "utf8")) as { version: string };
      if (isOlder(version, "1.51")) throw new SetupError(`Playwright ${version} cannot save IndexedDB. Update it to 1.51 or newer: npm install -D @playwright/test@latest`);
      return { playwright: loaded.chromium ? loaded : loaded.default, version };
    }
  }
  throw new SetupError("Playwright was not found in this project. Install it with:\n  npm install -D @playwright/test\n  npx playwright install chromium");
}

export function isOlder(one: string, other: string): boolean {
  const [a, b] = [one, other].map((version) => version.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0)) as [number[], number[]];
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  return false;
}

/** Load a script of the user. TypeScript works too, also with imports that have no file ending. */
export async function loadScript<Script>(file: string | undefined, dir: string, what: string, isRight: (given: unknown) => boolean, example: string): Promise<Script | undefined> {
  if (file === undefined) return undefined;
  let script: unknown;
  try {
    const full = path.resolve(dir, file);
    script = await createJiti(full, { moduleCache: false, fsCache: false }).import(full, { default: true });
  } catch (error) {
    throw new SetupError(`Could not load the ${what} ${file}: ${(error as Error).message}`);
  }
  if (!isRight(script)) throw new SetupError(`The ${what} ${file} needs a default export: ${example}`);
  return script as Script;
}
