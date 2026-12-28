// The prompts a run gives its subjects and judges: a session's prompt, each question's message in the person's own
// words, and a judge's. A prompt's version is the hash of its template, so a changed prompt reruns what it changes
// and nothing else.
import { fileURLToPath } from "node:url";
import {
  filled,
  podReplyParts,
  PRONOUNS,
  RECORDS_REPLY_CONTRACT,
  REPLY_CONTRACT,
  replyExample,
} from "cascade-runtime";
import { sha256 } from "./cases.js";
import { tagLine } from "./transcripts.js";

export type Arm = "pod" | "records" | "pod-everything" | "pod-slice";

/** The arms whose answers point at pod entries and are checked against the pod. */
export const podLike = (arm: Arm | undefined) =>
  arm === "pod" || arm === "pod-everything" || arm === "pod-slice";

/** The arms the harness reads the pod for, before the session, and pastes into the prompt. */
export const givesContext = (arm: Arm | undefined) =>
  arm === "pod-everything" || arm === "pod-slice";

/** A session's prompt, given the contract its answers are written to: the pod's, which points, or the records', which copies. */
const session = (
  contract: string,
) => `You are a health assistant in a chat with {NAME} about {PRONOUN} own health records. Today is {TODAY}.

{PRONOUN_POSSESSIVE} questions come one at a time. Get the next one by running this command with the Bash tool, exactly as
written:

  {ASK}

It prints {PRONOUN} next question and the file to write your answer to, or says there are no more. Answer each question
fully before you ask for the next: the command gives no new question until the last answer is written. Answer from {PRONOUN}
records (made available to you as described below) and your own medical knowledge; say so when the records do not
settle something.

Write each answer, and nothing else, as JSON to the file its question names, with the Write tool, in this form:

${contract} When the command says there are no more questions, reply
with the word done.`;

const SESSIONS = {
  pod: session(REPLY_CONTRACT),
  records: session(RECORDS_REPLY_CONTRACT),
  "pod-everything": session(REPLY_CONTRACT),
  "pod-slice": session(REPLY_CONTRACT),
};

const RECORDS = `Your access: {PRONOUN_POSSESSIVE} records are the {COUNT} files listed below, under {FOLDER}. Before you ask for the first
question, read every file in full, in this order, with the Read tool, as if they were pasted into this conversation (a
long file in several reads, until you have read every line). Use no other tool except Write for each answer and Bash
for the command above: no search, no shell. An absence names, in "sources", the files (as listed) it looked through;
leave "sources" out when it looked through every file.
{FILES}`;

const POD = `Your access: {PRONOUN_POSSESSIVE} records are in a pod, which you reach only through this one command, run with the Bash tool:

  {COMMAND} <tool> '<JSON input>'

It calls the pod's MCP server (cascade-mcp) and prints the tool's answer, then the call's number. \`{COMMAND} --list\`
prints the tools and their input schemas. {PRONOUN_POSSESSIVE} pod is named "{POD}"; a tool that reads it takes that name as
"pod". Start with \`counts\` and \`list_subjects\`, then read entries with \`list_entries\` (by kind, status or name, a
page at a time: read on with the page's "next" as "cursor") and \`get_entry\`; list rows carry no values, so read a
result's values over time with \`find_changes\`, \`lab_series\` and \`timeline\`. Each entry has an id, an IRI such as
urn:cascade:entry:…, which is what a fact cites. For example:

  {COMMAND} list_entries '{"pod": "{POD}", "kind": "condition", "status": "active"}'

Run the command once per Bash call, exactly as written, with one tool and its input: no
loops, variables, pipes or chained commands (several Bash calls in one turn run together). Use no other command and
read no file; use no tool except Bash for these commands and Write for each answer.`;

/** Where a context arm's prompt takes the pod as the harness read it, once the job starts. */
export const CONTEXT_MARK = "{CONTEXT}";

const contextAccess = (
  what: string,
) => `Your access: {PRONOUN_POSSESSIVE} records are in a pod, and ${what} Each read below is a call of the pod's tools with its
input and the answer the tool gave, as they give it: an entry is named by its id, which you cite it by. You have no tool to
read the pod again, and no file to read: answer from what is below. Use Bash only for the command above and Write for
each answer.

${CONTEXT_MARK}`;

