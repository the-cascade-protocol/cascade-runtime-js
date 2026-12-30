import type { Database } from "@cascade-runtime/runtime";
import type { CodeInOtherSystem } from "./includes.js";
import {
  DOCUMENT_LISTS,
  DOCUMENT_ONES,
  type ParticipantShown,
  participantsShown,
  partsOf,
} from "./participants.js";
import {
  bySystem,
  held,
  type IdentifierShown,
  type PooledShown,
  pooledOf,
  saidAs,
  typed,
  words,
} from "./record-details.js";
import {
  codedOf,
  type CodedShown,
  firsts,
  nodesOf,
  type Row,
  type StatementsOf,
} from "./result-details.js";
import type { ShortReferences } from "./short-references.js";
import { long } from "./terms.js";

// What a note or a document says of itself (the vocabulary's api/entry.schema.json and reads.schema.json): on a note's
// version, and on the kept source document it was read from. What it replaces and adds to is its source's statement,
// never a judgment.

/** A document a document names: by its record, or by the identifier its source gave, where that is all it gave. */
export type LinkedDocumentShown =
  | { readonly record: string; readonly ref?: string }
  | { readonly identifier: IdentifierShown; readonly ref?: string };

/** What a member's version says of a note or document. */
export interface DocumentDetailsShown {
  readonly noteCategories?: readonly CodeInOtherSystem[];
  readonly documentedActs?: PooledShown;
  readonly facilityType?: CodedShown;
  readonly practiceSetting?: CodedShown;
  readonly replaces?: readonly LinkedDocumentShown[];
  readonly appends?: readonly LinkedDocumentShown[];
}

/** What a kept source document's own header says of it. */
export interface DocumentHeaderShown {
  readonly title?: string;
  readonly language?: string;
  readonly identifiers?: readonly IdentifierShown[];
  readonly setIdentifier?: IdentifierShown;
  readonly version?: string;
  readonly type?: CodedShown;
  readonly documentedActs?: PooledShown;
  readonly replaces?: readonly LinkedDocumentShown[];
  readonly appends?: readonly LinkedDocumentShown[];
  /** Who the header names, each in the part it names them in. */
  readonly authors?: readonly ParticipantShown[];
  readonly legalAuthenticator?: ParticipantShown;
  readonly authenticators?: readonly ParticipantShown[];
  readonly custodian?: ParticipantShown;
  readonly dataEnterer?: ParticipantShown;
  readonly informationSources?: readonly ParticipantShown[];
  readonly intendedRecipients?: readonly ParticipantShown[];
  readonly documentedServicePerformers?: readonly ParticipantShown[];
}

const NOTE = "cascade:ClinicalNoteOrDocument";

const CATEGORY = "cascade:noteOrDocumentCategory";
const ACTS = saidAs("documentedAct");
const FACILITY = saidAs("facilityType");
const SETTING = saidAs("practiceSetting");

/** The two properties each link to a document is stated by: its record, or its identifier. */
const LINKS = {
  replaces: ["dct:replaces", "cascade:replacesDocumentIdentifier"],
  appends: ["cascade:appends", "cascade:appendsToDocumentIdentifier"],
} as const;

const IDENTIFIER = "dct:identifier";
const SET = "cascade:documentSetIdentifier";
const TYPE = [
  "cascade:noteOrDocumentTypeName",
  "cascade:noteOrDocumentTypeCode",
  "cascade:noteOrDocumentTypeCodeInOtherSystem",
] as const;
const HEADER = [
  "dct:title",
  "dct:language",
  "pav:version",
  IDENTIFIER,
  SET,
  ...TYPE,
  ...ACTS,
  ...LINKS.replaces,
  ...LINKS.appends,
  ...Object.values(DOCUMENT_LISTS),
  ...Object.values(DOCUMENT_ONES),
];

const XSD_STRING = "http://www.w3.org/2001/XMLSchema#string";

