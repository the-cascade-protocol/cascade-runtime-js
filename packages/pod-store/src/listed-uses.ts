import type { Database } from "@cascade-runtime/runtime";
import { QUANTITIES } from "./directions.js";

// Who lists the records that leave open whether a medicine is taken, and which of them say the same under two names (the
// vocabulary's runtime/currency.feature, C6h), as queries/derivations/reports-by-who-lists-them.rq and
// reports-that-say-the-same.rq say it. Read when a review or an answer asks: of it only what an
// answer comes to is kept, in `listed_as_taken`.

const DOSAGE = "cascade:structuredDosage";

const WRITTEN = "cascade:prescriptionWrittenDate";

/** What a version says of the use, beside its dosages. */
const OF_THE_USE = [
  "cascade:medicationUseStartDate",
  "cascade:medicationUseEndDate",
  "cascade:medicationUseTime",
  WRITTEN,
  "cascade:workflowStatus",
  "cascade:medicationRequestIntent",
  "cascade:prescribedOrReported",
];

/** Whether it is a prescription that states no day it was written: nothing tells one from a new one. */
const isUndatedRequest = (said: readonly Said[]): boolean =>
  !said.some(({ predicate }) => predicate === WRITTEN) &&
  said.some(
    ({ predicate, object }) =>
      predicate === "cascade:medicationRequestIntent" ||
      (predicate === "cascade:prescribedOrReported" && object === "prescribed"),
  );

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
  readonly #versions;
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
    this.#versions = db.prepare(
      `SELECT current.record, current.version FROM json_each(?) wanted
       CROSS JOIN current ON current.record = wanted.value`,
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

  /** The same text for two records that say the same of the use and that one source lists (`cascade:saysSameUseAs`). */
  #sayingsOf(records: readonly string[]): ReadonlyMap<string, string> {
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
    const versions = this.#versions.all(JSON.stringify(records));
    const ofVersion = read(versions.map((row) => String(row["version"])));
    const ofDosage = read(objectsOf(ofVersion, (each) => each === DOSAGE));
    const ofQuantity = read(objectsOf(ofDosage, (each) => LINKS.has(each)));
    const sources = this.sourcesOf(records);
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
      versions.map((row) => {
        const record = String(row["record"]);
        const said = ofVersion.get(String(row["version"])) ?? [];
        return [
          record,
          JSON.stringify([
            sources.get(record),
            isUndatedRequest(said) ? record : null,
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

  /**
   * Of each of the groups, the records that leave one entry open, and those an answer was shown of them: with those,
   * each other that says the same as one of them.
   */
  withTheSame(
    groups: readonly {
      readonly reports: readonly string[];
      readonly shown: Set<string>;
    }[],
  ): void {
    const open = groups.filter(
      ({ reports, shown }) =>
        reports.some((record) => shown.has(record)) &&
        !reports.every((record) => shown.has(record)),
    );
    if (open.length === 0) return;
    const sayings = this.#sayingsOf([
      ...new Set(open.flatMap(({ reports }) => reports)),
    ]);
    for (const { reports, shown } of open) {
      const answered = new Set(
        reports.flatMap((record) =>
          shown.has(record) ? [sayings.get(record)] : [],
        ),
      );
      for (const record of reports)
        if (answered.has(sayings.get(record))) shown.add(record);
    }
  }
}
