// What a context arm is given: the pod's compact read, taken by the harness before the session, pasted into the prompt and
// logged as the job's first call, so an absence can cite it and the checker holds it as it does for the pod arm.
import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/client";
import type { Prepared } from "./cases.js";
import { callLogged, entriesIn, mcpServer } from "./pod-client.js";
import type { Arm } from "./prompts.js";
import type { ToolCallRecord } from "./results.js";

/** One page of the compact read, as `ask` with format compact gives it. */
export interface Page {
  readonly format?: string;
  readonly about?: string;
  readonly sources?: string;
  readonly leftOut?: string;
  readonly views: readonly {
    question: string;
    total: number;
    offset: number;
    shown: number;
    text: string;
  }[];
  readonly next?: unknown;
}

/** What pod-slice gives, as Full Picture's limits do: nothing outside these views, and these rows of them. */
export const FENCE = {
  views: [
    "pod/The person this pod is about",
    "pod/My medication history",
    "pod/My condition history",
    "pod/My lab results",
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

/** A view's rows by column name, its header and the rows in order. */
function rowsOf(text: string): { header: string[]; rows: string[][] } {
  const [head = "", ...lines] = text === "" ? [] : text.split("\n");
  return {
    header: head.split("\t"),
    rows: lines.filter((it) => it !== "").map((it) => it.split("\t")),
  };
}

/** The read of the pod's pages cut to the fence, as one page with no next: the rows the fence keeps and their counts. */
export function sliceOf(pages: readonly Page[], today: string): Page {
  const stopped = before(today, FENCE.stoppedMedicationMonths);
  const since = before(today, FENCE.resultMonths);
  const views = FENCE.views.map((question) => {
    const text = pages
      .flatMap((page) => page.views)
      .filter((it) => it.question === question && it.text !== "")
      .map((it) => it.text.split("\n"));
    const [head = [""]] = text;
    const { header, rows } = rowsOf(
      [head[0], ...text.flatMap(([, ...lines]) => lines)].join("\n"),
    );
    const at = (name: string) => header.indexOf(name);
    let kept = rows;
    if (question === "pod/My medication history")
      kept = rows.filter((row) => {
        const ended = row[at("ended")] ?? "";
        return ended === "" || ended.slice(0, 10) >= stopped;
      });
    if (question === "pod/My lab results") {
      const newest = new Set<string>();
      kept = rows
        .filter((row) => (row[at("performed")] ?? "").slice(0, 10) >= since)
        .sort((a, b) =>
          (b[at("performed")] ?? "").localeCompare(a[at("performed")] ?? ""),
        )
        .filter((row) => {
          const test = row[at("test")] ?? "";
          if (newest.has(test)) return false;
          newest.add(test);
          return true;
        })
        .slice(0, FENCE.results);
    }
    return {
      question,
      total: kept.length,
      offset: 0,
      shown: kept.length,
      text:
        kept.length === 0
          ? ""
          : [header.join("\t"), ...kept.map((row) => row.join("\t"))].join(
              "\n",
            ),
    };
  });
  const [first] = pages;
  return {
    format: "compact",
    about: first?.about ?? "",
    sources: first?.sources ?? "",
    views,
  };
}

/** The pages as the prompt gives them: each as JSON, as `ask` prints it. */
export const contextText = (pages: readonly Page[]) =>
  pages.map((page) => JSON.stringify(page, null, 1)).join("\n\n");

/**
 * The context a job is given, read through the job's own cascade-mcp and logged as its first calls: every page of the
 * compact read for pod-everything, and for pod-slice one call whose input is the fence and whose answer is the slice.
 * The log lines of an earlier attempt are the caller's to have dropped.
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
    const counter = { made: 0 };
    const pages: Page[] = [];
    let input: Record<string, unknown> = {
      pod: prepared.pod,
      format: "compact",
    };
    const log = join(folder, "tool-calls.jsonl");
    for (;;) {
      if (arm === "pod-everything") {
        const answer = await callLogged(
          client,
          folder,
          job,
          ["ask", JSON.stringify(input)],
          counter,
        );
        pages.push(JSON.parse(answer.slice(0, answer.lastIndexOf("\n(call "))));
      } else {
        const result = await client.callTool({ name: "ask", arguments: input });
        const [first] = result.content as { text: string }[];
        pages.push(JSON.parse(first!.text) as Page);
      }
      const next = pages.at(-1)!.next;
      if (typeof next !== "object" || next === null) break;
      input = next as Record<string, unknown>;
    }
    if (arm === "pod-everything") return contextText(pages);
    const slice = sliceOf(pages, today);
    const answer = JSON.stringify(slice);
    await appendFile(
      log,
      `${JSON.stringify({
        job,
        call: ++counter.made,
        at: new Date().toISOString(),
        tool: "ask",
        input: { pod: prepared.pod, format: "compact", fence: FENCE },
        ok: true,
        rows: slice.views.reduce((sum, it) => sum + it.total, 0),
        entries: entriesIn(slice),
        answer,
        milliseconds: 0,
      } satisfies ToolCallRecord)}\n`,
    );
    return contextText([slice]);
  } finally {
    await client.close();
  }
}