/** An identifier a literal typed by its system states; one written as a plain string, or as an IRI, names no system. */
function identifierOf({ system, code }: CodeInOtherSystem): IdentifierShown {
  return system === XSD_STRING || system === ""
    ? { value: code }
    : { system, value: code };
}

const keyOf = ({ system, value }: IdentifierShown): string =>
  JSON.stringify([system ?? "", value]);

/**
 * The documents that documents name, read for all the statements `rows` at once: one query for the documents and note
 * versions that hold one of the identifiers named, and one for the references. An identifier's `ref` is that of the one
 * other document or note record that holds an equal one, system and value, and none when more than one does.
 */
class Linked {
  readonly #holders = new Map<string, Set<string>>();
  readonly #refs: ReadonlyMap<string, string>;

  constructor(
    db: Database,
    references: ShortReferences,
    rows: readonly (readonly Row[])[],
  ) {
    const records = new Set<string>();
    const values = new Set<string>();
    for (const each of rows)
      for (const [record, identifier] of Object.values(LINKS)) {
        for (const named of nodesOf(each, record)) records.add(named);
        for (const { code } of typed(each, identifier)) values.add(code);
      }
    if (values.size > 0)
      for (const row of db
        .prepare(
          `SELECT said.object AS value, said.datatype, said.subject, record.iri AS record
           FROM json_each(?) wanted
           CROSS JOIN other said INDEXED BY other_value ON said.predicate = '${IDENTIFIER}' AND said.object = wanted.value
           LEFT JOIN version ON version.iri = said.subject
           LEFT JOIN record ON record.iri = version.record AND record.kind = '${NOTE}'
           WHERE record.iri IS NOT NULL OR EXISTS (SELECT 1 FROM document WHERE document.iri = said.subject)`,
        )
        .all(JSON.stringify([...values]))) {
        const key = keyOf(
          identifierOf({
            system: long(String(row["datatype"])),
            code: String(row["value"]),
          }),
        );
        let holders = this.#holders.get(key);
        if (holders === undefined)
          this.#holders.set(key, (holders = new Set()));
        holders.add(String(row["record"] ?? row["subject"]));
      }
    const named = [
      ...records,
      ...[...this.#holders.values()].flatMap((each) => [...each]),
    ];
    this.#refs = named.length === 0 ? new Map() : references.ofMany(named);
  }

  /** What `rows` say their document `replaces` or `appends`; `self` is the record or document that says it. */
  of(
    rows: readonly Row[],
    link: keyof typeof LINKS,
    self: string,
  ): LinkedDocumentShown[] {
    const [byRecord, byIdentifier] = LINKS[link];
    const refd = (name: string | undefined) => {
      const ref = name === undefined ? undefined : this.#refs.get(name);
      return ref === undefined ? {} : { ref };
    };
    return [
      ...nodesOf(rows, byRecord).map((record) => ({
        record: long(record),
        ...refd(record === self ? undefined : record),
      })),
      ...typed(rows, byIdentifier)
        .sort(bySystem)
        .map((said) => {
          const identifier = identifierOf(said);
          const [one, ...more] = [
            ...(this.#holders.get(keyOf(identifier)) ?? []),
          ].filter((holder) => holder !== self);
          return { identifier, ...refd(more.length === 0 ? one : undefined) };
        }),
    ];
  }
}

/** The properties of a version each key is read from. */
const TERMS: Readonly<Record<keyof DocumentDetailsShown, readonly string[]>> = {
  noteCategories: [CATEGORY],
  documentedActs: ACTS,
  facilityType: FACILITY,
  practiceSetting: SETTING,
  replaces: LINKS.replaces,
  appends: LINKS.appends,
};

/** Those of each of `members` that is a note or a document, by version, of the keys `asked`. */
export function documentDetails(
  db: Database,
  members: readonly {
    readonly version: string;
    readonly kind: string;
    readonly record: string;
  }[],
  asked: (term: string) => boolean,
  statementsOf: StatementsOf,
  references: ShortReferences,
): Map<string, DocumentDetailsShown> {
  const found = new Map<string, DocumentDetailsShown>();
  const terms = Object.values(TERMS)
    .filter((each) => each.some(asked))
    .flat();
  const notes = members.filter(({ kind }) => kind === NOTE);
  if (terms.length === 0 || notes.length === 0) return found;
  const said = statementsOf(
    notes.map(({ version }) => version),
    terms,
  );
  const linked = new Linked(db, references, [...said.values()]);
  for (const { version, record } of notes) {
    const rows = said.get(version);
    if (rows === undefined) continue;
    const shown: DocumentDetailsShown = {
      ...held("noteCategories", typed(rows, CATEGORY)),
      ...held("documentedActs", pooledOf(rows, ACTS)),
      ...held("facilityType", codedOf(rows, FACILITY)),
      ...held("practiceSetting", codedOf(rows, SETTING)),
      ...held("replaces", linked.of(rows, "replaces", record)),
      ...held("appends", linked.of(rows, "appends", record)),
    };
    if (Object.keys(shown).length > 0) found.set(version, shown);
  }
  return found;
}

/** The statements `other` keeps of each of the subjects, those of the properties `only` when given, by subject. */
const statements =
  (db: Database): StatementsOf =>
  (subjects, only) => {
    const found = new Map<string, Row[]>();
    if (subjects.length === 0) return found;
    const narrowed =
      only === undefined
        ? ""
        : "AND said.predicate IN (SELECT value FROM json_each(?))";
    for (const row of db
      .prepare(
        `SELECT said.subject, said.predicate, said.object, said.datatype, said.lang
         FROM json_each(?) wanted
         CROSS JOIN other said INDEXED BY other_subject ON said.subject = wanted.value ${narrowed}
         ORDER BY said.subject, said.predicate, said.object, said.datatype`,
      )
      .all(
        JSON.stringify(subjects),
        ...(only === undefined ? [] : [JSON.stringify(only)]),
      )) {
      const subject = String(row["subject"]);
      let rows = found.get(subject);
      if (rows === undefined) found.set(subject, (rows = []));
      rows.push(row);
    }
    return found;
  };

/** What each of the kept source documents `documents` says of itself, by document: one query for all of them. */
export function documentHeaders(
  db: Database,
  documents: readonly string[],
  references: () => ShortReferences,
): Map<string, DocumentHeaderShown> {
  const found = new Map<string, DocumentHeaderShown>();
  if (documents.length === 0) return found;
  const statementsOf = statements(db);
  const said = statementsOf(documents, HEADER);
  if (said.size === 0) return found;
  const linked = new Linked(db, references(), [...said.values()]);
  const terms = [
    ...Object.values(DOCUMENT_LISTS),
    ...Object.values(DOCUMENT_ONES),
  ];
  const shownParts = participantsShown(
    [...said.values()].flatMap((rows) =>
      terms.flatMap((term) => nodesOf(rows, term)),
    ),
    statementsOf,
    references(),
  );
  for (const [document, rows] of said) {
    const identifiers = typed(rows, IDENTIFIER).map(identifierOf);
    const [set] = typed(rows, SET);
    const titles = words(rows, "dct:title");
    const shown: DocumentHeaderShown = {
      ...held("title", titles[0]),
      ...firsts(rows, {
        language: "dct:language",
        version: "pav:version",
      }),
      ...held("identifiers", identifiers),
      ...held(
        "setIdentifier",
        set === undefined ? undefined : identifierOf(set),
      ),
      ...held("type", codedOf(rows, TYPE)),
      ...held("documentedActs", pooledOf(rows, ACTS)),
      ...held("replaces", linked.of(rows, "replaces", document)),
      ...held("appends", linked.of(rows, "appends", document)),
      ...partsOf(rows, DOCUMENT_LISTS, DOCUMENT_ONES, shownParts),
    };
    if (Object.keys(shown).length > 0) found.set(document, shown);
  }
  return found;
}
