#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { stopAll } from "./app.js";
import { check, type Options } from "./check.js";
import { CONFIG_FILE, parseConfig, type Config } from "./config.js";
import { currentPullRequest, publish } from "./github.js";
import { open } from "./open.js";
import { exitCode, FORMATS, markdown, savedText, text, type Format } from "./report.js";
import { save } from "./save.js";
import { SetupError } from "./types.js";

const HELP = `Usage:
  stale-storage save [name]          save the browser data of this version
  stale-storage save --tag <tag>     the same for an older version, from its git tag
  stale-storage check [name...]      open this version with all saved data, or only the named snapshots
  stale-storage open <name> [page]   look at this version with old data yourself

Save once per release, and check on each pull request. The settings are in
${CONFIG_FILE}.

Options:
  -c, --config <file>      default: ${CONFIG_FILE}
      --base-url <url>     use this instead of "baseUrl" in the config file
      --start <command>    use this instead of "start"
      --seed <file>        use this instead of "seed"
      --tag <tag>          for save. Can be given several times
      --force              for save: replace a snapshot that is there
      --allow-host <host>  also use this host. Without it, only this computer
                           is allowed. Can be given several times
  -f, --format <name>      for check: text (default), json, or github (summary
                           and comment)
      --headed             show the browser
  -h, --help               show this help
  -v, --version            show the version

Exit codes of check:
  0  no problem with old data
  1  at least one page fails with old data only
  2  something could not be checked`;

function readConfig(file = CONFIG_FILE): { config: Config; dir: string } {
  const full = path.resolve(file);
  let given: string;
  try {
    given = readFileSync(full, "utf8");
  } catch (error) {
    const isMissing = (error as NodeJS.ErrnoException).code === "ENOENT";
    throw new SetupError(isMissing ? `There is no ${file}. Make one, for example:\n{\n  "start": "npm run preview",\n  "baseUrl": "http://localhost:4173",\n  "seed": "tests/seed.ts",\n  "pages": ["/", "/cart"]\n}` : `Could not read ${file}: ${(error as Error).message}`);
  }
  return { config: parseConfig(given, path.basename(full)), dir: path.dirname(full) };
}

/** Git Bash on Windows turns `/cart` into `C:/Program Files/Git/cart`. Turn it back. */
const webPath = (given: string): string => (process.env.MSYSTEM ? given.replace(/^[a-z]:\/(?:.*?\/)?(?:git|msys64|msys2)\//i, "/") : given);

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: "string", short: "c" },
      "base-url": { type: "string" },
      start: { type: "string" },
      seed: { type: "string" },
      tag: { type: "string", multiple: true, default: [] },
      force: { type: "boolean", default: false },
      "allow-host": { type: "string", multiple: true, default: [] },
      format: { type: "string", short: "f", default: "text" },
      headed: { type: "boolean", default: false },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
  const [command, ...rest] = positionals;
  if (values.help || (command === undefined && !values.version)) {
    console.log(HELP);
    return values.help ? 0 : 2;
  }
  if (values.version) {
    const manifest = readFileSync(new URL("../package.json", import.meta.url), "utf8");
    console.log((JSON.parse(manifest) as { version: string }).version);
    return 0;
  }
  if (command !== "save" && command !== "check" && command !== "open") throw new SetupError(`Unknown command: ${command}. Use save, check or open`);
  const format = values.format as Format;
  if (!FORMATS.includes(format)) throw new SetupError(`Unknown format: ${format}`);
  if (command !== "save" && (values.tag.length || values.force)) throw new SetupError("--tag and --force are only for save");
  if (command !== "check" && format !== "text") throw new SetupError("--format is only for check");
  const most = { save: 1, check: Number.POSITIVE_INFINITY, open: 2 }[command];
  if (rest.length > most) throw new SetupError(`Too many names after "${command}": ${rest.join(" ")}`);

  const { config, dir } = readConfig(values.config);
  if (values["base-url"] !== undefined) config.baseUrl = values["base-url"];
  if (values.start !== undefined) config.start = values.start;
  if (values.seed !== undefined) config.seed = path.resolve(values.seed);
  const options: Options = { config, dir, allowHosts: values["allow-host"], headed: values.headed, onProgress: (message) => console.error(message) };

  if (command === "open") {
    if (rest[0] === undefined) throw new SetupError("Which snapshot? For example: npx stale-storage open v1.2.0 /cart");
    await open({ ...options, name: rest[0], headed: true, ...(rest[1] !== undefined && { page: webPath(rest[1]) }) });
    return 0;
  }
  if (command === "save") {
    if (rest[0] !== undefined && values.tag.length > 1) throw new SetupError("One name does not fit several tags. Leave out the name");
    for (const tag of values.tag.length ? values.tag : [undefined]) {
      const saved = await save({ ...options, force: values.force, ...(rest[0] !== undefined && { name: rest[0] }), ...(tag !== undefined && { tag }) });
      console.log(savedText(saved));
    }
    return 0;
  }

  const pull = format === "github" ? currentPullRequest() : undefined;
  try {
    const report = await check({ ...options, names: rest });
    console.error("");
    console.log(format === "json" ? JSON.stringify(report, null, 2) : text(report));
    const code = exitCode(report);
    if (format === "github") await publish(markdown(report), code !== 0, pull);
    return code;
  } catch (error) {
    // An older comment would now be wrong, so it must say that this check failed.
    if (format === "github" && error instanceof SetupError) {
      await publish("### stale-storage\n\nThe check could not finish, so nothing is known about old data. The log of this job has the reason.", false, pull);
    }
    throw error;
  }
}

for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void stopAll().finally(() => process.exit(130)));

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    const expected = error instanceof SetupError || String((error as { code?: string }).code).startsWith("ERR_PARSE_ARGS");
    console.error(`stale-storage: ${expected ? (error as Error).message : ((error as Error).stack ?? String(error))}`);
    process.exitCode = 2;
  },
);
