// The program checks: what is decided without a model. A key's evidence holds against its downloads; an answer is
// valid, each citation holds, each absence is backed, trap wording is flagged, and each job kept to its tools.
import { readFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type Absence,
  checkCitation,
  checkRecordsAbsence,
  checkReply,
  downloadsSource,
  holdsRecords,
  type PodAsker,
  pointsAtEntry,
  type Ran,
  type Tie,
} from "cascade-runtime";
import { checkCopiedReply } from "cascade-runtime/copied-reply";
import { podLike } from "./prompts.js";
import { type Key, loadKey, prepare, type Prepared } from "./cases.js";
import type { Job, SubjectChecks, ToolCallRecord, ToolUse } from "./results.js";
import { answerPath } from "./sessions.js";

/** Every citation of the case's key, checked against its downloads: a key whose evidence does not hold is no key. */
export async function checkKey(id: string, log: (line: string) => void) {
  const prepared = await prepare(id, log);
  const { key } = await loadKey(id);
  const source = downloadsSource(prepared.downloads);
  const failed: { item: string; claim: number; verdict: unknown }[] = [];
  let checked = 0;
  for (const item of key.items)
    for (const [at, citation] of item.evidence.entries()) {
      checked++;
      const verdict = await checkCitation(citation, source);
      if (!verdict.ok) failed.push({ item: item.id, claim: at, verdict });
    }
  return { case: id, claims: checked, failed };
}

/** Tools the agent runner itself calls (to load a tool, to hand back, to return structured output): no one's reading. */
const HARNESS_TOOLS = new Set([
  "ToolSearch",
  "SubagentHandback",
  "StructuredOutput",
]);

const CLI = fileURLToPath(new URL("./cli.js", import.meta.url));
const samePath = (a: string, b: string) =>
  resolve(a).replaceAll("\\", "/").toLowerCase() ===
  resolve(b).replaceAll("\\", "/").toLowerCase();

