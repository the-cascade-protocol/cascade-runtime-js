import type { Database } from "@cascade-runtime/runtime";
import type { CurrentRevisions, Sighting } from "./current.js";
import { ASSERTED, type Medicine } from "./in-use.js";
import { type DatedAs, dayOf } from "./prescriptions.js";

// The day on which a report of use was said, and the last it can have been (the vocabulary's runtime/currency.feature, C6h),
// as the queries queries/derivations/reports-of-use-said-on.rq and reports-not-known-to-follow.rq say it. When a file was
// made, a server answered or a record was changed is not when a report in it was said.

/** When the author of a C-CDA entry wrote it. */
const RECORDED = "cascade:recordedDate";
/** When a document's author wrote it: a C-CDA header's author/time, a FHIR Composition's date. */
const AUTHORED = "pav:authoredOn";

/** The bases of a time that is no last day a report can have been said: when a file came, and when the record was changed. */
const NO_LAST_DAY: ReadonlySet<string | null> = new Set([
  "cascade:ObservedFromReceived",
  "cascade:ObservedFromImportStarted",
  "cascade:ObservedFromSourceChanged",
]);

type Given = Pick<Sighting, "documents" | "observed" | "basis">;
type Days = Pick<Medicine, "saidOn" | "heldBy">;

const greatest = (days: readonly string[]): string | undefined =>
  days.reduce<string | undefined>(
    (last, day) => (last === undefined || day > last ? day : last),
    undefined,
  );

export class ReportDays {
  readonly #stated;
  readonly #documents;

  constructor(db: Database) {
    this.#stated = db.prepare(
      `SELECT said.subject, said.predicate, said.object, said.datatype FROM json_each(?) wanted
       CROSS JOIN other said INDEXED BY other_subject
         ON said.subject = wanted.value AND said.predicate IN ('${ASSERTED}', '${RECORDED}', '${AUTHORED}')`,
    );
    this.#documents = db.prepare(
      `SELECT document.iri, document.answered_as_of, document.gathered_on,
              (SELECT json_group_array(each.retrieved_on) FROM document_retrieved_on each WHERE each.document = document.iri) AS retrieved
       FROM json_each(?) wanted CROSS JOIN document ON document.iri = wanted.value`,
    );
  }

  /** The days of each record's current state, of the records named with their current versions. */
  of(
    current: CurrentRevisions,
    versions: ReadonlyMap<string, string>,
  ): ReadonlyMap<string, Days> {
    if (versions.size === 0) return new Map();
    const given = new Map(
      [...current.arrivals(versions.keys())].map(
        ([record, all]) =>
          [
            record,
            all.filter(
              ({ revision }) => revision.version === versions.get(record),
            ),
          ] as const,
      ),
    );
    const read = this.read([...versions.values()], [...given.values()].flat());
    return new Map(
      [...given].map(([record, all]) => [
        record,
        read(versions.get(record)!, all),
      ]),
    );
  }

  /** What says the days of states, by version, as documents gave them. */
  read(
    versions: readonly string[],
    all: readonly Given[],
  ): (version: string, given: readonly Given[]) => Days {
    const documents = JSON.stringify([
      ...new Set(all.flatMap((each) => each.documents)),
    ]);
    const stated = new Map<string, DatedAs>();
    for (const subjects of [JSON.stringify([...new Set(versions)]), documents])
      for (const row of this.#stated.all(subjects))
        stated.set(`${String(row["predicate"])} ${String(row["subject"])}`, {
          date: String(row["object"]),
          datatype: String(row["datatype"]),
        });
    const days = new Map(
      this.#documents
        .all(documents)
        .map((row) => [
          String(row["iri"]),
          [
            row["answered_as_of"],
            row["gathered_on"],
            ...(JSON.parse(String(row["retrieved"])) as unknown[]),
          ].flatMap((day) => (day == null ? [] : [String(day).slice(0, 10)])),
        ]),
    );
    return (version, given) => {
      const asserted = stated.get(`${ASSERTED} ${version}`);
      const own = asserted ?? stated.get(`${RECORDED} ${version}`);
      const said = own
        ? [own]
        : given.flatMap((each): DatedAs[] =>
            each.basis === "cascade:ObservedFromEntrySessionStarted"
              ? [{ date: String(each.observed), datatype: "xsd:dateTime" }]
              : each.documents.flatMap(
                  (document) => stated.get(`${AUTHORED} ${document}`) ?? [],
                ),
          );
      const saidOn = greatest(said.flatMap((day) => dayOf(day)?.first ?? []));
      const heldBy = asserted
        ? dayOf(asserted)?.last
        : greatest(
            given.flatMap((each) => [
              ...(each.observed === null || NO_LAST_DAY.has(each.basis)
                ? []
                : [each.observed.slice(0, 10)]),
              ...each.documents.flatMap((document) => days.get(document) ?? []),
            ]),
          );
      return {
        ...(saidOn === undefined
          ? {}
          : { saidOn: { date: saidOn, datatype: "xsd:date" } }),
        ...(heldBy === undefined ? {} : { heldBy }),
      };
    };
  }
}
