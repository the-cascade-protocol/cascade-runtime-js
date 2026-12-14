// What a context arm is given: the pod as the harness reads it through cascade-mcp's tools before the session, pasted into the
// prompt and logged as the job's first calls, so an absence can cite them and the checker holds them as it does for the pod arm.
import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/client";
import type { Prepared } from "./cases.js";
import { entriesIn, mcpServer } from "./pod-client.js";
import type { Arm } from "./prompts.js";
import type { ToolCallRecord } from "./results.js";

type Input = Record<string, unknown>;

/** A call of one of the server's tools, and the answer it gave. */
interface Given {
  readonly tool: string;
  readonly input: Input;
  readonly answer: unknown;
  readonly milliseconds: number;
}

/** A page of entries, as `list_entries` gives it. */
interface Listed {
  readonly items: readonly Item[];
  readonly next?: string;
}

interface Item {
  readonly id: string;
  readonly name: string | null;
  readonly status: string | null;
  readonly date: string | null;
  readonly codes?: readonly string[];
}

/** An entry, as `get_entry` gives it. */
interface Shown {
  readonly fields: readonly {
    readonly field: string;
    readonly value: string;
  }[];
}

/**
 * What pod-slice gives, as Full Picture's limits do: the reads it makes, each by its tool and input, and of their entries
 * only these. A medication is kept unless it was entered in error or stopped more than `stoppedMedicationMonths` before
 * today (one stopped with no end date is kept), a result when it is the newest of its test (by its first code, else its
 * name) within `resultMonths` of today, and at most `results` of them. Each list is given as cut: its answer carries
 * `next: "fence"`, so an absence from it is never backed.
 */
export const FENCE = {
  reads: [
    { tool: "list_subjects", input: {} },
    { tool: "list_entries", input: { kind: "medication" } },
    { tool: "list_entries", input: { kind: "condition" } },
    {
      tool: "list_entries",
      input: { kind: "lab-result", sort: "date", order: "desc" },
    },
  ],
  stoppedMedicationMonths: 24,
  resultMonths: 24,
  results: 40,
} as const;

/** The day `months` before `today` (a YYYY-MM-DD date). */
function before(today: string, months: number): string {
  const day = new Date(`${today}T00:00:00Z`);
  day.setUTCMonth(day.getUTCMonth() - months);
  return day.toISOString().slice(0, 10);
}

/** A call to a tool of the server. */
type Read = (tool: string, input: Input) => Promise<Given>;

/** The calls that read a list of entries a page at a time, until its last page or the first `done` says is enough. */
async function pages(
  read: Read,
  pod: string,
  input: Input,
  done: (items: readonly Item[]) => boolean = () => false,
): Promise<Given[]> {
  const given: Given[] = [];
  let cursor: string | undefined;
  do {
    const page = await read("list_entries", {
      pod,
      ...input,
      limit: 500,
      ...(cursor === undefined ? {} : { cursor }),
    });
    given.push(page);
    const { items, next } = page.answer as Listed;
    cursor = done(items) ? undefined : next;
  } while (cursor !== undefined);
  return given;
}

const itemsOf = (given: readonly Given[]) =>
  given.flatMap((it) => (it.answer as Listed).items);

/** The date a medication's entry says it ended, if it says one. */
const endedOf = ({ answer }: Given): string | undefined =>
  (answer as Shown).fields
    .find((it) => it.field.endsWith("medicationUseEndDate"))
    ?.value.slice(0, 10);

/** The calls that give the whole pod: its counts, whom it is about, every entry listed and each entry itself. */
async function everything(read: Read, pod: string): Promise<Given[]> {
  const listed = await pages(read, pod, {});
  const given = [
    await read("counts", { pod }),
    await read("list_subjects", { pod }),
    ...listed,
  ];
  for (const { id } of itemsOf(listed))
    given.push(await read("get_entry", { pod, entry: id }));
  return given;
}