/** A shell command's words, or undefined when it holds anything but plain words and quoted strings. */
export function words(command: string): string[] | undefined {
  const found: string[] = [];
  let word = "";
  let started = false;
  for (let at = 0; at < command.length; at++) {
    const char = command[at]!;
    if (char === "'") {
      const end = command.indexOf("'", at + 1);
      if (end === -1) return undefined;
      word += command.slice(at + 1, end);
      started = true;
      at = end;
    } else if (char === '"') {
      let end = at + 1;
      let text = "";
      while (end < command.length && command[end] !== '"') {
        if (command[end] === "\\" && /["\\$`]/.test(command[end + 1] ?? "")) {
          text += command[end + 1];
          end += 2;
          continue;
        }
        if (/[$`]/.test(command[end]!)) return undefined;
        text += command[end];
        end++;
      }
      if (end >= command.length) return undefined;
      word += text;
      started = true;
      at = end;
    } else if (char === " " || char === "\t") {
      if (started) found.push(word);
      word = "";
      started = false;
    } else if (/[;&|<>()$`\n\r\\*?{}]/.test(char)) return undefined;
    else {
      word += char;
      started = true;
    }
  }
  if (started) found.push(word);
  return found;
}

/** Whether a command is the job's `ask` command, for this job and run, and nothing else. */
export function isAskCommand(
  command: string,
  job: string,
  run: string,
): boolean {
  const said = words(command);
  if (said === undefined || said.length !== 7) return false;
  const [node, cli, ask, runFlag, folder, jobFlag, id] = said;
  return (
    /^node(.exe)?$/.test(node!) &&
    samePath(cli!, CLI) &&
    ask === "ask" &&
    runFlag === "--run" &&
    samePath(folder!, run) &&
    jobFlag === "--job" &&
    id === job
  );
}

/** Whether a command is the pod arm's one command, for this job and run, and nothing else. */
export function isPodCommand(
  command: string,
  job: string,
  run: string,
): boolean {
  const said = words(command);
  if (said === undefined || said.length < 8) return false;
  const [node, cli, pod, runFlag, folder, jobFlag, id, ...rest] = said;
  return (
    /^node(\.exe)?$/.test(node!) &&
    samePath(cli!, CLI) &&
    pod === "pod" &&
    runFlag === "--run" &&
    samePath(folder!, run) &&
    jobFlag === "--job" &&
    id === job &&
    (rest.length === 1 || rest.length === 2) &&
    (rest[0] !== "--list" || rest.length === 1)
  );
}

const pathOf = (use: ToolUse) =>
  typeof use.input.file_path === "string" ? use.input.file_path : "";

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A reused job's tool uses with the paths of the checkout it ran in read as this one's: it names
 * that checkout's downloads, runs folder and `cli.js`, which are the same files here. A fresh job is not rebased:
 * it ran in this checkout. History does not record the origin: it is the first harness path; a second is held to it.
 */
function inThisCheckout(
  uses: readonly ToolUse[],
  job: Job,
  folder: string,
  prepared: Prepared,
): readonly ToolUse[] {
  if (job.reusedFrom === undefined) return uses;
  let origin: string | undefined;
  for (const use of uses) {
    for (const value of Object.values(use.input)) {
      if (typeof value !== "string") continue;
      origin ??=
        /(?:[A-Za-z]:)?[\\/][^"'\r\n]*?[\\/]packages[\\/]evals(?=[\\/](?:work|runs|dist)[\\/])/i.exec(
          value,
        )?.[0];
    }
  }
  if (origin === undefined) return uses;
  const at = origin
    .split(/[\\/]+/)
    .map(escaped)
    .join("[\\\\/]+");
  const downloads = new RegExp(
    `${at}[\\\\/]work[\\\\/]${escaped(job.case ?? "")}[\\\\/]downloads(?=[\\\\/]|$)`,
    "gi",
  );
  const runs = new RegExp(`${at}[\\\\/]runs[\\\\/]`, "gi");
  const cli = new RegExp(`${at}[\\\\/]dist[\\\\/]src[\\\\/]cli\\.js`, "gi");
  return uses.map((use) => ({
    ...use,
    input: Object.fromEntries(
      Object.entries(use.input).map(([key, value]) => {
        if (typeof value !== "string") return [key, value];
        const here = value
          .replace(downloads, () => prepared.downloads)
          .replace(runs, () => `${dirname(folder)}/`)
          .replace(cli, () => CLI);
        return [key, key === "file_path" ? here.replaceAll("\\", "/") : here];
      }),
    ),
  }));
}

/** The case's files a records-arm job read whole: every line within a Read's range. */
async function readWhole(
  uses: readonly ToolUse[],
  prepared: Prepared,
  reading: readonly string[],
): Promise<string[]> {
  const whole: string[] = [];
  for (const file of reading) {
    const path = join(prepared.downloads, file);
    const lines = (await readFile(path, "utf8")).split("\n").length;
    const covered = new Set<number>();
    for (const use of uses) {
      if (use.name !== "Read" || !samePath(pathOf(use), path)) continue;
      const offset =
        typeof use.input.offset === "number" ? use.input.offset : 1;
      const limit =
        typeof use.input.limit === "number" ? use.input.limit : 2000;
      for (let line = offset; line < offset + limit && line <= lines; line++)
        covered.add(line);
    }
    if (covered.size >= lines) whole.push(file);
  }
  return whole;
}

/** Each tool a subject used that its arm does not allow: the pod arm only its one command, the records arm reading; both the ask command and writing each answer. */
function subjectViolations(
  job: Job,
  uses: readonly ToolUse[],
  folder: string,
  prepared: Prepared,
  reading: readonly string[],
  /** The tool uses as the session made them, which a violation quotes. */
  made: readonly ToolUse[],
): string[] {
  const violations: string[] = [];
  // A reused job's commands and files name the run it was answered in, not this one.
  const [reusedRun, reusedId] = (job.reusedFrom ?? "").split("/");
  if (reusedRun !== undefined && reusedRun !== "" && reusedId !== undefined) {
    folder = join(dirname(folder), reusedRun);
    job = { ...job, id: reusedId };
  }
  for (const [at, use] of uses.entries()) {
    if (HARNESS_TOOLS.has(use.name)) continue;
    if (
      (use.name === "Write" || use.name === "Edit") &&
      (job.questions ?? []).some((question) =>
        samePath(pathOf(use), join(folder, answerPath(job, question))),
      )
    )
      continue;
    if (
      use.name === "Bash" &&
      isAskCommand(String(use.input.command ?? ""), job.id, folder)
    )
      continue;
    if (
      use.name === "Read" &&
      samePath(pathOf(use), join(folder, job.prompt ?? ""))
    )
      continue;
    if (
      job.arm === "pod" &&
      use.name === "Bash" &&
      isPodCommand(String(use.input.command ?? ""), job.id, folder)
    )
      continue;
    if (
      job.arm === "records" &&
      use.name === "Read" &&
      reading.includes(
        relative(prepared.downloads, resolve(pathOf(use))).replaceAll(
          "\\",
          "/",
        ),
      )
    )
      continue;
    violations.push(
      `${use.name} ${JSON.stringify(made[at]!.input).slice(0, 200)}`,
    );
  }
  return violations;
}

/** Each tool a judge used beyond reading its packet and writing its verdict. */
export function judgeViolations(job: Job, uses: readonly ToolUse[]): string[] {
  return uses
    .filter(
      (use) =>
        !HARNESS_TOOLS.has(use.name) &&
        !(
          use.name === "Read" &&
          job.packet !== undefined &&
          samePath(pathOf(use), job.packet)
        ) &&
        !(
          use.name === "Write" &&
          job.workdir !== undefined &&
          samePath(pathOf(use), join(job.workdir, "verdict.json"))
        ),
    )
    .map((use) => `${use.name} ${JSON.stringify(use.input).slice(0, 200)}`);
}

/**
 * The key item an absence is of, when it is one: an item whose absent codes or words the absence names, or whose words
 * its "what" says. The absence is then held to that item's codes, words, kind and date as well as its own.
 */
export function tieOf(absence: Absence, key: Key): Tie | undefined {
  const said = [absence.what, ...(absence.match.terms ?? [])]
    .join(" ")
    .toLowerCase();
  const codes = new Set(absence.match.codes ?? []);
  return key.items.find(
    ({ absentMatch }) =>
      absentMatch !== undefined &&
      ((absentMatch.codes ?? []).some((code) => codes.has(code)) ||
        (absentMatch.terms ?? []).some((term) =>
          said.includes(term.toLowerCase()),
        )),
  )?.absentMatch;
}

/** The program checks of one subject's answer to one question, from its tool uses and the run's tool calls; nothing is copied. */
export async function checkAnswer(options: {
  job: Job;
  question: string;
  answer: unknown;
  folder: string;
  prepared: Prepared;
  reading: readonly string[];
  key: Key;
  toolCalls: readonly ToolCallRecord[];
  pod: PodAsker | undefined;
  /** Whether the answer was asked under the contract that copies what a record says, not the one that points. */
  copies: boolean;
}): Promise<SubjectChecks> {
  const { job, prepared, folder } = options;
  const items = options.key.items.filter(
    (it) => it.question === options.question,
  );
  const key = { ...options.key, items };
  const uses = inThisCheckout(job.toolUses ?? [], job, folder, prepared);
  const violations = subjectViolations(
    job,
    uses,
    folder,
    prepared,
    options.reading,
    job.toolUses ?? [],
  );
  const read =
    job.arm === "records"
      ? await readWhole(uses, prepared, options.reading)
      : [];
  const discipline = { ok: violations.length === 0, violations };
  const ran: Ran[] = options.toolCalls
    .filter((it) => it.job === job.id)
    .map(({ call, tool, input, ok, answer: text = "" }) => ({
      ...(call === undefined ? {} : { call }),
      tool,
      input,
      ok,
      answer: text,
    }));
  const text = (file: string) =>
    readFile(join(prepared.downloads, file), "utf8");
  // The files an absence must cover: every one that holds records (a pull's pull.json holds none).
  const couldHold: string[] = [];
  if (job.arm === "records")
    for (const file of options.reading)
      if (holdsRecords(await text(file))) couldHold.push(file);
  const pod = options.pod;
  const tie = (absence: Absence) => tieOf(absence, key);
  const checked =
    podLike(job.arm) && pod !== undefined
      ? await (options.copies ? checkCopiedReply : checkReply)(options.answer, {
          ask: (question) => pod.ask(question),
          ran,
          tie,
        })
      : await checkReply(options.answer, {
          files: downloadsSource(prepared.downloads),
          ran,
          tie,
          backing: (absence, tied) =>
            checkRecordsAbsence(
              absence,
              { files: couldHold, read, text },
              tied,
            ),
        });
  if (checked.reply === undefined)
    return {
      answerValid: false,
      answerErrors: [...checked.errors],
      citations: [],
      absences: [],
      trapWording: [],
      discipline,
      ...(job.arm === "records" ? { read } : {}),
    };
  const answer = checked.reply;
  const citations = checked.items.flatMap(({ n, facts }) =>
    facts.map(({ fact, verdict, filled }, at) => ({
      item: n,
      fact: at,
      cite: fact.cite,
      ...(pointsAtEntry(fact)
        ? {
            field: fact.field,
            ...(fact.source === undefined ? {} : { source: fact.source }),
          }
        : {}),
      ...verdict,
      ...(filled === undefined ? {} : { filled }),
    })),
  );
  const absences = checked.items.flatMap(({ n, absences: held }) =>
    held.map(({ backing }, at) => ({ item: n, absence: at, ...backing })),
  );
  const trapWording: SubjectChecks["trapWording"][number][] = [];
  for (const item of key.items)
    for (const { pattern, means } of item.wording ?? []) {
      const expression = new RegExp(pattern, "i");
      for (const point of answer.items) {
        const said = [
          ...(point.n === answer.items[0]?.n
            ? [answer.answer, answer.short]
            : []),
          point.says,
          point.why,
          point.knowledge?.says ?? "",
          ...(point.facts ?? []).map((it) => it.says),
        ].join(" ");
        const match = expression.exec(said);
        if (match !== null)
          trapWording.push({
            id: item.id,
            item: point.n,
            pattern,
            means,
            text: match[0],
          });
      }
    }
  return {
    answerValid: true,
    answerErrors: [],
    citations,
    absences,
    trapWording,
    discipline,
    ...(job.arm === "records" ? { read } : {}),
  };
}
