import {
  byCodePoint,
  type Database,
  type DatabaseRow,
  fileStem,
  Refusal,
  type Statement,
  type Triple,
} from "@cascade-runtime/runtime";
import { listing, notation, type Row } from "../rows.js";
import type { TablesContext } from "./types.js";
import type { Matched, VersionReads } from "./version-reads.js";

/** The shape of a version's database. Bump it whenever `SCHEMA` or what `buildVersion` writes changes: a file is found by its name alone. */
export const DATABASE_FORMAT = 3;

const ROW_SUBJECT = "https://ns.cascadeprotocol.org/cascade#RowSubject";

/** What the vocabulary gives a version's database: what is a code, and what finds a row. */
export interface BuildInputs {
  readonly uriSpaces: readonly string[];
  /** The properties the version's kind is found by. */
  readonly foundBy: readonly string[];
}

/**
 * Where the databases of the versions are kept, which Node gives `Tables`: each a file named by the version and what
 * the vocabulary contributes to it, built once from the version's rows and never changed.
 */
export interface VersionDatabases {
  /**
   * The database of the version whose files are named by `stem`, built from `rows`, its N-Triples, when there is none
   * for these inputs or the one there is damaged; none when there are no rows. With `damaged`, a read found the file
   * damaged: the handle is closed and forgotten, and the file built again whatever its cheap checks say.
   */
  open(
    stem: string,
    inputs: BuildInputs,
    rows: () => Promise<Uint8Array | undefined>,
    damaged?: boolean,
  ): Promise<Database | undefined>;
  /**
   * Whether the package carries a database of the version whose files are named by `stem`, read where it is installed,
   * so its rows need not be copied out of the package to build one.
   */
  inPlace?(stem: string): boolean;
}

/**
 * One file per version, the same for every kind. `term` holds each term once as N-Triples writes it, `row` the
 * version's rows whole, so the file gives them back as they were published. `found` is the row subjects each code finds;
 * `code` the codes the version lists in the order of their notations (kind 0), then the codes it maps to that it does
 * not list (1), then the codes it names that are neither (2), each with its names when it has a preferred one; `maps`
 * a mapping's sources and targets, a precise ingredient's apart; `name` a trigram index of the names.
 */
