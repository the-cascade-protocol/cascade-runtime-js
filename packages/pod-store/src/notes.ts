// The notes of a pod: what `include: notes` shows of the notes about an entry's records, and `notes`, the list of every
// note that stands. A note is a Web Annotation, so no table holds it: `other` does, by the index on what a note targets.
import type { Database } from "@cascade-runtime/runtime";
import { Refusal } from "@cascade-runtime/runtime/refusal";
import { dateKey } from "./instant.js";
import { fromCursor, type Page, pageLimit, toCursor } from "./paging.js";
import type { Proposer } from "./reads.js";
import type { ShortReferences } from "./short-references.js";
import { long } from "./terms.js";

type Row = Record<string, unknown>;

/** `include: notes`: a note that stands about one of an entry's records. */
export interface NoteShown {
  readonly ref?: string;
  /** The note's full name. */
  readonly id?: string;
  readonly text?: string;
  readonly purpose?: "comment" | "question";
  /** Who said it: the person's reference, or their full name when the pod's name for them has no reference. */
  readonly saidBy?: string;
  /** When it was generated, as the note states it; left out when it states none. */
  readonly at?: string;
  /** The model that drafted it, as an act's proposer is given; left out when none did. */
  readonly draftedByModel?: Proposer;
}

/** What `notes` may give of a note, beside its reference. */
export const NOTE_WORDS = [
  "id",
  "text",
  "purpose",
  "saidBy",
  "at",
  "draftedByModel",
] as const;

/** A record a note is about, and the entry that record is in. */
export interface NoteAbout {
  /** The record's full name. */
  readonly record: string;
  readonly recordRef?: string;
  /** The entry's full name. */
  readonly entry: string;
  readonly entryRef?: string;
}

/** One note as `notes` lists it: everything `include: notes` gives, and the records and entries it is about. */
export interface NoteListed extends NoteShown {
  readonly id: string;
  readonly purpose: "comment" | "question";
  /** Each record of an entry the note targets, by name; a note about two entries is about both. */
  readonly about: readonly NoteAbout[];
}

const text = (value: unknown): string | undefined =>
  value === null || value === undefined ? undefined : String(value);

/** Text order, as SQLite's own for what is written in ASCII: below zero, zero or above it as `a` comes before, is or follows `b`. */
const compared = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const said = (predicate: string, value = "MIN(said.object)") =>
  `(SELECT ${value} FROM other said INDEXED BY other_subject WHERE said.subject = found.note AND said.predicate = '${predicate}')`;

/**
 * What each note in a table `found (note)` says: its `text`, whether it is a `questioning`, who said it (`said_by`), when
 * (`at`, the least when it states more than one) and the model that drafted it (`model`).
 */
export const NOTE_COLUMNS = `(SELECT MIN(text.object) FROM other body INDEXED BY other_subject
               CROSS JOIN other text INDEXED BY other_subject ON text.subject = body.object AND text.predicate = 'rdf:value'
               WHERE body.subject = found.note AND body.predicate = 'oa:hasBody') AS text,
              ${said("oa:motivatedBy", "MAX(said.object = 'oa:questioning')")} AS questioning,
              ${said("prov:wasAttributedTo")} AS said_by,
              ${said("prov:generatedAtTime")} AS at,
              (SELECT MIN(drafter.agent) FROM other made INDEXED BY other_subject
               CROSS JOIN activity_association act ON act.activity = made.object
               CROSS JOIN association_role role ON role.association = act.association AND role.role = 'cascade:ModelProposerRole'
               CROSS JOIN association drafter ON drafter.iri = act.association
               WHERE made.subject = found.note AND made.predicate = 'prov:wasGeneratedBy' AND drafter.agent IS NOT NULL) AS model`;

/** The instant a note's `at` states, in UTC as the store orders every date (`dateKey`); none when it states none. */
export const keyOf = (at: unknown): string => dateKey(text(at) ?? "") ?? "";

/** The notes `rows` hold, as `include: notes` and `notes` show them: one query for their drafters and one for the references. */
export class NoteReader {
  readonly #models;

  constructor(
    db: Database,
    private readonly references: ShortReferences,
  ) {
    // A model that states more than one label or version is named by the one whose text sorts first, as `activity` names it.
    this.#models = db.prepare(
      `SELECT wanted.value AS model,
              (SELECT MIN(v) FROM (SELECT label AS v FROM agent WHERE iri = wanted.value
                 UNION ALL SELECT object FROM other WHERE subject = wanted.value AND predicate = 'rdfs:label')) AS label,
              (SELECT MIN(v) FROM (SELECT version AS v FROM agent WHERE iri = wanted.value
                 UNION ALL SELECT object FROM other WHERE subject = wanted.value AND predicate = 'pav:version')) AS version
       FROM json_each(?) wanted`,
    );
  }

  /** Each of `rows` (`note` and `NOTE_COLUMNS`) as a note shown with `words`, in the order of the rows. */
  shown(
    rows: readonly Row[],
    words: readonly string[],
    extra: readonly string[] = [],
  ): { shown: NoteShown; references: ReadonlyMap<string, string> }[] {
    if (rows.length === 0) return [];
    const references = this.references.ofMany([
      ...rows.map((row) => String(row["note"])),
      ...(words.includes("saidBy")
        ? rows.flatMap((row) =>
            row["said_by"] === null ? [] : [String(row["said_by"])],
          )
        : []),
      ...extra,
    ]);
    const drafters = new Map<string, Proposer>();
    const models = [
      ...new Set(
        rows.flatMap((row) =>
          row["model"] === null || !words.includes("draftedByModel")
            ? []
            : [String(row["model"])],
        ),
      ),
    ];
    if (models.length > 0)
      for (const row of this.#models.all(JSON.stringify(models)))
        drafters.set(String(row["model"]), {
          id: long(String(row["model"])),
          label: text(row["label"]) ?? null,
          version: text(row["version"]) ?? null,
        });
    return rows.map((row) => {
      const iri = String(row["note"]);
      const says = text(row["said_by"]);
      const own = new Map<string, NoteShown[keyof NoteShown] | undefined>([
        ["id", long(iri)],
        ["text", text(row["text"])],
        ["purpose", Number(row["questioning"]) === 1 ? "question" : "comment"],
        [
          "saidBy",
          says === undefined ? undefined : (references.get(says) ?? long(says)),
        ],
        ["at", text(row["at"])],
        [
          "draftedByModel",
          row["model"] === null
            ? undefined
            : drafters.get(String(row["model"])),
        ],
      ]);
      const shown: Record<string, unknown> = {};
      for (const word of words) {
        const value = own.get(word);
        if (value !== undefined) shown[word] = value;
      }
      const ref = references.get(iri);
      return {
        shown: { ...(ref === undefined ? {} : { ref }), ...shown },
        references,
      };
    });
  }
}

