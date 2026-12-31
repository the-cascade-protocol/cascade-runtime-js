import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type {
  Database as Connection,
  PreparedStatement,
  Sqlite3Static,
} from "@sqlite.org/sqlite-wasm";
import { tablesBeside, type Pod } from "cascade-runtime";
import { keptOn } from "@cascade-runtime/pod-store/kept";
import { type StoreCalls, storeSql } from "@cascade-runtime/pod-store/node";
import { sqlite } from "@cascade-runtime/pod-store/wasm-database";
import { wasmShelf } from "@cascade-runtime/pod-store/wasm-shelf";
import { appPackageUrl } from "@cascade-runtime/runtime";
import { openFolderPod } from "../src/node/folder-pod.js";
import { filesBeside, resolved } from "../src/node/resolved.js";
import { claimProfiles } from "./claiming.js";
import { pinClock } from "./perf-clock.js";
import { readsOf } from "./store-reads.js";
import { FIRST, pullOfShape, type Shape } from "./store-shapes.js";
import { APP, subjectSession, written } from "./writing.js";

/** `sqlite_stat1`: a row is a table, an index and its figures, joined by a bar. */
export type Statistics = readonly string[];
/** What SQLite was told of the tables at each measuring of a step, by step. */
export type Measured = Readonly<Record<string, readonly Statistics[]>>;
/** The steps SQLite's machine took, by step of the app's order and then by statement. */
export type Work = ReadonlyMap<string, ReadonlyMap<string, number>>;

/** A statement as it is named: its text on one line, any run of placeholders as one, cut, and a digest of the whole. */
export function statementName(sql: string): string {
  const text = sql
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\?(, ?\?)+/g, "?…")
    .replace(/\(\?…?\)(, ?\(\?…?\))+/g, "(?)…");
  const digest = createHash("sha256").update(text).digest("hex").slice(0, 8);
  return `${digest} ${text.slice(0, 110)}`;
}

/** The last statement `measure` runs, after which the statistics are those of the pod itself. */
const MEASURED = "RELEASE measuring";

const statisticsOf = (db: Connection): Statistics =>
  db.selectValue("SELECT 1 FROM sqlite_schema WHERE name = 'sqlite_stat1'") ===
  undefined
    ? []
    : (db.selectValues(
        "SELECT tbl || '|' || coalesce(idx, '') || '|' || stat FROM sqlite_stat1 ORDER BY 1",
      ) as string[]);

function tell(db: Connection, statistics: Statistics): void {
  if (statisticsOf(db).length === 0) db.exec("ANALYZE");
  db.exec("DELETE FROM sqlite_stat1");
  for (const row of statistics) {
    const [table, index, stat] = row.split("|");
    db.exec({
      sql: "INSERT INTO sqlite_stat1 (tbl, idx, stat) VALUES (?, nullif(?, ''), ?)",
      bind: [table!, index!, stat!],
    });
  }
  db.exec("ANALYZE sqlite_schema");
}

/** Counts what each statement of a store in SQLite's WebAssembly build costs, and says how large its tables are. */
class Counter {
  readonly work = new Map<string, Map<string, number>>();
  readonly measured: Record<string, Statistics[]> = {};
  /** Each statement that ran, by its name, whole. */
  readonly statements = new Map<string, string>();
  /** The statements of the texts seen, so that each is named once. */
  readonly #names = new Map<string, string>();
  #step = "open";
  #counting = true;
  #told: Statistics | undefined;

  constructor(readonly told: Measured | undefined) {}

  /** Runs `work` as the step `name`, which is also that of what the pod does before the next. */
  async during<T>(name: string, work: () => T | Promise<T>): Promise<T> {
    this.#step = name;
    return await work();
  }

  /** SQLite's module, each database of which is counted. */
  counted(real: Sqlite3Static): Sqlite3Static {
    const watch = (db: Connection) => this.#watch(real, db);
    const after = (db: Connection) => this.#afterMeasuring(db);
    const counting = () => this.#counting;
    class Counted extends real.oo1.DB {
      /** The SQL of each statement prepared, by its address: the store lets go of none before its database closes. */
      readonly #prepared: Map<unknown, string>;
      constructor(...given: ConstructorParameters<typeof real.oo1.DB>) {
        super(...given);
        this.#prepared = watch(this);
      }
      override prepare(sql: string): PreparedStatement {
        const statement = super.prepare(sql);
        // The counter's own statements are let go of, and another then takes their address.
        if (counting()) this.#prepared.set(statement.pointer, sql);
        return statement;
      }
      override exec(...given: unknown[]): never {
        const done = (super.exec as (...all: unknown[]) => never)(...given);
        if (given[0] === MEASURED) after(this);
        return done;
      }
    }
    return Object.create(real, {
      oo1: { value: Object.create(real.oo1, { DB: { value: Counted } }) },
    }) as Sqlite3Static;
  }