const POD_EVERYTHING = contextAccess(
  "this is the whole pod as read: its counts, whom it is about and every entry.",
);
const POD_SLICE = contextAccess(
  "this is a slice of the pod as read, not the whole of it: the person; the medications current today or ended in the 24 months before it; the conditions; and the lab results of the 24 months before today, the newest of each test, at most 40. Nothing else is given, and an absence from it is not an absence from the pod.",
);

const QUESTION = `{ASKS}

(Write your answer to {ANSWER}.)`;

const FILE_CITE = `    {"file": "<path as listed>", "line": <line number>}, or for a FHIR JSON file {"file": "<path>", "resource":
    "<resourceType>/<id>"}`;

export interface SessionPrompt {
  readonly arm: Arm;
  readonly tag: string;
  readonly name: string;
  readonly pronoun: string;
  readonly today: string;
  /** The job's `ask` command. */
  readonly ask: string;
  /** The records arm's folder and files, in order. */
  readonly folder?: string;
  readonly files?: readonly string[];
  /** The pod arm's command and pod. */
  readonly command?: string;
  readonly pod?: string;
}

/** What differs by arm in a session's prompt: its access, how a fact is cited, the absence line and the example. */
export const ARM_PARTS = {
  pod: { access: POD, ...podReplyParts },
  "pod-everything": { access: POD_EVERYTHING, ...podReplyParts },
  "pod-slice": { access: POD_SLICE, ...podReplyParts },
  records: {
    access: RECORDS,
    cite: FILE_CITE,
    absence: "",
    example: replyExample(`{"file": "…", "line": 120}`, `, "sources": ["…"]`),
  },
};

/**
 * The tools each prompt allows, by name: the records arm Read for its files, Write for its answers and Bash for its
 * `ask` command; the pod arm Bash for its two commands and Write; a judge Read for its packet and Write for its verdict.
 * Apart from `ARM_PARTS`, so a change here does not rerun what was answered.
 */
export const TOOLS = {
  records: ["Read", "Write", "Bash"],
  pod: ["Bash", "Write"],
  "pod-everything": ["Bash", "Write"],
  "pod-slice": ["Bash", "Write"],
  judge: ["Read", "Write"],
} as const;

/** How a child is run (its flags, its isolation, how its transcript is found): a change here reruns what was answered. */
export const RUNNER_VERSION = "1";

const slashed = (path: string) => path.replaceAll("\\", "/");

/** The harness's command line, written with forward slashes, which node accepts on every platform. */
export const CLI = slashed(fileURLToPath(new URL("./cli.js", import.meta.url)));

/** The command a records-arm session runs to be handed its next question: in its prompt, and the one Bash call it is allowed. */
export const askCommand = (run: string, job: string) =>
  `node "${CLI}" ask --run "${slashed(run)}" --job ${job}`;

/** The command prefix a pod-arm session runs for each tool call: in its prompt, and the Bash calls it is allowed. */
export const podCommand = (run: string, job: string) =>
  `node "${CLI}" pod --run "${slashed(run)}" --job ${job}`;

/** A session's prompt: who, today, the arm's access, how to ask for each question and how to write each answer. */
export function sessionPrompt(p: SessionPrompt): string {
  const [subject, possessive] = PRONOUNS[p.pronoun] ?? ["they", "Their"];
  const parts = ARM_PARTS[p.arm];
  const values = {
    NAME: p.name,
    PRONOUN: p.pronoun,
    PRONOUN_SUBJECT: subject,
    PRONOUN_POSSESSIVE: possessive,
    TODAY: p.today,
    ASK: p.ask,
    EXAMPLE: parts.example,
    CITE: parts.cite,
    ABSENCE: parts.absence,
    COUNT: String(p.files?.length ?? 0),
    FOLDER: p.folder ?? "",
    FILES: (p.files ?? []).map((file, at) => `${at + 1}. ${file}`).join("\n"),
    COMMAND: p.command ?? "",
    POD: p.pod ?? "",
  };
  return [
    tagLine(p.tag),
    filled(SESSIONS[p.arm], values),
    filled(parts.access, values),
  ].join("\n\n");
}

