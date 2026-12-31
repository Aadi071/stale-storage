import { existsSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { startApp } from "./app.js";
import { launch } from "./browser.js";
import { firstLine } from "./capture.js";
import { loadLogin, type Options } from "./check.js";
import { baseOf } from "./guard.js";
import { dataOf, fileOf, readSnapshot } from "./snapshot.js";
import { SetupError } from "./types.js";
import { contextOf } from "./visit.js";

export interface OpenOptions extends Options {
  /** Name of the snapshot, or its file. */
  name: string;
  /** Path of the page. */
  page?: string;
  /** Called when the page is there. The browser stays open until this has ended. Default: until all windows are closed. */
  until?(page: Page): Promise<void>;
}

/** Open the app with old data, to look at a problem by hand. */
export async function open({ config, dir, name, page: at = "/", allowHosts = [], headed = true, onProgress = () => {}, until = untilClosed }: OpenOptions): Promise<void> {
  const base = baseOf(config.baseUrl, allowHosts);
  const file = [fileOf(config.folder, name), name].find((one) => existsSync(path.resolve(dir, one)));
  if (!file) throw new SetupError(`There is no snapshot ${fileOf(config.folder, name)}`);
  const snapshot = readSnapshot(dir, file);
  const login = await loadLogin(config, dir);
  if (config.start) onProgress(`Starting the app: ${config.start}`);
  const app = await startApp(config.start, dir, base, config.startTimeout);
  try {
    const { browser } = await launch(dir, config.browser, headed);
    try {
      const context = await browser.newContext({ ...contextOf(base, dataOf(snapshot)), viewport: null });
      const clock = config.clock === "saved" ? snapshot.date : config.clock;
      if (clock !== undefined) await context.clock.setSystemTime(new Date(clock));
      const page = await context.newPage();
      // Somebody wants to look at the problem, so a page or a login that fails stays open.
      const show = (error: unknown): void => onProgress(firstLine(error));
      await Promise.resolve(login?.(page, context)).catch(show);
      await page.goto(at).catch(show);
      onProgress(`${base.origin}${at} is open with data from ${snapshot.name}. Close the window to end`);
      await until(page);
    } finally {
      await browser.close();
    }
  } finally {
    await app.stop();
  }
}

const untilClosed = (page: Page): Promise<void> =>
  new Promise((resolve) => {
    const context = page.context();
    context.browser()!.on("disconnected", () => resolve());
    const look = (one: Page): void => void one.on("close", () => context.pages().length || resolve());
    context.pages().forEach(look);
    context.on("page", look);
  });
