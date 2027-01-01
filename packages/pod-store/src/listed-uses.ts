import type { Database } from "@cascade-runtime/runtime";

// Who lists a medicine, and what a version of one states (the vocabulary's runtime/currency.feature, C6h), as
// queries/derivations/reports-by-who-lists-them.rq and medications-as-compared.rq say it. Which say the same again is
// src/repeated-uses.ts's.

const DOSAGE = "cascade:structuredDosage";

/** What says only when a version was said, or in which document. */
const SAYS_WHEN: ReadonlySet<string> = new Set([
  "prov:specializationOf",
  "dct:identifier",
  "cascade:assertedDate",
]);

/** The links to what a padded or an absent value states, which its node's name does not say. */
const HELD_BESIDE: ReadonlySet<string> = new Set([
  "cascade:paddedDateTime",
  "cascade:valueAbsentForReason",
]);

/** A text without how it was written: its letter case, runs of spaces and closing punctuation. */
const asRead = (text: string): string =>
  text
    .replace(/[ \t\r\n]+/g, " ")
    .replace(/^ |[ .,;:!]+$/g, "")
    .toLowerCase();

const isText = (predicate: string): boolean =>
  predicate === "cascade:drugName" || predicate.endsWith("Text");

interface Said {
  readonly predicate: string;
  readonly object: string;
  readonly datatype: unknown;
  readonly lang: unknown;
}

export class ListedUses {
  readonly #sources;
  readonly #said;

  constructor(db: Database) {
    // The custodian, else the server, else the document, the least of each; an entry for what no document gave.
    this.#sources = db.prepare(
      `SELECT wanted.value AS record, COALESCE(
         (SELECT min(association.agent) FROM revision_document given
          CROSS JOIN document_activity made ON made.document = given.document
          CROSS JOIN activity_association qualified ON qualified.activity = made.activity
          CROSS JOIN association ON association.iri = qualified.association AND association.agent IS NOT NULL
          CROSS JOIN association_role role ON role.association = association.iri AND role.role = 'cascade:CustodianRole'
          WHERE given.revision = current.revision),
         (SELECT min(url.base_url) FROM revision_document given
          CROSS JOIN document_base_url url ON url.document = given.document
          WHERE given.revision = current.revision),
         (SELECT min(given.document) FROM revision_document given WHERE given.revision = current.revision),
         member.entry) AS source
       FROM json_each(?) wanted
       CROSS JOIN current ON current.record = wanted.value
       CROSS JOIN entry_member member ON member.record = current.record`,
    );
    this.#said = db.prepare(
      `SELECT DISTINCT said.subject, said.predicate, said.object, said.datatype, said.lang FROM json_each(?) wanted
       CROSS JOIN other said INDEXED BY other_subject ON said.subject = wanted.value`,
    );
  }

  /** Whose list each of the records is on (`cascade:listedBy`). */
  sourcesOf(records: readonly string[]): ReadonlyMap<string, string> {
    return new Map(
      this.#sources
        .all(JSON.stringify(records))
        .map((row) => [String(row["record"]), String(row["source"])]),
    );
  }

  /**
   * The same text for two versions that state the same (`cascade:statesAsCompared`): everything but when it was said. A node
   * is told by its name after its version's or its dosage's, which says what it states.
   */
  contentsOf(versions: readonly string[]): ReadonlyMap<string, string> {
    const said = new Map<string, Said[]>();
    const read = (nodes: readonly string[]): readonly Said[] => {
      return this.#said.all(JSON.stringify(nodes)).map((row) => {
        const subject = String(row["subject"]);
        const each: Said = {
          predicate: String(row["predicate"]),
          object: String(row["object"]),
          datatype: row["datatype"],
          lang: row["lang"],
        };
        const of = said.get(subject) ?? [];
        said.set(subject, of);
        of.push(each);
        return each;
      });
    };
    const objectsOf = (all: readonly Said[], links: (by: string) => boolean) =>
      all.flatMap(({ predicate, object }) =>
        links(predicate) ? [object] : [],
      );
    const isHeldBeside = (by: string) => HELD_BESIDE.has(by);
    const ofVersions = read(versions);
    const ofDosages = read(objectsOf(ofVersions, (by) => by === DOSAGE));
    read(objectsOf([...ofVersions, ...ofDosages], isHeldBeside));
    const statements = (node: string): string[] => {
      const own = (said.get(node) ?? []).filter(
        ({ object }) => !object.endsWith("-assertedDate"),
      );
      const all = [
        ...own,
        ...objectsOf(own, isHeldBeside).flatMap((each) => said.get(each) ?? []),
      ];
      return all.flatMap(({ predicate, object, datatype, lang }) =>
        SAYS_WHEN.has(predicate)
          ? []
          : [
              JSON.stringify(
                predicate === DOSAGE
                  ? [predicate, inOrder(statements(object))]
                  : [
                      predicate,
                      object.startsWith(node)
                        ? object.slice(node.length)
                        : isText(predicate)
                          ? asRead(object)
                          : object,
                      datatype,
                      lang,
                    ],
              ),
            ],
      );
    };
    return new Map(
      versions.map((version) => [
        version,
        JSON.stringify(inOrder(statements(version))),
      ]),
    );
  }
}

const inOrder = (said: readonly string[]): string[] =>
  [...new Set(said)].sort();