/**
 * `notes`: the notes that stand, newest first, a page at a time. A note stands when nothing has taken it back (an edit is
 * a note taken back and another annotated, so only the new text is listed) and it is about a record some entry holds, as
 * `include: notes` counts them. The notes that stand are found by the index on what a note targets, whatever the kinds of
 * the records, so no kind is read; only a page's notes are read further.
 */
export class Notes {
  readonly #standing;
  readonly #details;
  readonly #about;
  readonly #reader;

  constructor(
    db: Database,
    private readonly references: ShortReferences,
  ) {
    this.#reader = new NoteReader(db, references);
    this.#standing = db.prepare(
      `SELECT found.note,
              ${said("prov:generatedAtTime")} AS at
       FROM (SELECT DISTINCT target.subject AS note FROM other target INDEXED BY other_value
             WHERE target.predicate = 'oa:hasTarget'
               AND EXISTS (SELECT 1 FROM entry_member WHERE record = target.object)) found
       WHERE EXISTS (SELECT 1 FROM is_a WHERE subject = found.note AND class = 'oa:Annotation')
         AND NOT EXISTS (SELECT 1 FROM activity_invalidated WHERE thing = found.note)`,
    );
    this.#details = db.prepare(
      `WITH found (note) AS (SELECT value FROM json_each(?))
       SELECT found.note, ${NOTE_COLUMNS} FROM found`,
    );
    this.#about = db.prepare(
      `SELECT DISTINCT target.subject AS note, target.object AS record, member.entry
       FROM json_each(?) wanted
       CROSS JOIN other target INDEXED BY other_subject ON target.subject = wanted.value AND target.predicate = 'oa:hasTarget'
       CROSS JOIN entry_member member ON member.record = target.object`,
    );
  }

  list(
    asked: { readonly limit?: number; readonly cursor?: string } = {},
  ): Page<NoteListed> {
    const limit = pageLimit(asked.limit);
    // Newest first is the order `include: notes` gives, reversed: by the instant each note states, a note that states none
    // last, equal instants by the note's name.
    const standing = this.#standing
      .all()
      .map((row) => ({ note: String(row["note"]), key: keyOf(row["at"]) }))
      .sort((a, b) => compared(b.key, a.key) || compared(b.note, a.note));
    let from = 0;
    if (asked.cursor !== undefined) {
      const at = fromCursor(asked.cursor, {});
      const [key, note] = at;
      if (
        at.length !== 2 ||
        typeof key !== "string" ||
        typeof note !== "string"
      )
        throw new Refusal(`not a cursor: ${asked.cursor}`);
      from = standing.findIndex(
        (each) =>
          compared(each.key, key) < 0 ||
          (each.key === key && compared(each.note, note) < 0),
      );
      if (from === -1) from = standing.length;
    }
    const page = standing.slice(from, from + limit);
    const last = page.at(-1);
    const next =
      from + limit < standing.length && last !== undefined
        ? { next: toCursor({}, [last.key, last.note]) }
        : {};
    if (page.length === 0) return { items: [], ...next };
    const wanted = JSON.stringify(page.map(({ note }) => note));
    const details = new Map(
      this.#details.all(wanted).map((row) => [String(row["note"]), row]),
    );
    const about = new Map<string, Row[]>();
    for (const row of this.#about.all(wanted)) {
      const note = String(row["note"]);
      let each = about.get(note);
      if (each === undefined) about.set(note, (each = []));
      each.push(row);
    }
    const rows = page.map(({ note }) => details.get(note) as Row);
    const targets = [...about.values()].flat();
    const shown = this.#reader.shown(rows, NOTE_WORDS, [
      ...targets.map((row) => long(String(row["record"]))),
      ...targets.map((row) => long(String(row["entry"]))),
    ]);
    return {
      items: page.map(({ note }, at): NoteListed => {
        const { shown: own, references } = shown[at] as (typeof shown)[number];
        const each = (about.get(note) ?? []).sort((a, b) =>
          compared(String(a["record"]), String(b["record"])),
        );
        return {
          ...own,
          id: long(note),
          purpose: own.purpose ?? "comment",
          about: each.map((row) => {
            const [record, entry] = [
              long(String(row["record"])),
              long(String(row["entry"])),
            ];
            const [recordRef, entryRef] = [
              references.get(record),
              references.get(entry),
            ];
            return {
              record,
              ...(recordRef === undefined ? {} : { recordRef }),
              entry,
              ...(entryRef === undefined ? {} : { entryRef }),
            };
          }),
        };
      }),
      ...next,
    };
  }
}
