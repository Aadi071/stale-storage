import type { Saved } from "./save.js";
import { dataOf } from "./snapshot.js";
import type { Control, Failure, Problem, Report, SnapshotResult } from "./types.js";

export const FORMATS = ["text", "json", "github"] as const;
export type Format = (typeof FORMATS)[number];

/** More of them do not help anybody to find the cause. The JSON format has all. */
const MOST_CHANGES = 4;
const MOST_ERRORS = 3;

const count = (n: number, one: string): string => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;
/** Make characters visible that cannot be seen, or that change how the text around them is shown. */
const visible = (text: string): string => text.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, (char) => (/\s/.test(char) ? " " : `\\u{${char.codePointAt(0)!.toString(16)}}`));

const failed = ({ snapshots }: Report): SnapshotResult[] => snapshots.filter(({ status }) => status === "failed");
const unchecked = ({ snapshots }: Report): SnapshotResult[] => snapshots.filter(({ status }) => status === "unchecked");

/** A finding counts more than a page that could not be checked, because it is known. */
export const exitCode = (report: Report): 0 | 1 | 2 => (failed(report).length ? 1 : unchecked(report).length || report.empty.status === "failed" ? 2 : 0);

export function headline(report: Report): string {
  const [bad, open, all] = [failed(report).length, unchecked(report).length, report.snapshots.length];
  if (!bad && !open) return `This version works with the data of ${all === 1 ? `${report.snapshots[0]!.name}` : all === 2 ? "both older versions" : `all ${all} older versions`}.`;
  return [bad && `This version fails with the data of ${bad} of ${count(all, "older version")}.`, open && `${bad ? "" : `${count(all - open, "older version")} ok. `}${count(open, "older version")} could not be checked completely.`].filter(Boolean).join(" ");
}

/** Why old data is the likely cause. It is never called certain. */
function because({ worksWith, kind }: Problem): string {
  const what = [worksWith.includes("empty") && "an empty browser", worksWith.includes("new") && "new data"].filter(Boolean).join(" and with ");
  if (what) return `${kind === "check" ? "The same check passes" : "Works"} with ${what}, so old data is the likely cause`;
  return "This check was not tried with new data, so the check itself could be wrong";
}

const messageOf = ({ kind, message }: Failure): string => visible(kind === "signIn" ? `Signing in fails: ${message}` : kind === "check" ? `Your check fails: ${message}` : kind === "console" ? `In the console: ${message}` : message);

/** The problems of each page, the errors of the same page together. */
function byPage<T extends { page: string }>(problems: readonly T[]): [string, T[]][] {
  const pages = new Map<string, T[]>();
  for (const one of problems) pages.set(one.page, [...(pages.get(one.page) ?? []), one]);
  return [...pages];
}

const more = (n: number, what: string): string[] => (n > 0 ? [`and ${count(n, what)} more`] : []);

export function text(report: Report): string {
  const rows: { title: string; status: string; details: string[] }[] = [];
  const pageRows = <T extends Failure & { page: string }>(problems: readonly T[], end: (all: T[]) => string[]): string[] => {
    const pages = byPage(problems);
    const wide = Math.max(0, ...pages.map(([page]) => page.length));
    return pages.flatMap(([page, all]) => [...all.slice(0, MOST_ERRORS).map(messageOf), ...more(all.length - MOST_ERRORS, "error"), ...end(all)].map((line, i) => `  ${(i ? "" : visible(page)).padEnd(wide)}   ${line}`));
  };
  const controlRow = (title: string, { status, problems }: Control): void => void rows.push({ title, status: status === "ok" ? "ok" : "FAILED", details: pageRows(problems, () => []) });
  for (const { name, status, problems, unchecked, changes } of report.snapshots) {
    const details = pageRows(problems, (all) => [because(all[0]!)]);
    details.push(...unchecked.map(({ page, reason }) => `  ${page === null ? "" : `${visible(page)}   not checked: `}${visible(reason)}`));
    if (status === "failed") details.push(...[...changes.slice(0, MOST_CHANGES).map(visible), ...more(changes.length - MOST_CHANGES, "change")].map((line, i) => `  ${i ? " ".repeat(`Changed since ${visible(name)}:`.length) : `Changed since ${visible(name)}:`} ${line}`));
    rows.push({ title: `Data from ${visible(name)}`, status: status === "ok" ? "ok" : status === "failed" ? "FAILED" : "could not check", details });
  }
  if (report.new) controlRow("New data", report.new);
  controlRow("Empty browser", report.empty);

  const wide = Math.max(...rows.map(({ title }) => title.length));
  const lines = rows.flatMap(({ title, status, details }) => [`${title.padEnd(wide)}   ${status}`, ...details, ...(details.length ? [""] : [])]);
  if (lines.at(-1) !== "") lines.push("");
  const notes = notesOf(report);
  for (const note of notes) lines.push(`Note: ${visible(note)}`);
  if (notes.length) lines.push("");
  return [...lines, headline(report)].join("\n");
}