/** The calls that give what `FENCE` keeps: each list cut to the entries kept, each kept entry after it. */
async function slice(read: Read, pod: string, today: string): Promise<Given[]> {
  const stopped = before(today, FENCE.stoppedMedicationMonths);
  const since = before(today, FENCE.resultMonths);
  const [people, medications, conditions, results] = FENCE.reads;
  const given = [await read(people.tool, { pod, ...people.input })];
  const shown = new Map<string, Given>();
  const entry = async (id: string) => {
    const known =
      shown.get(id) ?? (await read("get_entry", { pod, entry: id }));
    shown.set(id, known);
    return known;
  };
  const keeping = async (
    listed: readonly Given[],
    kept: readonly Item[],
  ): Promise<void> => {
    given.push({
      tool: "list_entries",
      input: listed[0]!.input,
      answer: { items: kept, next: "fence" },
      milliseconds: listed.reduce((sum, it) => sum + it.milliseconds, 0),
    });
    for (const { id } of kept) given.push(await entry(id));
  };

  const medicines = await pages(read, pod, medications.input);
  const current: Item[] = [];
  for (const it of itemsOf(medicines)) {
    if (it.status === "entered-in-error") continue;
    const ended =
      it.status === "stopped" ? endedOf(await entry(it.id)) : undefined;
    if (ended === undefined || ended >= stopped) current.push(it);
  }
  await keeping(medicines, current);

  const problems = await pages(read, pod, conditions.input);
  await keeping(problems, itemsOf(problems));

  const labs = await pages(
    read,
    pod,
    results.input,
    (items) => (items.at(-1)?.date ?? "").slice(0, 10) < since,
  );
  const newest = new Set<string>();
  const test = (it: Item) => it.codes?.[0] ?? it.name ?? "";
  await keeping(
    labs,
    itemsOf(labs)
      .filter((it) => (it.date ?? "").slice(0, 10) >= since)
      .filter((it) => !newest.has(test(it)) && newest.add(test(it)))
      .slice(0, FENCE.results),
  );
  return given;
}

/** The calls as the prompt gives them: each numbered as it is logged, with its tool, its input and its answer as the tool gave it. */
const contextText = (given: readonly Given[]) =>
  given
    .map(
      (it, at) =>
        `call ${at + 1}: ${it.tool} ${JSON.stringify(it.input)}\n${JSON.stringify(it.answer)}`,
    )
    .join("\n\n");

/**
 * The context a job is given, read through the job's own cascade-mcp: for pod-everything the pod's counts, subjects and
 * every entry, and for pod-slice what `FENCE` keeps of them. Each call the prompt gives is logged, numbered from 1, as the
 * job's first calls; a read the fence drops is made but neither logged nor given. The log lines of an earlier attempt are
 * the caller's to have dropped.
 */
export async function readContext(
  prepared: Pick<Prepared, "mcp" | "pods" | "pod">,
  folder: string,
  job: string,
  arm: Arm,
  today: string,
): Promise<string> {
  const { Client } = await import("@modelcontextprotocol/client");
  const { StdioClientTransport } =
    await import("@modelcontextprotocol/client/stdio");
  const client: Client = new Client({
    name: "cascade-evals",
    version: "0.0.0",
  });
  await client.connect(new StdioClientTransport(mcpServer(prepared)));
  try {
    const read: Read = async (tool, input) => {
      const started = performance.now();
      const result = await client.callTool({ name: tool, arguments: input });
      const [first] = result.content as { text: string }[];
      if (result.isError === true)
        throw new Error(`${tool} ${JSON.stringify(input)}: ${first?.text}`);
      return {
        tool,
        input,
        answer: JSON.parse(first!.text) as unknown,
        milliseconds: Math.round(performance.now() - started),
      };
    };
    const given =
      arm === "pod-everything"
        ? await everything(read, prepared.pod)
        : await slice(read, prepared.pod, today);
    await appendFile(
      join(folder, "tool-calls.jsonl"),
      given
        .map(
          (it, at) =>
            `${JSON.stringify({
              job,
              call: at + 1,
              at: new Date().toISOString(),
              tool: it.tool,
              input: it.input,
              ok: true,
              rows: Array.isArray((it.answer as Listed).items)
                ? (it.answer as Listed).items.length
                : 1,
              entries: entriesIn(it.answer),
              answer: JSON.stringify(it.answer),
              milliseconds: it.milliseconds,
            } satisfies ToolCallRecord)}\n`,
        )
        .join(""),
    );
    return contextText(given);
  } finally {
    await client.close();
  }
}
