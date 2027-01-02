import { readText } from "@cascade-runtime/runtime";
import { derived, type Pick, seeded } from "./befores.js";
import { reads } from "./derived.js";
import { vocabulary } from "./fixtures.js";
import { type File, Joining } from "./joining.js";
import { file } from "./joins-made-up.js";

// Pods in which a person says that records are the same or different, or that they have seen a warning: in this pod, or in
// another before, put into this one with the day it was said.

export type State = File["states"][string];
export const medicine = (more = "", code = "00093-7146-56"): State => [
  "PrescribedOrReportedMedication",
  `; cascade:drugName "Aspirin" ; cascade:prescribedOrReported "prescribed" ; cascade:medicationRequestIntent "order"
   ; cascade:workflowStatus "active" ; cascade:ndcCode <http://hl7.org/fhir/sid/ndc/${code}> ${more}`,
];
export const noMedicine = (more = ""): State =>
  medicine(`; cascade:doNotPerform true ${more}`);
export const condition = (more = ""): State => [
  "ProblemOrDiagnosis",
  `; cascade:conditionName "x" ; cascade:clinicalStatus "active"
   ; cascade:conditionCode <http://snomed.info/id/38341003> ${more}`,
];
/** What changes a medicine and nothing of what it is matched by. */
export const CHANGED = `; cascade:medicationInstructions "with food"`;

export type Verdict = "Same" | "Different" | "Acknowledged";
/** When it was said: in this pod, or before, put into this one as of a day or of a day no one knows. */
export type When = "here" | "unknown" | { readonly day: string };

/** A pod in which a person says things of records, each from the documents the pod shows them from as it is said (N16). */
export class Answering extends Joining {
  #said = 0;

  async says(
    verdict: Verdict,
    records: readonly string[],
    when: When = "here",
  ): Promise<void> {
    const name = `said${String(100 + this.#said++)}`;
    const shown = this.index.store.db
      .prepare(
        `SELECT DISTINCT given.document FROM json_each(?) named
         CROSS JOIN current ON current.record = named.value
         CROSS JOIN revision_document given ON given.revision = current.revision`,
      )
      .all(JSON.stringify(records.map((each) => `urn:x:${each}`)))
      .map((row) => `<${String(row["document"])}>`);
    const now = `"2026-08-01T00:${String(this.#said).padStart(2, "0")}:00Z"^^xsd:dateTime`;
    await this.write(
      `${name}.ttl`,
      `:person a prov:Person . :${name} a cascade:Judgment ; cascade:verdict cascade:${verdict}
         ; prov:hadMember ${records.map((each) => `:${each}`).join(" , ")} ; prov:wasAttributedTo :person
         ${shown.length === 0 ? "" : `; prov:wasDerivedFrom ${shown.join(" , ")}`}
         ${verdict === "Acknowledged" ? "; cascade:answersWarningOfKind cascade:DoNotTakeDisagreement" : ""}
         ${
           when === "here"
             ? `; prov:generatedAtTime ${now}`
             : when === "unknown"
               ? `; cascade:valueAbsentForReason <urn:x:${name}#absent-generatedAtTime>`
               : `; prov:generatedAtTime "${when.day}T09:00:00Z"^^xsd:dateTime ; pav:createdOn ${now}`
         } .
       ${
         when === "unknown"
           ? `<urn:x:${name}#absent-generatedAtTime> cascade:absentValueProperty prov:generatedAtTime ;
                cascade:absentReasonCode <https://ns.cascadeprotocol.org/codes/data-absent-reason/unknown> .`
           : ""
       }`,
    );
  }

  /** Every item of the review, as the store lists them and as the vocabulary's query does. */
  async both(): Promise<{ store: string[]; query: string[] }> {
    const { store } = this.index;
    const line = (kind: string, about: string, names: readonly string[]) =>
      `${kind} ${about}: ${[...names].sort().join(" ")}`;
    const union = await derived(store);
    const items = new Map<string, string[]>();
    for (const row of (
      await union.select(
        await readText(vocabulary.files, "queries/reads/review.rq"),
      )
    ).rows) {
      const kind = row.get("kind")?.value ?? "";
      const about = row.get("about")?.value ?? "";
      // Each pair of medicines about one record is an item of its own, which the rows do not tell apart.
      const key = `${kind} ${about}`;
      items.set(key, [
        ...(items.get(key) ?? []),
        row.get("named")?.value ?? "",
      ]);
    }
    const listed = new Map<string, string[]>();
    for (const { kind, about, names } of reads(store).review()) {
      const key = `${kind} ${about}`;
      listed.set(key, [
        ...(listed.get(key) ?? []),
        ...names.map(({ iri }) => iri),
      ]);
    }
    const lines = (of: ReadonlyMap<string, string[]>) =>
      [...of]
        .map(([key, names]) => {
          const [kind = "", about = ""] = key.split(" ");
          return line(kind, about, names);
        })
        .sort();
    return { store: lines(listed), query: lines(items) };
  }
}

/** A pod made up at random: three to five records of two medicines and a condition, over four files, and what a person says between. */
export async function madeUp(seed: number): Promise<Answering> {
  const next = seeded(seed);
  const pick: Pick = (...of) => of[Math.floor(next() * of.length)] as never;
  const pod = new Answering();
  const held = new Set<string>();
  const records = ["a", "b", "c", "d"] as const;
  const state = (record: string): State => {
    const more = pick(
      "",
      "",
      CHANGED,
      `; cascade:refillCount ${pick("1", "2")}`,
    );
    return record === "d"
      ? condition(
          more === ""
            ? ""
            : `; cascade:narrativeText "${pick("better", "worse")}"`,
        )
      : pick(medicine, medicine, medicine, noMedicine)(more);
  };
  for (let at = 0; at < 4; at++) {
    const named = records.filter(() => next() < 0.5);
    for (const each of named) held.add(each);
    await pod.bring(
      file(
        pick("north", "south"),
        `2026-0${String(pick(1, 2, 3, 4, 5))}-1${String(at)}`,
        {
          ...Object.fromEntries(named.map((each) => [each, state(each)])),
          ...(next() < 0.3 ? { e: condition() } : {}),
        },
      ),
    );
    for (let said = pick(0, 1, 2); said > 0; said--) {
      const of = [...held].filter((each) => each !== "d" && next() < 0.8);
      if (of.length < 2) continue;
      await pod.says(
        pick<Verdict>("Same", "Same", "Different", "Acknowledged"),
        of,
        pick<When>("here", "unknown", {
          day: `2026-0${String(pick(2, 3, 4, 6))}-15`,
        }),
      );
    }
  }
  return pod;
}