  /** Counts each statement as SQLite says it is done; gives the map its SQL is looked up in before SQLite is asked. */
  #watch({ capi, wasm }: Sqlite3Static, db: Connection): Map<unknown, string> {
    const prepared = new Map<unknown, string>();
    // The function itself, not the package's checked call of it: it is asked hundreds of thousands of times.
    const status = (
      wasm.exports as unknown as Record<
        "sqlite3_stmt_status",
        (statement: unknown, what: number, reset: number) => number
      >
    ).sqlite3_stmt_status;
    // The package's types leave out the last argument, the context the callback is handed.
    const trace = capi.sqlite3_trace_v2 as (
      ...given: [...Parameters<typeof capi.sqlite3_trace_v2>, context: number]
    ) => unknown;
    trace(
      db.pointer!,
      capi.SQLITE_TRACE_PROFILE,
      (_reason, _context, statement) => {
        const steps = status(statement, capi.SQLITE_STMTSTATUS_VM_STEP, 1);
        if (this.#counting)
          this.#add(
            prepared.get(statement) ?? capi.sqlite3_sql(statement as never)!,
            steps,
          );
        return 0;
      },
      0,
    );
    return prepared;
  }

  #add(sql: string, steps: number): void {
    let name = this.#names.get(sql);
    if (name === undefined) {
      name = statementName(sql);
      this.#names.set(sql, name);
      this.statements.set(name, sql);
    }
    let of = this.work.get(this.#step);
    if (of === undefined) this.work.set(this.#step, (of = new Map()));
    of.set(name, (of.get(name) ?? 0) + steps);
  }

  /** Keeps what the store measured; a pod told a larger one's figures is told them again, those of the same measuring. */
  #afterMeasuring(db: Connection): void {
    this.#counting = false;
    const seen = (this.measured[this.#step] ??= []);
    seen.push(statisticsOf(db));
    if (this.told !== undefined) {
      const of = this.told[this.#step];
      this.#told = of?.[Math.min(seen.length, of.length) - 1] ?? this.#told;
      if (this.#told !== undefined) tell(db, this.#told);
    }
    this.#counting = true;
  }
}

/** What a pod's work was, and the image of its store after it. */
export interface Counted {
  readonly work: Work;
  readonly measured: Measured;
  readonly statements: ReadonlyMap<string, string>;
  readonly image: Uint8Array;
}

/** The steps an app makes of a pod, in its order: `run` is handed each by its name. */
export async function appsOrder(
  open: () => Promise<{ pod: Pod; reads: () => StoreCalls }>,
  shape: Shape,
  count: number,
  run: <T>(step: string, work: () => T | Promise<T>) => Promise<T>,
): Promise<void> {
  // Warmed within the step: what a pod does as it opens would else be counted in whichever step it falls in.
  const warmed = async () => {
    const opened = await open();
    await opened.pod.warm();
    return opened;
  };
  let { pod, reads } = await run("open", warmed);
  let session = await subjectSession(pod);
  const taken = async (records: number, before: string, changed = false) => {
    const pull = await pullOfShape(shape, records, changed);
    const done = written(
      await run(`${before}import`, () =>
        session.import(pull, { match: false }),
      ),
    );
    if (done.unclaimedProfiles.length > 0)
      await run(`${before}claim`, () =>
        claimProfiles(pod, session, done.unclaimedProfiles),
      );
    if (done.activity === undefined)
      throw new Error(`the ${before}import of ${shape} brought nothing`);
    await run(`${before}match`, () => pod.match(done.activity));
  };
  const readAll = async (before: string) => {
    for (const [name, read] of readsOf(reads(), pod.subject))
      await run(`${before}${name}`, read);
  };
  if (shape === "small first") await taken(FIRST, "first ");
  await taken(count, "");
  await taken(count + 20, "20 more: ");
  await taken(count + 20, "one changed: ", true);
  await readAll("read ");
  await run("close", () => pod.close());
  ({ pod, reads } = await run("reopen", warmed));
  session = await subjectSession(pod);
  await readAll("read again ");
  await run("close again", () => pod.close());
}

/**
 * The work of a pod of `count` records of a shape in SQLite's WebAssembly build, the one build that counts, through an
 * app's order of calls. `told` is what a large pod of the shape measured, which the store is told at each measuring in
 * place of its own figures, so that it plans as the large pod does.
 */
export async function workOf(
  shape: Shape,
  count: number,
  told?: Measured,
  onStep: (step: string) => void = () => {},
): Promise<Counted> {
  const folder = await mkdtemp(join(tmpdir(), "store-work-"));
  const unpin = pinClock({ seed: `store-work ${shape} ${count}` });
  try {
    const counter = new Counter(told);
    const images = new Map<string, Uint8Array>();
    const sql = storeSql();
    const shelf = wasmShelf(counter.counted(await sqlite()), sql, {
      read: async (place) => images.get(place),
      write: async (place, image) => void images.set(place, image),
      remove: async (place) => void images.delete(place),
    });
    // A store in memory is copied out whole after each step, which a store in a file is not.
    delete shelf.save;
    const at = join(folder, "pod");
    const parts = {
      ...(await resolved()),
      beside: filesBeside,
      tables: await tablesBeside(dirname(at)),
    };
    let calls: StoreCalls | undefined;
    await appsOrder(
      async () => {
        const pod = await openFolderPod(
          {
            ...parts,
            keepStore: async (files, address, beside, inputs) => {
              const kept = await keptOn(
                shelf,
                sql,
                files,
                address,
                beside,
                inputs,
              );
              calls = kept.reads;
              return kept;
            },
          },
          at,
          { app: appPackageUrl(APP) },
        );
        return { pod, reads: () => calls! };
      },
      shape,
      count,
      (step, work) => {
        onStep(step);
        return counter.during(step, work);
      },
    );
    if (counter.measured["import"] === undefined)
      throw new Error("the store measured nothing as it took in an import");
    const [image] = images.values();
    if (image === undefined) throw new Error("the store was not kept");
    return {
      work: counter.work,
      measured: counter.measured,
      statements: counter.statements,
      image,
    };
  } finally {
    unpin();
    await rm(folder, { recursive: true, force: true });
  }
}