const tooMany = (files: readonly string[]): string[] => (files.length ? [`There are more snapshots than "keep" says. The oldest can be deleted: ${files.join(", ")}`] : []);
const notesOf = ({ notes, removable }: Report): string[] => [...notes, ...tooMany(removable)];

/** Text from the app goes into code marks, so it cannot add links, mentions or markup to a comment. */
function code(value: string): string {
  const flat = visible(value) || " ";
  const longest = Math.max(0, ...[...flat.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = "`".repeat(longest + 1);
  // Markdown takes one space away at each end, but only when both ends have one.
  const space = longest || /^ .* $/.test(flat) ? " " : "";
  return `${fence}${space}${flat}${space}${fence}`;
}

/** A comment for the pull request. `limit` keeps it below the size that GitHub accepts. */
export function markdown(report: Report, limit = 60_000): string {
  const top = ["### stale-storage", "", headline(report), ""];
  const lines = [...top];
  for (const { name, status, problems, unchecked, changes } of report.snapshots) {
    if (status === "ok") continue;
    lines.push(`**Data from ${code(name)}**`, "");
    for (const [page, all] of byPage(problems)) {
      lines.push(...all.slice(0, MOST_ERRORS).map((one) => `- ${code(page)}: ${code(messageOf(one))}`), ...more(all.length - MOST_ERRORS, "error").map((line) => `- ${line}`));
      lines.push(`  ${because(all[0]!)}.`);
    }
    lines.push(...unchecked.map(({ page, reason }) => `- ${page === null ? "" : `${code(page)} was not checked: `}${code(reason)}`));
    if (status === "failed" && changes.length) lines.push(`- Changed since then: ${changes.slice(0, MOST_CHANGES).map(code).join("; ")}${more(changes.length - MOST_CHANGES, "change").map((line) => `; ${line}`).join("")}`);
    lines.push("");
  }
  for (const [title, control] of [["New data", report.new], ["An empty browser", report.empty]] as const) {
    if (control?.status === "failed") lines.push(`**${title} fails too**`, "", ...control.problems.map((one) => `- ${code(one.page)}: ${code(messageOf(one))}`), "");
  }
  const notes = notesOf(report);
  if (notes.length) lines.push(...notes.map((note) => `- Note: ${code(note)}`), "");
  lines.push("<sub>Every page was opened with the browser data that older versions had saved, and with an empty browser.</sub>");
  const full = lines.join("\n");
  return full.length <= limit ? full : [...top, "The full list is too long for a comment. It is in the log of this job."].join("\n");
}

/** What is in a new snapshot, so that people can see that it is right before they commit it. */
export function savedText({ file, snapshot, removable, notes }: Saved): string {
  const { localStorage, indexedDB } = dataOf(snapshot);
  const lines = [`Saved ${file}`];
  if (localStorage.length) lines.push(`  localStorage: ${localStorage.map(({ name }) => visible(name)).join(", ")}`);
  for (const { name, stores } of indexedDB) lines.push(`  IndexedDB "${visible(name)}": ${stores.map((store) => `${visible(store.name)} (${count(store.records.length, "record")})`).join(", ") || "no stores"}`);
  if (snapshot.removed.length) lines.push("  Taken out, because it looks like a login:", ...snapshot.removed.map((one) => `    ${visible(one)}`));
  for (const note of [...notes, ...tooMany(removable)]) lines.push("", `Note: ${visible(note)}`);
  return [...lines, "", "Look through the file before you commit it. It has everything that the app stored for this account."].join("\n");
}
