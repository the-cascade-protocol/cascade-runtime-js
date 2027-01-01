import type { Database } from "@cascade-runtime/runtime";
import { QUANTITIES } from "./directions.js";

// Who lists a medicine, and what a version of one says of its use (the vocabulary's runtime/currency.feature, C6h), as
// queries/derivations/reports-by-who-lists-them.rq and uses-given-again.rq say it. Which say the same again is
// src/repeated-uses.ts's.

const DOSAGE = "cascade:structuredDosage";

/** What a version says of the use, beside its dosages. */
const OF_THE_USE = [
  "cascade:medicationUseStartDate",
  "cascade:medicationUseEndDate",
  "cascade:medicationUseTime",
  "cascade:prescriptionWrittenDate",
  "cascade:workflowStatus",
  "cascade:medicationRequestIntent",
  "cascade:prescribedOrReported",
];

/** The links from a dosage to a quantity, whose statements are the dosage's. */
const LINKS: ReadonlySet<string> = new Set([
  ...QUANTITIES,
  "cascade:dosageBoundsDuration",
  "cascade:dosageBoundsRangeLow",
  "cascade:dosageBoundsRangeHigh",
]);

interface Said {
  readonly predicate: string;
  readonly object: string;
  readonly written: string;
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

  /** The same text for two versions that say the same of the use (`cascade:repeatsUseOf`). */
  contentsOf(versions: readonly string[]): ReadonlyMap<string, string> {
    const read = (nodes: readonly string[]) => {
      const found = new Map<string, Said[]>();
      for (const row of this.#said.all(JSON.stringify(nodes))) {
        const [predicate, object] = [
          String(row["predicate"]),
          String(row["object"]),
        ];
        const subject = String(row["subject"]);
        const of = found.get(subject) ?? [];
        found.set(subject, of);
        of.push({
          predicate,
          object,
          written: JSON.stringify([
            predicate,
            object,
            row["datatype"],
            row["lang"],
          ]),
        });
      }
      return found;
    };
    const objectsOf = (
      said: ReadonlyMap<string, readonly Said[]>,
      links: (predicate: string) => boolean,
    ) =>
      [...said.values()].flatMap((all) =>
        all.flatMap(({ predicate, object }) =>
          links(predicate) ? [object] : [],
        ),
      );
    const ofVersion = read(versions);
    const ofDosage = read(objectsOf(ofVersion, (each) => each === DOSAGE));
    const ofQuantity = read(objectsOf(ofDosage, (each) => LINKS.has(each)));
    const all = (said: readonly string[]) => [...new Set(said)].sort();
    const quantity = (node: string) =>
      all((ofQuantity.get(node) ?? []).map(({ written }) => written));
    const dosage = (node: string) =>
      JSON.stringify(
        all(
          (ofDosage.get(node) ?? []).map(({ predicate, object, written }) =>
            LINKS.has(predicate)
              ? JSON.stringify([predicate, quantity(object)])
              : written,
          ),
        ),
      );
    return new Map(
      versions.map((version) => {
        const said = ofVersion.get(version) ?? [];
        return [
          version,
          JSON.stringify([
            all(
              said.flatMap(({ predicate, written }) =>
                OF_THE_USE.includes(predicate) ? [written] : [],
              ),
            ),
            all(
              said.flatMap(({ predicate, object }) =>
                predicate === DOSAGE ? [dosage(object)] : [],
              ),
            ),
          ]),
        ];
      }),
    );
  }
}
