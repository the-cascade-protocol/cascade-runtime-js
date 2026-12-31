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
/** The row of a step that holds the steps of all its statements together, those too small to be kept too. */
export const TOTAL = "all statements";

export const rowKey = (step: string, statement: string) =>
  `${step}\t${statement}`;

/** The table of `counts`, a statement of few steps left out unless `kept`, main's table, has it. */
export function tableOf(
  pods: readonly string[],
  counts: Iterable<Omit<Row, "why">>,
  kept?: Table,
): Table {
  const rows = new Map<string, Row>();
  const totals = new Map<string, number[]>();
  const keep = (row: Omit<Row, "why">) => {
    const key = rowKey(row.step, row.statement);
    const held = kept?.rows.get(key);
    if (held !== undefined || Math.max(...row.counts) >= FLOOR)
      rows.set(key, { ...row, why: held?.why ?? "" });
  };
  for (const row of counts) {
    const total = totals.get(row.step) ?? pods.map(() => 0);
    totals.set(
      row.step,
      total.map((sum, pod) => sum + row.counts[pod]!),
    );
    keep(row);
  }
  for (const [step, total] of totals)
    keep({ step, statement: TOTAL, counts: total });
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

/** One count that is not the kept one. */
export interface Difference {
  readonly step: string;
  readonly statement: string;
  readonly pod: string;
  readonly main: number;
  readonly now: number;
}

/** Every count, of a statement on a pod, that is not the kept one; a statement one side does not have counts none. */
export function differences(main: Table, now: Table): Difference[] {
  const rows = new Map([...main.rows, ...now.rows]);
  return [...rows].flatMap(([key, { step, statement }]) =>
    now.pods.flatMap((pod, i) => {
      const was = main.rows.get(key)?.counts[i] ?? 0;
      const is = now.rows.get(key)?.counts[i] ?? 0;
      return was === is ? [] : [{ step, statement, pod, main: was, now: is }];
    }),
  );
}

/** The statements whose text is not among the kept ones, each on its dearest pod, the dearest first. */
export function added(main: Table, now: Table): Omit<Difference, "main">[] {
  return [...now.rows]
    .filter(([key, row]) => row.statement !== TOTAL && !main.rows.has(key))
    .map(([, { step, statement, counts }]) => {
      const most = Math.max(...counts);
      return {
        step,
        statement,
        pod: now.pods[counts.indexOf(most)]!,
        now: most,
      };
    })
    .sort((a, b) => b.now - a.now);
}

/** How many files of an encrypted pod two counts may differ by and be the same work. */
const FILES_APART = 2;

/** The acts whose files left the kept count by more than a quarter and more than two, each way, with both counts. */
export function filesMoved<Act extends string>(
  main: Readonly<Record<Act, number>>,
  now: Readonly<Record<Act, number>>,
) {
  const acts = (Object.keys(now) as Act[]).map(
    (act) => [act, main[act], now[act]] as const,
  );
  const past = (over: number, under: number) =>
    over > under * 1.25 && over - under > FILES_APART;
  return {
    rises: acts.filter(([, was, is]) => past(is, was)),
    falls: acts.filter(([, was, is]) => past(was, is)),
  };
}

/** The repositories at another commit than the kept one, with both. */
export function commitsDiffering(
  kept: Readonly<Record<string, string>>,
  now: Readonly<Record<string, string>>,
): [string, string | undefined, string | undefined][] {
  return Object.keys({ ...kept, ...now })
    .filter((name) => kept[name] !== now[name])
    .map((name) => [name, kept[name], now[name]]);
}

/**
 * What rose past `FACTOR` times main's count, and what fell as far below it, each on the pod it moved most on. A statement
 * whose text changed is a new one: the new statements of a step together are held to what the step's statements that no longer run cost on
 * main, so that a query written again is compared with the query it was. A step's `TOTAL` is held like a statement, so that
 * work split into many small statements is seen.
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
      (row) =>
        row.statement !== TOTAL && !now.rows.has(rowKey(step, row.statement)),
    );
    const total = rowKey(step, TOTAL);
    const none = now.pods.map(() => 0);
    judge(
      step,
      main.rows.get(total)?.counts ?? none,
      now.rows.get(total)?.counts ?? none,
      () => ({ statement: TOTAL, fresh: false }),
    );
    const fresh: Row[] = [];
    for (const row of of(now)) {
      if (row.statement === TOTAL) continue;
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
