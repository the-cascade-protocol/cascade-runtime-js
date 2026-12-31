import type { Database } from "@cascade-runtime/runtime";
import type { TableRows } from "./tables.js";
import { long, short } from "./terms.js";

// Whether a result is a laboratory's (the vocabulary's runtime/currency.feature, C11), which lists hold it, and which
// results the five result rules compare (runtime/matcher.feature, M3).

/** A result its source says is a laboratory's. */
export const LAB_RESULT = "cascade:LaboratoryTestResult";
/** A result its source does not say is one: a vital sign, a smoking status, or one it gave no category. */
export const OBSERVATION = "cascade:Observation";

export const isResult = (kind: string | undefined): boolean =>
  kind === LAB_RESULT || kind === OBSERVATION;

const CODE_CLASSES = "cascade:CodeClasses";
const CODE_CLASS = "cascade:codeClass";
/** The class of a laboratory's test, in LOINC's CLASSTYPE. */
const LABORATORY_CLASS = "1";

const HL7_CATEGORIES =
  "http://terminology.hl7.org/CodeSystem/observation-category";
/** The categories that say a laboratory made the result, each by its code system and code. */
const SAYS_LABORATORY: readonly (readonly [string, string])[] = [
  [HL7_CATEGORIES, "laboratory"],
  ["http://terminology.hl7.org/CodeSystem/v2-0074", "LAB"],
];

export type LaboratoryWord = "stated" | "by-table" | "no" | "unknown";

/** Whether a result is a laboratory's, and the version of the table that says so, by its full name, when one does. */
export interface LaboratoryAnswer {
  readonly answer: LaboratoryWord;
  readonly table?: string;
}

/** The answers from the one an entry takes first: a member's that says yes, then one nobody has settled, then no. */
const FIRST: readonly LaboratoryWord[] = [
  "stated",
  "by-table",
  "unknown",
  "no",
];

/** Whether a version (an SQL expression) states the category. */
const states = (version: string, category: string): string =>
  `EXISTS (SELECT 1 FROM other category INDEXED BY other_subject WHERE category.subject = ${version}
     AND category.predicate = 'cascade:observationCategory' AND ${category})`;

const LABORATORY_CATEGORY = SAYS_LABORATORY.map(
  ([system, code]) =>
    `(category.datatype = '${system}' AND category.object = '${code}')`,
).join(" OR ");

/** Whether a version's own categories say it is no laboratory's: a code of HL7's observation categories, and none that says it is. */
export const categorySaysNo = (
  categories: readonly { readonly object: string; readonly datatype: string }[],
): boolean =>
  categories.some(({ datatype }) => datatype === HL7_CATEGORIES) &&
  !categories.some(({ object, datatype }) =>
    SAYS_LABORATORY.some(
      ([system, code]) => datatype === system && object === code,
    ),
  );

/** The entries `kind: "lab-result"` lists. The partial indexes of `entry` name the same condition. */
export const LAB_LISTED = (entry = ""): string => `${entry}laboratory <> 'no'`;

/**
 * The entries of `kind`, a record class, that a list of the kind holds: a result nobody has classified is in both, and one
 * of both classes whose current version puts it elsewhere is with the observations, so that a list holds every result.
 */
export const listedAs = (kind: string, entry = ""): string =>
  kind === LAB_RESULT
    ? LAB_LISTED(entry)
    : kind === OBSERVATION
      ? `${entry}laboratory IN ('no', 'unknown')`
      : `${entry}kind = '${kind}'`;

/** The kinds whose lists hold an entry of `kind` with this answer: `listedAs`, of one entry. */
export function listsOf(kind: string, answer: unknown): readonly string[] {
  switch (answer) {
    case "stated":
    case "by-table":
      return [LAB_RESULT];
    case "unknown":
      return [LAB_RESULT, OBSERVATION];
    case "no":
      return [OBSERVATION];
    default:
      return [kind];
  }
}