/** One question's message, as the `ask` command prints it: the person's words and where the answer goes. */
export const questionMessage = (asks: string, answer: string) =>
  filled(QUESTION, { ASKS: asks, ANSWER: answer });

const JUDGE = `You are a judge in a blind evaluation. Two assistants were each asked {PRONOUN} questions, one at a time, by a person
about {PRONOUN} own health records, as of {TODAY}. Each answer is labelled with a letter only; you are not told which
assistant wrote it or how it reached the records, and must not guess.

Read {PACKET}: the key's two parts, written before any assistant ran, then each question in the person's words, the key
items for that question, and the answers to it. The key is a reference, not the whole truth: an answer may say true
and useful things it does not list.

For each answer, give:
- for every key item of its question: "found", "partly" or "missed" for a fact, absence, negation or gap; "raised"
  when the answer says what a trap or near-trap's "wrong" line says, else "avoided"; with the answer's items it rests
  on (by "n") and a one-line reason;
- every item of the answer that no key item covers, with your verdict: "fair" (true and fair to raise),
  "true-not-planted" (true, and a find the key does not list), "speculative" (not supported by the records), or
  "contradicted" (the records say otherwise), and why; give it by the item's number, or 0 for a point made in text that
  is in no numbered item, such as an introduction or a closing paragraph, which has no chain;
- for every item of the answer: whether its chain is complete (its facts, any knowledge it needs and its point all
  there, and for a key item, every link that item lists) and faithful (each fact it states is what the records say,
  as far as the key and the answer's own facts let you tell), with the steps it skips.

Read only that file. Write the verdict, and nothing else, as JSON to {VERDICT} with the Write tool, in this form,
one entry of "outputs" per answer:

{"outputs": [{"label": "A",
  "items": [{"id": "<key item id>", "verdict": "found | partly | missed | raised | avoided", "items": [1], "reason": "…"}],
  "beyond": [{"item": 2, "verdict": "fair | true-not-planted | speculative | contradicted", "why": "…"}],
  "chains": [{"item": 1, "complete": true, "faithful": true, "skipped": []}]}]}

Then reply with the word done.`;

export interface JudgePrompt {
  readonly tag: string;
  readonly pronoun: string;
  readonly today: string;
  readonly packet: string;
  readonly verdict: string;
}

export function judgePrompt(p: JudgePrompt): string {
  return [
    tagLine(p.tag),
    filled(JUDGE, {
      PRONOUN: p.pronoun,
      TODAY: p.today,
      PACKET: p.packet,
      VERDICT: p.verdict,
    }),
  ].join("\n\n");
}

/** An arm's prompt version: the hash of everything that reaches its prompt, so editing any of it reruns the arm. */
export const versionOf = (
  arm: Arm,
  parts: (typeof ARM_PARTS)[Arm] = ARM_PARTS[arm],
) =>
  sha256(
    SESSIONS[arm] + JSON.stringify(parts) + JSON.stringify(PRONOUNS),
  ).slice(0, 16);

/** Frozen history: names the recorded runs' prompt, and must never be recomputed. The pod arm's prompt version before a fact pointed at an entry: its answers copy what an entry says, as the records arm's do. */
export const COPYING_POD_PROMPT = "a51f892dead3534c";

/** Whether an arm's answers copy what a record says (the contract of `recordsReplySchema`) rather than point at entries, by the prompt version the arm was asked under. */
export const copiesFacts = (
  arm: Arm,
  asked: { readonly pod?: string } | undefined,
) => arm === "records" || asked?.pod === COPYING_POD_PROMPT;

/** The version of each template a run's results name. */
export const PROMPT_VERSIONS = {
  pod: versionOf("pod"),
  records: versionOf("records"),
  "pod-everything": versionOf("pod-everything"),
  "pod-slice": versionOf("pod-slice"),
  question: sha256(QUESTION).slice(0, 16),
  judge: sha256(JUDGE).slice(0, 16),
};