const SCHEMA = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT) WITHOUT ROWID;
CREATE TABLE term (id INTEGER PRIMARY KEY, iri INTEGER NOT NULL, nt TEXT NOT NULL);
CREATE TABLE row (s INTEGER NOT NULL, p INTEGER NOT NULL, o INTEGER NOT NULL, PRIMARY KEY (s, p, o)) WITHOUT ROWID;
CREATE TABLE found (code INTEGER NOT NULL, s INTEGER NOT NULL, PRIMARY KEY (code, s)) WITHOUT ROWID;
CREATE TABLE code (ord INTEGER PRIMARY KEY, term INTEGER NOT NULL UNIQUE, iri TEXT NOT NULL, kind INTEGER NOT NULL, notation TEXT NOT NULL, folded TEXT NOT NULL, names TEXT);
CREATE TABLE maps (source INTEGER NOT NULL, precise INTEGER NOT NULL, target INTEGER NOT NULL, PRIMARY KEY (source, precise, target)) WITHOUT ROWID;
CREATE VIRTUAL TABLE name USING fts5 (names, content = 'code', content_rowid = 'ord', tokenize = 'trigram case_sensitive 1', detail = none, columnsize = 0);
`;

/** Made once the rows are in: the lookups' indexes. */
const INDEXES = `
CREATE UNIQUE INDEX term_iri ON term (nt) WHERE iri = 1;
CREATE INDEX code_notation ON code (notation);
CREATE INDEX code_folded ON code (folded) WHERE kind = 0;
CREATE INDEX maps_target ON maps (target, source) WHERE precise = 0;
`;

/** The terms of one line of a version's N-Triples: subject, predicate and object, each as the line writes it. */
function termsOf(line: string): readonly [string, string, string] {
  const predicate = line.indexOf("> <") + 2;
  const object = line.indexOf("> ", predicate) + 2;
  return [
    line.slice(0, predicate - 1),
    line.slice(predicate, object - 1),
    line.slice(object, line.length - 2),
  ];
}

/**
 * Writes a version's database from its N-Triples into `db`, an empty file: the rows, the row subjects each code finds,
 * and its listing (`listing`), so that each lookup answers what the text's would. The rows read, which the caller checks
 * the file holds.
 */
export function buildVersion(
  db: Database,
  text: string,
  { uriSpaces, foundBy }: BuildInputs,
): number {
  db.exec(SCHEMA);
  const bySubject =
    foundBy.length > 0 && foundBy.every((each) => each === ROW_SUBJECT);
  const finding = bySubject ? [] : foundBy;
  const ids = new Map<string, number>();
  const addTerm = db.prepare("INSERT INTO term (id, iri, nt) VALUES (?, ?, ?)");
  const id = (nt: string): number => {
    let found = ids.get(nt);
    if (found === undefined) {
      found = ids.size + 1;
      ids.set(nt, found);
      addTerm.run(found, nt.startsWith("<") ? 1 : 0, nt);
    }
    return found;
  };
  let rows = 0;
  db.transaction(() => {
    const addRow = db.prepare("INSERT INTO row (s, p, o) VALUES (?, ?, ?)");
    const addFound = db.prepare(
      "INSERT OR IGNORE INTO found (code, s) VALUES (?, ?)",
    );
    for (let at = 0; at < text.length;) {
      const end = text.indexOf("\n", at);
      const line = text.slice(at, end < 0 ? text.length : end);
      at = end < 0 ? text.length : end + 1;
      if (line === "") continue;
      const [s, p, o] = termsOf(line);
      const [subject, predicate, object] = [id(s), id(p), id(o)];
      addRow.run(subject, predicate, object);
      rows += 1;
      if (finding.includes(ROW_SUBJECT)) addFound.run(subject, subject);
      if (o.startsWith("<") && finding.includes(p.slice(1, -1)))
        addFound.run(object, subject);
    }
    const listed = listing(text, uriSpaces);
    const addCode = db.prepare(
      "INSERT INTO code (ord, term, iri, kind, notation, folded, names) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    const coded = new Set<string>();
    const code = (each: string, kind: number): void => {
      if (coded.has(each)) return;
      coded.add(each);
      const written = notation(uriSpaces, each);
      addCode.run(
        coded.size,
        id(`<${each}>`),
        each,
        kind,
        written,
        // Folded as the text back end does, with JavaScript's `toLowerCase`: SQLite's NOCASE folds ASCII only.
        written.toLowerCase(),
        Object.hasOwn(listed.names, each) ? listed.names[each]! : null,
      );
    };
    for (const each of listed.codes) code(each, 0);
    for (const each of Object.values(listed.mapsTo).flat()) code(each, 1);
    for (const each of Object.keys(listed.names)) code(each, 2);
    const addMap = db.prepare(
      "INSERT INTO maps (source, precise, target) VALUES (?, ?, ?)",
    );
    for (const [into, precise] of [
      [listed.mapsTo, 0],
      [listed.precise, 1],
    ] as const)
      for (const [source, targets] of Object.entries(into))
        for (const target of targets)
          addMap.run(id(`<${source}>`), precise, id(`<${target}>`));
    const addMeta = db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)");
    for (const [key, value] of Object.entries({
      format: String(DATABASE_FORMAT),
      uriSpaces: JSON.stringify(uriSpaces),
      foundBy: JSON.stringify([...foundBy].sort()),
      rows: String(rows),
      reads: bySubject ? "subject" : foundBy.length === 0 ? "all" : "found",
      stating: Object.keys(listed.precise)[0] ?? "",
    }))
      addMeta.run(key, value);
    db.exec(
      "INSERT INTO name (rowid, names) SELECT ord, names FROM code WHERE names IS NOT NULL",
    );
  });
  db.exec(INDEXES);
  db.exec("ANALYZE");
  // With the samples of `sqlite_stat4`, SQLite plans a statement again at every bind: seven times slower a lookup.
  try {
    db.exec("DELETE FROM sqlite_stat4");
  } catch {
    // This SQLite keeps no samples.
  }
  db.exec("ANALYZE sqlite_schema");
  return rows;
}

/** How many rows the database holds, against what its build read: a file cut short holds fewer. */
export function rowsHeld(db: Database): { held: number; read: number } {
  const held = Number(db.prepare("SELECT count(*) AS n FROM row").get()?.n);
  const read = Number(
    db.prepare("SELECT value FROM meta WHERE key = 'rows'").get()?.value,
  );
  return { held, read };
}

const ORDER = new Intl.Collator("en", { numeric: true });

/** `*` and `?` and `[` match only themselves in a GLOB pattern. */
function globbed(text: string): string {
  return text.replace(/[*?[]/g, (char) => `[${char}]`);
}

const TERM = "(SELECT id FROM term WHERE iri = 1 AND nt = ?)";

/** What SQLite says of a file whose pages are damaged, or that is no database. */
export function isDamage(error: unknown): boolean {
  const code = (error as { code?: unknown } | undefined)?.code;
  return (
    typeof code === "string" &&
    (code.startsWith("SQLITE_CORRUPT") || code === "SQLITE_NOTADB")
  );
}

/** A read of a version's database that SQLite found damaged: the file is to be dropped and built again. */
export class DamagedDatabase extends Error {
  override readonly name = "DamagedDatabase";

  constructor(
    readonly database: VersionDatabase,
    cause: unknown,
  ) {
    super("a reference table's database is damaged", { cause });
  }
}

/** A read of a handle another lookup's rebuild has closed: the version's current handle is to be read instead. */
export class ClosedDatabase extends Error {
  override readonly name = "ClosedDatabase";

  constructor(cause: unknown) {
    super("a reference table's database was closed under a read", { cause });
  }
}

type Reading = Pick<Statement, "all" | "get" | "iterate">;

/** A version's database, its statements prepared once. */
export class VersionDatabase {
  readonly #db: Database;
  readonly #statements = new Map<string, Reading>();
  readonly #meta: ReadonlyMap<string, string>;

  constructor(db: Database) {
    this.#db = db;
    this.#meta = new Map(
      db
        .prepare("SELECT key, value FROM meta")
        .all()
        .map(({ key, value }) => [String(key), String(value)]),
    );
  }

  /** Runs `work`, which reads the file; damage SQLite finds in it is the file's, not the lookup's. */
  #guard<T>(work: () => T): T {
    try {
      return work();
    } catch (error) {
      if (isDamage(error)) throw new DamagedDatabase(this, error);
      if (error instanceof TypeError && /not open/.test(error.message))
        throw new ClosedDatabase(error);
      throw error;
    }
  }

  #run(sql: string): Reading {
    let found = this.#statements.get(sql);
    if (found === undefined) {
      const statement = this.#guard(() => this.#db.prepare(sql));
      const guard = <T>(work: () => T): T => this.#guard(work);
      found = {
        all: (...parameters) => guard(() => statement.all(...parameters)),
        get: (...parameters) => guard(() => statement.get(...parameters)),
        iterate(...parameters) {
          const rows = guard(() => statement.iterate(...parameters));
          const guarded: IterableIterator<DatabaseRow> = {
            next: () => guard(() => rows.next()),
            return: (value) => rows.return?.(value) ?? { done: true, value },
            throw: (error) => {
              if (rows.throw === undefined) throw error;
              return rows.throw(error);
            },
            [Symbol.iterator]: () => guarded,
          };
          return guarded;
        },
      };
      this.#statements.set(sql, found);
    }
    return found;
  }

  rowsAbout(subject: string): Row[] {
    return this.#run(
      `SELECT p.nt AS p, o.nt AS o FROM row JOIN term p ON p.id = row.p JOIN term o ON o.id = row.o WHERE row.s = ${TERM}`,
    )
      .all(`<${subject}>`)
      .map(({ p, o }) => `${String(p)} ${String(o)}`)
      .sort(byCodePoint)
      .map((line) => {
        const at = line.indexOf("> ");
        return { predicate: line.slice(1, at), object: line.slice(at + 2) };
      });
  }

  found(codes: readonly string[]): Map<string, readonly string[]> {
    const found = new Map<string, readonly string[]>();
    if (this.#meta.get("reads") !== "found") return found;
    const statement = this.#run(
      `SELECT s.nt AS s FROM found JOIN term s ON s.id = found.s WHERE found.code = ${TERM}`,
    );
    for (const code of codes) {
      const subjects = statement
        .all(`<${code}>`)
        .map(({ s }) => String(s).slice(1, -1))
        .sort();
      if (subjects.length > 0) found.set(code, subjects);
    }
    return found;
  }

  /** The N-Triples lines of the rows the codes find, in their order in the version: every row of a kind found by nothing. */
  lines(codes: ReadonlySet<string>): string[] {
    const reads = this.#meta.get("reads");
    const rows = (where: string, ...parameters: unknown[]): string[] =>
      this.#run(
        `SELECT s.nt AS s, p.nt AS p, o.nt AS o FROM row JOIN term s ON s.id = row.s JOIN term p ON p.id = row.p JOIN term o ON o.id = row.o ${where}`,
      )
        .all(...parameters)
        .map(({ s, p, o }) => `${String(s)} ${String(p)} ${String(o)} .`)
        .sort(byCodePoint);
    if (reads === "all") return rows("");
    if (codes.size === 0) return [];
    const keys = JSON.stringify([...codes].map((code) => `<${code}>`));
    return rows(
      reads === "subject"
        ? "WHERE row.s IN (SELECT term.id FROM json_each(?) AS c JOIN term ON term.iri = 1 AND term.nt = c.value)"
        : "WHERE row.s IN (SELECT found.s FROM json_each(?) AS c JOIN term ON term.iri = 1 AND term.nt = c.value JOIN found ON found.code = term.id)",
      keys,
    );
  }

  #maps(code: string, precise: number): string[] {
    return this.#run(
      `SELECT t.nt AS t FROM maps JOIN term t ON t.id = maps.target WHERE maps.source = ${TERM} AND maps.precise = ?`,
    )
      .all(`<${code}>`, precise)
      .map(({ t }) => String(t).slice(1, -1))
      .sort();
  }

  mapsTo(code: string): string[] {
    return this.#maps(code, 0);
  }

  precise(code: string): string[] {
    return this.#maps(code, 1);
  }

  stating(): string | undefined {
    const stating = this.#meta.get("stating");
    return stating === undefined || stating === "" ? undefined : stating;
  }

  mappedFrom(target: string): string[] {
    return this.#run(
      `SELECT c.iri AS iri FROM maps JOIN code c ON c.term = maps.source WHERE c.kind = 0 AND maps.target = ${TERM} AND maps.precise = 0 ORDER BY c.ord`,
    )
      .all(`<${target}>`)
      .map(({ iri }) => String(iri));
  }

  codeNamed(written: string): string | undefined {
    const found = this.#run(
      "SELECT iri FROM code WHERE notation = ? AND kind < 2 ORDER BY ord LIMIT 1",
    ).get(written);
    return found === undefined ? undefined : String(found.iri);
  }

  listedCount(): number {
    return Number(
      this.#run("SELECT count(*) AS n FROM code WHERE kind = 0").get()?.n,
    );
  }

  listedPage(offset: number, size: number): string[] {
    return this.#run(
      "SELECT iri FROM code WHERE kind = 0 ORDER BY ord LIMIT ? OFFSET ?",
    )
      .all(size, offset)
      .map(({ iri }) => String(iri));
  }

  /** The codes the version lists, in the order of their notations, with their notations. */
  *listed(): Generator<{ iri: string; notation: string }> {
    for (const { iri, notation } of this.#run(
      "SELECT iri, notation FROM code WHERE kind = 0 ORDER BY ord",
    ).iterate())
      yield { iri: String(iri), notation: String(notation) };
  }

  /** The codes whose names hold the text, already lowercased. */
  namesHolding(wanted: string): string[] {
    return this.#run(
      "SELECT code.iri AS iri FROM name JOIN code ON code.ord = name.rowid WHERE name.names GLOB ?",
    )
      .all(`*${globbed(wanted)}*`)
      .map(({ iri }) => String(iri));
  }

  /** Of the codes, those the version gives a preferred name. */
  named(codes: readonly string[]): Set<string> {
    return new Set(
      this.#run(
        "SELECT code.iri AS iri FROM json_each(?) AS c JOIN term ON term.iri = 1 AND term.nt = c.value JOIN code ON code.term = term.id WHERE code.names IS NOT NULL",
      )
        .all(JSON.stringify(codes.map((code) => `<${code}>`)))
        .map(({ iri }) => String(iri)),
    );
  }

  /** The codes the version lists whose notation is the text, ignoring case as JavaScript does. */
  notedAs(wanted: string): string[] {
    return this.#run("SELECT iri FROM code WHERE kind = 0 AND folded = ?")
      .all(wanted.toLowerCase())
      .map(({ iri }) => String(iri));
  }

  /** Of the codes, those the version lists, each with its place and notation. */
  listedAmong(
    codes: readonly string[],
  ): { iri: string; ord: number; notation: string }[] {
    return this.#run(
      "SELECT code.iri AS iri, code.ord AS ord, code.notation AS notation FROM json_each(?) AS c JOIN term ON term.iri = 1 AND term.nt = c.value JOIN code ON code.term = term.id WHERE code.kind = 0",
    )
      .all(JSON.stringify(codes.map((code) => `<${code}>`)))
      .map(({ iri, ord, notation }) => ({
        iri: String(iri),
        ord: Number(ord),
        notation: String(notation),
      }));
  }
}

/** The reads over each version's database, opened once and held for the life of the process. */
export class SqlReads implements VersionReads {
  readonly derives = false;
  readonly #context: Pick<
    TablesContext,
    "references" | "terms" | "files" | "options"
  >;
  readonly #databases: VersionDatabases;
  readonly #opened = new Map<string, Promise<VersionDatabase>>();
  readonly #versions = new WeakMap<VersionDatabase, string>();

  constructor(
    context: Pick<TablesContext, "references" | "terms" | "files" | "options">,
    databases: VersionDatabases,
  ) {
    this.#context = context;
    this.#databases = databases;
  }

  /**
   * Reads from a version's database, and when SQLite finds the file damaged, closes it, forgets it, builds it again
   * and reads once more; a second finding is a refusal, as missing rows are. A read of a handle that a rebuild by another
   * lookup closed is read again on the version's current one, never more than twice.
   */
  async #reading<T>(read: () => Promise<T>): Promise<T> {
    let rebuilt = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await read();
      } catch (error) {
        if (error instanceof ClosedDatabase) continue;
        if (!(error instanceof DamagedDatabase)) throw error;
        if (rebuilt)
          throw new Refusal(
            `the tables' database of ${this.#versions.get(error.database) ?? "a version"} is damaged, and still is once built again`,
          );
        rebuilt = true;
        await this.#rebuilt(error.database);
      }
    }
    throw new Refusal("the tables' database was closed under every read of it");
  }

  /** Builds again the database a read found damaged, unless another read has already. */
  async #rebuilt(damaged: VersionDatabase): Promise<void> {
    const version = this.#versions.get(damaged);
    if (version === undefined) return;
    const stem = fileStem(version);
    const before = this.#opened.get(stem);
    if ((await before) !== damaged || this.#opened.get(stem) !== before) return;
    this.#opened.delete(stem);
    await this.database(version, true);
  }

  /** The version's database, built from its rows the first time any process asks for it. */
  database(version: string, damaged = false): Promise<VersionDatabase> {
    let stem: string;
    try {
      stem = fileStem(version);
    } catch (error) {
      return Promise.reject(
        new Refusal(
          `the tables hold ${version}: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    }
    let found = this.#opened.get(stem);
    if (found === undefined) {
      found = (async () => {
        const [references, { uriSpaces, foundBy }] = await Promise.all([
          this.#context.references(),
          this.#context.terms(),
        ]);
        const kind = references.kindOf(references.seriesOf(version) ?? "");
        const open = (again: boolean) =>
          this.#databases.open(
            stem,
            { uriSpaces, foundBy: foundBy.get(kind ?? "") ?? [] },
            () => this.#context.files.read(`${stem}.ttl`),
            again,
          );
        const db = await open(damaged);
        if (db === undefined)
          throw new Refusal(`the tables hold no rows for ${version}`);
        let opened: VersionDatabase;
        try {
          opened = new VersionDatabase(db);
        } catch (error) {
          if (!isDamage(error)) throw error;
          try {
            opened = new VersionDatabase((await open(true))!);
          } catch (again) {
            if (!isDamage(again)) throw again;
            throw new Refusal(
              `the tables' database of ${version} is damaged, and still is once built again`,
            );
          }
        }
        this.#versions.set(opened, version);
        return opened;
      })();
      const made = found;
      made.catch(() => {
        if (this.#opened.get(stem) === made) this.#opened.delete(stem);
      });
      this.#opened.set(stem, made);
    }
    return found;
  }

  async rowsAbout(version: string, subject: string): Promise<Row[]> {
    return this.#reading(async () =>
      (await this.database(version)).rowsAbout(subject),
    );
  }

  async found(
    version: string,
    codes: readonly string[],
  ): Promise<ReadonlyMap<string, readonly string[]>> {
    return this.#reading(async () =>
      (await this.database(version)).found(codes),
    );
  }

  async mapsTo(version: string, code: string): Promise<readonly string[]> {
    return this.#reading(async () =>
      (await this.database(version)).mapsTo(code),
    );
  }

  async precise(version: string, code: string): Promise<readonly string[]> {
    return this.#reading(async () =>
      (await this.database(version)).precise(code),
    );
  }

  async stating(version: string): Promise<string | undefined> {
    return this.#reading(async () => (await this.database(version)).stating());
  }

  async mappedFrom(
    version: string,
    target: string,
  ): Promise<readonly string[]> {
    return this.#reading(async () =>
      (await this.database(version)).mappedFrom(target),
    );
  }

  async codeNamed(
    version: string,
    written: string,
  ): Promise<string | undefined> {
    return this.#reading(async () =>
      (await this.database(version)).codeNamed(written),
    );
  }

  search(
    versions: readonly string[],
    names: readonly string[],
    wanted: string,
    offset: number,
    size: number,
  ): Promise<Matched> {
    return this.#reading(() =>
      this.#search(versions, names, wanted, offset, size),
    );
  }

  async #search(
    versions: readonly string[],
    names: readonly string[],
    wanted: string,
    offset: number,
    size: number,
  ): Promise<Matched> {
    const searched = await Promise.all(
      versions.map((version) => this.database(version)),
    );
    if (wanted === "") return everyCode(searched, offset, size);
    const { uriSpaces } = await this.#context.terms();
    const naming = await Promise.all(
      names.map((version) => this.database(version)),
    );
    const candidates = new Set<string>();
    for (const [at, db] of naming.entries()) {
      const holding = db.namesHolding(wanted);
      const earlier = naming.slice(0, at);
      const namedBefore = new Set(
        earlier.flatMap((each) => [...each.named(holding)]),
      );
      for (const code of holding)
        if (!namedBefore.has(code)) candidates.add(code);
    }
    const written = [
      wanted,
      ...uriSpaces
        .filter((space) => wanted.startsWith(space.toLowerCase()))
        .map((space) => wanted.slice(space.length)),
    ];
    for (const db of searched)
      for (const each of written)
        for (const code of db.notedAs(each))
          if (
            code.slice(-wanted.length).toLowerCase() === wanted &&
            (code.toLowerCase() === wanted ||
              notation(uriSpaces, code).toLowerCase() === wanted)
          )
            candidates.add(code);
    const placed = new Map<
      string,
      { notation: string; list: number; ord: number }
    >();
    const asked = [...candidates];
    for (const [list, db] of searched.entries())
      for (const { iri, ord, notation } of db.listedAmong(asked))
        if (!placed.has(iri)) placed.set(iri, { notation, list, ord });
    const matched = [...placed]
      .sort(
        ([, a], [, b]) =>
          ORDER.compare(a.notation, b.notation) ||
          a.list - b.list ||
          a.ord - b.ord,
      )
      .map(([code]) => code);
    return {
      total: matched.length,
      codes: matched.slice(offset, offset + size),
    };
  }

  async triples(
    version: string,
    codes: ReadonlySet<string>,
  ): Promise<Triple[]> {
    const [references, terms] = await Promise.all([
      this.#context.references(),
      this.#context.terms(),
    ]);
    return references.rows(version, { codes, terms });
  }

  /** The N-Triples lines of the rows the codes find in a version, which `References.rows` parses. */
  async lines(version: string, codes: ReadonlySet<string>): Promise<string[]> {
    return this.#reading(async () =>
      (await this.database(version)).lines(codes),
    );
  }

  async keep(versions: readonly string[]): Promise<number> {
    for (const version of versions)
      try {
        await this.database(version);
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
      }
    return 0;
  }

  forget(version: string): void {
    void version;
  }
}

/**
 * Every code the databases list, merged in the order of their notations, each once, as `merged` merges listings: a
 * code that collates equal to another keeps the order of the lists it is in.
 */
function everyCode(
  searched: readonly VersionDatabase[],
  offset: number,
  size: number,
): Matched {
  if (searched.length === 1)
    return {
      total: searched[0]!.listedCount(),
      codes: searched[0]!.listedPage(offset, size),
    };
  const cursors = searched.map((db) => db.listed());
  const heads = cursors.map((cursor) => cursor.next());
  const seen = new Set<string>();
  const codes: string[] = [];
  for (;;) {
    let next = -1;
    for (const [at, head] of heads.entries())
      if (
        !head.done &&
        (next < 0 ||
          ORDER.compare(
            head.value.notation,
            (heads[next] as IteratorYieldResult<{ notation: string }>).value
              .notation,
          ) < 0)
      )
        next = at;
    if (next < 0) break;
    const { iri } = (
      heads[next] as IteratorYieldResult<{ iri: string; notation: string }>
    ).value;
    heads[next] = cursors[next]!.next();
    if (seen.has(iri)) continue;
    seen.add(iri);
    if (seen.size > offset && codes.length < size) codes.push(iri);
  }
  return { total: seen.size, codes };
}