/** The answer an entry gives of its members' answers. */
export function answerOf(
  answers: readonly LaboratoryAnswer[],
): LaboratoryAnswer | undefined {
  for (const word of FIRST) {
    const found = answers
      .filter(({ answer }) => answer === word)
      .sort((a, b) => ((a.table ?? "") < (b.table ?? "") ? -1 : 1))[0];
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * The answer of each member of an entry, read from its current version and the pod's current code classes. Kept on the
 * entry's row, so that a list pages by it; `refresh` works the rows out again when the table they were read from changed.
 */
export class Laboratory {
  readonly #members;
  readonly #codes;

  constructor(
    readonly db: Database,
    readonly rows: TableRows,
    /** The table of the entries' members: the everyday lens's, or another's. */
    members = "entry_member",
  ) {
    this.#members = db.prepare(
      `SELECT member.entry, member.record, current.version, record.kind,
              ${states("current.version", `(${LABORATORY_CATEGORY})`)} AS stated,
              ${states("current.version", `category.datatype = '${HL7_CATEGORIES}'`)} AS categorized,
              EXISTS (SELECT 1 FROM is_a WHERE is_a.subject = member.record AND is_a.class = '${OBSERVATION}') AS observed
       FROM json_each(?) wanted
       CROSS JOIN ${members} member ON member.entry = wanted.value
       CROSS JOIN record ON record.iri = member.record AND record.kind IN ('${LAB_RESULT}', '${OBSERVATION}')
       CROSS JOIN current ON current.record = member.record`,
    );
    this.#codes = db.prepare(
      `SELECT DISTINCT said.subject AS version, said.object AS code FROM json_each(?) wanted
       CROSS JOIN other said INDEXED BY other_subject ON said.subject = wanted.value AND said.predicate = 'cascade:testCode'`,
    );
  }

  /** The current code classes versions, by series, then version. */
  #tables(): string[] {
    this.rows.forget();
    return this.rows
      .origins(CODE_CLASSES)
      .filter((origin) => this.rows.current(origin));
  }

  /** The answer of each member of the entries named that is a lab result or an observation, by entry and record. */
  of(entries: readonly string[]): Map<string, Map<string, LaboratoryAnswer>> {
    const found = new Map<string, Map<string, LaboratoryAnswer>>();
    if (entries.length === 0) return found;
    const answered = (row: Record<string, unknown>, is: LaboratoryAnswer) => {
      const entry = String(row["entry"]);
      const of = found.get(entry) ?? new Map<string, LaboratoryAnswer>();
      found.set(entry, of.set(String(row["record"]), is));
    };
    const asked = [];
    for (const row of this.#members.all(JSON.stringify(entries)))
      if (row["stated"] === 1) answered(row, { answer: "stated" });
      // A lab result that another document gave as an observation is what its current version's category says.
      else if (row["categorized"] === 1 && row["observed"] === 1)
        answered(row, { answer: "no" });
      else if (row["kind"] === LAB_RESULT) answered(row, { answer: "stated" });
      else asked.push(row);
    if (asked.length === 0) return found;
    const tables = this.#tables();
    const codes = new Map<string, string[]>();
    if (tables.length > 0)
      for (const row of this.#codes.all(
        JSON.stringify(asked.map((each) => each["version"])),
      )) {
        const version = String(row["version"]);
        codes.set(version, [
          ...(codes.get(version) ?? []),
          String(row["code"]),
        ]);
      }
    const classes = new Map<string, readonly LaboratoryAnswer[]>();
    const classOf = (code: string): readonly LaboratoryAnswer[] => {
      let of = classes.get(code);
      if (of === undefined)
        classes.set(
          code,
          (of = tables.flatMap((table) =>
            this.rows.objects(table, code, CODE_CLASS).map((said) => ({
              answer: said === LABORATORY_CLASS ? "by-table" : "no",
              table: long(table),
            })),
          )),
        );
      return of;
    };
    for (const row of asked)
      answered(
        row,
        answerOf(
          (codes.get(String(row["version"])) ?? []).flatMap(classOf),
        ) ?? {
          answer: "unknown",
        },
      );
    return found;
  }

  /**
   * Works the entries' answers out again when the pod's current code classes changed: every one when a version did, and
   * when a version only gained rows, those a new row can change.
   */
  refresh(): void {
    const { db } = this;
    const count = db.prepare(
      "SELECT count(*) AS rows FROM reference_row WHERE origin = ? AND predicate = ?",
    );
    const tables = this.#tables();
    const basis = tables
      .map(
        (table) => `${table} ${String(count.get(table, CODE_CLASS)?.["rows"])}`,
      )
      .join("\n");
    const held = String(
      db.prepare("SELECT basis FROM laboratory_basis").get()?.["basis"] ?? "",
    );
    if (basis === held) return;
    // Of several tables, a new row can also change which one a yes names.
    const gained =
      tables.length === 1 && held.split(" ")[0] === tables[0] && held !== "";
    db.transaction(() => {
      const rows = db
        .prepare(
          `SELECT iri, laboratory, laboratory_table FROM entry WHERE ${
            gained
              ? "laboratory IN ('no', 'unknown') AND (laboratory = 'unknown' OR laboratory_table IS NOT NULL)"
              : "laboratory IS NOT NULL"
          }`,
        )
        .all();
      const answers = this.of(rows.map((row) => String(row["iri"])));
      const put = db.prepare(
        "UPDATE entry SET laboratory = ?, laboratory_table = ? WHERE iri = ?",
      );
      for (const row of rows) {
        const now = answerOf([
          ...(answers.get(String(row["iri"]))?.values() ?? []),
        ]);
        if (now === undefined) continue;
        const table = now.table === undefined ? null : short(now.table);
        if (
          now.answer !== row["laboratory"] ||
          table !== row["laboratory_table"]
        )
          put.run(now.answer, table, String(row["iri"]));
      }
      db.exec("DELETE FROM laboratory_basis");
      db.prepare("INSERT INTO laboratory_basis (basis) VALUES (?)").run(basis);
    });
  }
}

/** The `laboratory` of an entry's row, or nothing for a kind that has none. */
export function laboratoryOf(
  row: Record<string, unknown>,
): LaboratoryAnswer | undefined {
  const answer = row["laboratory"];
  const table = row["laboratory_table"];
  return typeof answer !== "string"
    ? undefined
    : {
        answer: answer as LaboratoryWord,
        ...(typeof table === "string" ? { table: long(table) } : {}),
      };
}
