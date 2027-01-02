import type { Database } from "@cascade-runtime/runtime";
import { group } from "./current.js";

// Who lists a medicine, and what a version of one states (the vocabulary's runtime/currency.feature, C6h), as
// queries/derivations/reports-by-who-lists-them.rq and medications-as-compared.rq say it. Which say the same again is
// src/repeated-uses.ts's. And which records of an allergy say the same under two names, as allergies-that-say-the-same.rq says it.

const DOSAGE = "cascade:structuredDosage";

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
  readonly subject: string;
  readonly predicate: string;
  readonly object: string;
  readonly datatype: unknown;
  readonly lang: unknown;
}

export class ListedUses {
  readonly #sources;
  readonly #said;
  readonly #versions;
  readonly #organizations;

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
    this.#versions = db.prepare(
      `SELECT current.record, current.version FROM json_each(?) wanted
       CROSS JOIN current ON current.record = wanted.value`,
    );
    const isOrganization = (name: string) =>
      `(EXISTS (SELECT 1 FROM record WHERE iri = ${name} AND kind = 'cascade:Organization')
        OR EXISTS (SELECT 1 FROM is_a WHERE subject = ${name} AND class = 'cascade:Organization'))`;
    // An organization is one with each that is judged the same, directly or through another (M22), as the matcher reads it.
    this.#organizations = db.prepare(
      `WITH RECURSIVE one (source, organization) AS (
         SELECT value, value FROM json_each(?) WHERE ${isOrganization("value")}
         UNION
         SELECT one.source, other.member FROM one
         CROSS JOIN judgment_member member ON member.member = one.organization
         CROSS JOIN counting_judgment judgment ON judgment.iri = member.judgment AND judgment.verdict = 'cascade:Same'
         CROSS JOIN judgment_member other ON other.judgment = judgment.iri
         WHERE ${isOrganization("other.member")})
       SELECT source, min(organization) AS organization FROM one GROUP BY source`,
    );
  }

  /** What each of the nodes says. */
  #read(nodes: readonly string[]): ReadonlyMap<string, readonly Said[]> {
    return group(
      this.#said.all(JSON.stringify(nodes)).map((row): Said => ({
        subject: String(row["subject"]),
        predicate: String(row["predicate"]),
        object: String(row["object"]),
        datatype: row["datatype"],
        lang: row["lang"],
      })),
      ({ subject }) => subject,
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

  /** Whose list each record is on, two organizations judged the same being one. */
  whoseLists(records: readonly string[]): ReadonlyMap<string, string> {
    const sources = this.sourcesOf(records);
    const one = new Map(
      this.#organizations
        .all(JSON.stringify([...new Set(sources.values())]))
        .map((row) => [String(row["source"]), String(row["organization"])]),
    );
    return new Map(
      [...sources].map(([record, source]) => [
        record,
        one.get(source) ?? source,
      ]),
    );
  }

  /**
   * The same text for two versions that state the same (`cascade:statesAsCompared`): everything but when it was said. A node
   * is told by its name after its version's or its dosage's, which says what it states.
   */
  contentsOf(versions: readonly string[]): ReadonlyMap<string, string> {
    const said = new Map<string, readonly Said[]>();
    const read = (nodes: readonly string[]): readonly Said[] => {
      const found = this.#read(nodes);
      for (const [node, its] of found) said.set(node, its);
      return [...found.values()].flat();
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

  /**
   * Of each of the groups, all the records of an allergy's entry and those of them an answer was shown: with those, each other
   * that the same source lists and that says the same of the allergy as one of them (`cascade:saysSameOfAllergyAs`).
   */
  withTheSameAllergies(
    groups: readonly {
      readonly records: readonly string[];
      readonly shown: Set<string>;
    }[],
  ): void {
    const open = groups.filter(
      ({ records, shown }) =>
        records.some((record) => shown.has(record)) &&
        !records.every((record) => shown.has(record)),
    );
    if (open.length === 0) return;
    const sayings = this.#sayingsOf([
      ...new Set(open.flatMap(({ records }) => records)),
    ]);
    for (const { records, shown } of open) {
      const answered = new Set(
        records.flatMap((record) =>
          shown.has(record) ? [sayings.get(record)] : [],
        ),
      );
      for (const record of records)
        if (answered.has(sayings.get(record))) shown.add(record);
    }
  }

  /** The same text for two records that one source lists and that say the same of an allergy. */
  #sayingsOf(records: readonly string[]): ReadonlyMap<string, string> {
    const versions = this.#versions
      .all(JSON.stringify(records))
      .map((row) => [String(row["record"]), String(row["version"])] as const);
    const said = this.#read(versions.map(([, version]) => version));
    const reactions = this.#read(
      [...said.values()].flatMap((all) =>
        all.flatMap(({ predicate, object }) =>
          predicate === REACTION ? [object] : [],
        ),
      ),
    );
    const sources = this.sourcesOf(records);
    const asWritten = ({ predicate, object, datatype, lang }: Said) =>
      JSON.stringify([predicate, object, datatype, lang]);
    return new Map(
      versions.map(([record, version]) => {
        const all = said.get(version) ?? [];
        return [
          record,
          JSON.stringify([
            sources.get(record),
            inOrder(
              all.flatMap((each) =>
                OF_THE_ALLERGY.includes(each.predicate)
                  ? [asWritten(each)]
                  : [],
              ),
            ),
            inOrder(
              all.flatMap(({ predicate, object }) =>
                predicate === REACTION
                  ? [
                      JSON.stringify(
                        inOrder((reactions.get(object) ?? []).map(asWritten)),
                      ),
                    ]
                  : [],
              ),
            ),
          ]),
        ];
      }),
    );
  }
}

const inOrder = (said: readonly string[]): string[] =>
  [...new Set(said)].sort();
