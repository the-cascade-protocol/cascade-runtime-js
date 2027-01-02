import assert from "node:assert/strict";
import { parentPort } from "node:worker_threads";
import { Kept, PEOPLE } from "./befores.js";

// Run as a worker by unreadable-dates.test.ts, which stops it when a file's work does not end. Pairs of joined records,
// each with one date that is no date, or of a year past 9999, many pairs to a pod: each file is named before it is taken.

/** What a record of each of the two ladders says: a medicine, which its prescription's written date also orders, and any other. */
const LADDERS = {
  PrescribedOrReportedMedication: `cascade:drugName "x" ; cascade:prescribedOrReported "prescribed" ; cascade:workflowStatus "active"`,
  ProblemOrDiagnosis: `cascade:conditionName "x" ; cascade:clinicalStatus "active"`,
};

/** A date of a record that is no date, or is of a far year, and what is written there. */
interface Case {
  readonly kind: keyof typeof LADDERS;
  readonly no: string;
  readonly written: string;
  /** The status of the prescriptions, where it is not active: no completed one puts another aside (C6e). */
  readonly status?: string;
}

/** The dates of its own that order a record. */
const OWN: readonly Case[] = [
  {
    kind: "PrescribedOrReportedMedication",
    no: "cascade:prescriptionWrittenDate",
    written: "unknown",
  },
  {
    kind: "PrescribedOrReportedMedication",
    no: "cascade:prescriptionWrittenDate",
    written: "2026-XX-01",
  },
  {
    kind: "ProblemOrDiagnosis",
    no: "cascade:onsetDate",
    written: "unknown",
  },
];

/** The dates that say when a state was given, for each ladder. */
const GIVEN: readonly Case[] = (
  ["PrescribedOrReportedMedication", "ProblemOrDiagnosis"] as const
).flatMap((kind) =>
  ["pav:lastUpdateOn", "cascade:observedAsOf"].flatMap((no) =>
    ["unknown", "2026-13-45T09:00:00Z", "12026-06-01T09:00:00Z"].map(
      (written) => ({ kind, no, written }),
    ),
  ),
);

/** A prescription's day in a far year, which a source that knows none may write. */
const FAR: readonly Case[] = ["9999-12-31", "12026-06-01"].map((written) => ({
  kind: "PrescribedOrReportedMedication",
  no: "cascade:prescriptionWrittenDate",
  written,
  status: "completed",
}));

/** The file of a record, whose date `no` is no date where `bad`. */
function fileOf(
  record: string,
  { kind, no, written, status = "active" }: Case,
  bad: boolean,
): string {
  const at = (date: string, type: string, good: string) =>
    `${date} "${bad && date === no ? written : good}"^^xsd:${type}`;
  const time = (date: string) => at(date, "dateTime", "2026-06-01T09:00:00Z");
  const own =
    kind === "ProblemOrDiagnosis"
      ? "cascade:onsetDate"
      : "cascade:prescriptionWrittenDate";
  return `:${record} a cascade:${kind} .
    :${record}-version prov:specializationOf :${record} ; cascade:patient :subject ;
      ${LADDERS[kind].replace("active", status)} ; ${at(own, "date", "2026-06-01")} .
    :${record}-document a prov:Entity ; ${time("dct:created")} .
    :${record}-import a cascade:Import ; prov:used :${record}-document ; ${time("prov:startedAtTime")} .
    :${record}-revision a cascade:Revision ; cascade:revisionOf :${record} ; cascade:version :${record}-version ;
      prov:wasDerivedFrom :${record}-document ; prov:wasGeneratedBy :${record}-import ;
      ${["pav:lastUpdateOn", "cascade:observedAsOf", "prov:generatedAtTime"].map(time).join(" ; ")} ;
      cascade:observedAsOfBasis cascade:ObservedFromDocumentCreated .`;
}

for (const cases of [[...OWN, ...FAR], GIVEN])
  for (const turned of [false, true]) {
    const order = turned
      ? "the files in the other order"
      : "the files in order";
    const kept = new Kept();
    await kept.file(PEOPLE[1]);
    // Of each case, a pair with the one record's date unreadable, and a pair with both.
    const pairs = cases.flatMap((of, nth) =>
      [false, true].map((both) => {
        const [a, b] = ["a", "b"].map(
          (each) => `${each}${String(nth)}${both ? "-both" : ""}`,
        ) as [string, string];
        const name = `${of.kind}, ${of.no} "${of.written}" of ${both ? "both" : "one"}, ${order}`;
        return { of, both, a, b, name };
      }),
    );
    for (const { of, both, a, b, name } of pairs) {
      parentPort?.postMessage(name);
      const writes = [
        () => kept.file(fileOf(a, of, true)),
        () => kept.file(fileOf(b, of, both)),
        () => kept.same(`same-${a}`, a, b),
      ];
      for (const write of turned ? writes.reverse() : writes) await write();
    }
    for (const { a, b, name } of pairs)
      assert.deepEqual(kept.orderOf(a).sort(), [a, b], name);
    parentPort?.postMessage(`the vocabulary's queries, ${order}`);
    await kept.asSaid(order);
  }
parentPort?.postMessage("");
