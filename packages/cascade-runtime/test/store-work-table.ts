/**
 * What the store's statements cost on each pod, as main's are kept in `store-work/counts.tsv`: a row for each statement of
 * each step, a column for each pod, in steps of SQLite's machine.
 */
export interface Table {
  readonly pods: readonly string[];
  readonly rows: ReadonlyMap<string, Row>;
}
export interface Row {
  readonly step: string;
  readonly statement: string;
  readonly counts: readonly number[];
  /** Why the row was last let rise, when it was. */
  readonly why: string;
}

/** A count past this many times main's fails, and one under main's by as much says that main's is out of date. */
export const FACTOR = 2;
/** A statement of fewer steps than this on every pod is not kept, and a rise is measured from no less. */
export const FLOOR = 2_000;

export const rowKey = (step: string, statement: string) =>
  `${step}\t${statement}`;

/** The table of `counts`, a statement of few steps left out unless `kept`, main's table, has it. */
export function tableOf(
  pods: readonly string[],
  counts: Iterable<Omit<Row, "why">>,
  kept?: Table,
): Table {
  const rows = new Map<string, Row>();
  for (const row of counts) {
    const key = rowKey(row.step, row.statement);
    const held = kept?.rows.get(key);
    if (held !== undefined || Math.max(...row.counts) >= FLOOR)
      rows.set(key, { ...row, why: held?.why ?? "" });
  }
  return { pods, rows };
}

const HEAD = ["step", "statement"];

export function writeTable({ pods, rows }: Table): string {
  const lines = [...rows.values()].map(({ step, statement, counts, why }) =>
    [step, statement, ...counts, why].join("\t"),
  );
  return `${[[...HEAD, ...pods, "why"].join("\t"), ...lines].join("\n")}\n`;
}

export function readTable(text: string): Table {
  const [head = "", ...lines] = text.trimEnd().split(/\r?\n/);
  const pods = head.split("\t").slice(HEAD.length, -1);
  const rows = new Map<string, Row>();
  for (const line of lines) {
    const [step = "", statement = "", ...rest] = line.split("\t");
    const counts = rest.slice(0, pods.length).map(Number);
    if (counts.length !== pods.length || counts.some(Number.isNaN))
      throw new Error(`not a row of ${pods.length} counts: ${line}`);
    rows.set(rowKey(step, statement), {
      step,
      statement,
      counts,
      why: rest[pods.length] ?? "",
    });
  }
  return { pods, rows };
}

/** One statement, or the statements of a step whose text is new, whose count left main's. */
export interface Moved {
  readonly step: string;
  /** The statement; of several whose text is new, the one of the most steps. */
  readonly statement: string;
  readonly pod: string;
  readonly main: number;
  readonly now: number;
  /** Whether the statement's text is not on main, so that it is held to what the statements it took the place of cost. */
  readonly fresh: boolean;
}

export interface Compared {
  readonly rises: readonly Moved[];
  readonly falls: readonly Moved[];
}

/**
 * What rose past `FACTOR` times main's count, and what fell as far below it, each on the pod it moved most on. A statement
 * whose text changed is a new one: the new statements of a step together are held to what the step's statements that no longer run cost on
 * main, so that a query written again is compared with the query it was.
 */
export function compare(main: Table, now: Table): Compared {
  if (main.pods.join() !== now.pods.join())
    throw new Error("main's counts are of other pods: record them again");
  const rises: Moved[] = [];
  const falls: Moved[] = [];
  const judge = (
    step: string,
    was: readonly number[],
    is: readonly number[],
    name: (pod: number) => { statement: string; fresh: boolean },
  ) => {
    const ratio = (over: number, under: number) =>
      over / Math.max(under, FLOOR);
    const most = (of: (pod: number) => number) =>
      now.pods.reduce((best, _, pod) => (of(pod) > of(best) ? pod : best), 0);
    const moved = (pod: number): Moved => ({
      step,
      ...name(pod),
      pod: now.pods[pod]!,
      main: was[pod]!,
      now: is[pod]!,
    });
    const up = most((pod) => ratio(is[pod]!, was[pod]!));
    const down = most((pod) => ratio(was[pod]!, is[pod]!));
    if (ratio(is[up]!, was[up]!) > FACTOR) rises.push(moved(up));
    else if (ratio(was[down]!, is[down]!) > FACTOR) falls.push(moved(down));
  };
  const steps = new Set(
    [...main.rows.values(), ...now.rows.values()].map(({ step }) => step),
  );
  for (const step of steps) {
    const of = (table: Table) =>
      [...table.rows.values()].filter((row) => row.step === step);
    const gone = of(main).filter(
      (row) => !now.rows.has(rowKey(step, row.statement)),
    );
    const fresh: Row[] = [];
    for (const row of of(now)) {
      const held = main.rows.get(rowKey(step, row.statement));
      if (held === undefined) fresh.push(row);
      else
        judge(step, held.counts, row.counts, () => ({
          statement: row.statement,
          fresh: false,
        }));
    }
    const summed = (rows: readonly Row[]) =>
      now.pods.map((_, pod) =>
        rows.reduce((sum, { counts }) => sum + counts[pod]!, 0),
      );
    if (gone.length + fresh.length > 0)
      judge(step, summed(gone), summed(fresh), (pod) => ({
        statement: (fresh.length > 0 ? fresh : gone).reduce((best, row) =>
          row.counts[pod]! > best.counts[pod]! ? row : best,
        ).statement,
        fresh: fresh.length > 0,
      }));
  }
  const bySize = (a: Moved, b: Moved) =>
    Math.abs(b.now - b.main) - Math.abs(a.now - a.main);
  return { rises: rises.sort(bySize), falls: falls.sort(bySize) };
}
