import type { Database } from "@cascade-runtime/runtime";
import { QUANTITIES } from "./directions.js";
import type { Question } from "./taking-answers.js";

// Who lists the reports that give a start and no stop, and which of them say the same of a use under two names (the
// vocabulary's runtime/currency.feature, C6h), as queries/derivations/reports-by-who-lists-them.rq and
// reports-that-say-the-same.rq say it; and the same of the records of an allergy that disagree on whether it is over, as
// allergies-that-say-the-same.rq says it. Read when a review or an answer asks: of it only what an
// answer comes to is kept, in `listed_as_taken`.

const DOSAGE = "cascade:structuredDosage";

/** What a version says of the use, beside its dosages. */
const OF_THE_USE = ["cascade:medicationUseStartDate", "cascade:workflowStatus"];

const REACTION = "cascade:reaction";

/** What a version says of an allergy, beside its reactions. */
const OF_THE_ALLERGY = [
  "cascade:clinicalStatus",
  "cascade:verificationStatus",
  "cascade:allergyCriticality",
  "cascade:severityStatedForAllergy",
  "cascade:severityCodeStatedForAllergy",
  "cascade:onsetDate",
  "cascade:abatementDate",
  "cascade:statedAbsent",
  "cascade:noneKnownCode",
];

/** Of each question, what a version says that bears on it, and the link to the nodes that say the rest. */
const BEARING: Readonly<
  Record<Question, { readonly says: readonly string[]; readonly node: string }>
> = {
  use: { says: OF_THE_USE, node: DOSAGE },
  presence: { says: OF_THE_ALLERGY, node: REACTION },
};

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

  /**
   * The same text for two reports that say the same of the use and that one source lists (`cascade:saysSameUseAs`), or two
   * records that do of an allergy (`cascade:saysSameOfAllergyAs`).
   */
  #sayingsOf(
    question: Question,
    records: readonly string[],
  ): ReadonlyMap<string, string> {
    const { says, node: link } = BEARING[question];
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
    const ofNode = read(objectsOf(ofVersion, (each) => each === link));
    const ofQuantity = read(objectsOf(ofNode, (each) => LINKS.has(each)));
    const sources = this.sourcesOf(records);
    const all = (said: readonly string[]) => [...new Set(said)].sort();
    const quantity = (node: string) =>
      all((ofQuantity.get(node) ?? []).map(({ written }) => written));
    const stated = (node: string) =>
      JSON.stringify(
        all(
          (ofNode.get(node) ?? []).map(({ predicate, object, written }) =>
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
            all(
              said.flatMap(({ predicate, written }) =>
                says.includes(predicate) ? [written] : [],
              ),
            ),
            all(
              said.flatMap(({ predicate, object }) =>
                predicate === link ? [stated(object)] : [],
              ),
            ),
          ]),
        ];
      }),
    );
  }

  /**
   * Of each of the groups, the reports with no stop of one entry or all the records of an allergy's, and those of them an answer
   * was shown: with those, each other that says the same as one of them.
   */
  withTheSame(
    question: Question,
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
    const sayings = this.#sayingsOf(question, [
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
