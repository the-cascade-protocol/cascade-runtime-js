import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mock, test } from "node:test";
import { readText, type Triple } from "@cascade-runtime/runtime";
import { long } from "../src/index.js";
import { directionsDiffer, directionsOf } from "../src/directions.js";
import { DISAGREEMENTS, Disagreements } from "../src/disagreements.js";
import { keepNegatives } from "../src/negatives.js";
import { EntryCalls, EntryRows, newPodStore, PodIndex } from "../src/node.js";
import { type Prescription, putAside } from "../src/prescriptions.js";
import { derived, PEOPLE, type Pick, seeded, time } from "./befores.js";
import { entryOf, PREFIXES, reads, workOutAll } from "./derived.js";
import { ADDRESS, parsed, vocabulary } from "./fixtures.js";
import { meanings } from "./meanings.js";
import { NOT_KNOWN } from "../src/taking-questions.js";

// Which member of a medicine's entry comes first, and whose directions differ (runtime/currency.feature C6e and C6f), on
// medicines made at random: what the store works out is what the vocabulary's own queries give, and a store written one
// document at a time holds what one built whole holds.

const decimal = (n: string) => `"${n}"^^xsd:decimal`;
const GTS = "<http://terminology.hl7.org/CodeSystem/v3-GTSAbbreviation>";

/** What a quantity states, a part at a time. */
type Parts = Readonly<Record<string, string>>;

const quantity = (pick: Pick): Parts => ({
  number: pick(
    `cascade:decimalValue ${decimal("1")}`,
    `cascade:decimalValue ${decimal("1")}`,
    `cascade:decimalValue ${decimal("1.0")}`,
    `cascade:decimalValue ${decimal("2")}`,
    `cascade:decimalValue ${decimal("0.5")}`,
    `cascade:writtenValue "some"`,
  ),
  comparator: pick("", "", "", `cascade:quantityComparator "<="`),
  unit: pick(
    "",
    `cascade:unitText "tablet"`,
    `cascade:unitText "Tablet"`,
    `cascade:unitText "tablets"`,
    `cascade:ucumUnit "{tbl}"`,
    `cascade:ucumUnit "{tablet}"`,
    `cascade:ucumUnit "1"`,
    `cascade:ucumUnit "mL" ; cascade:unitText "tablet"`,
    `cascade:ucumUnit "ml"`,
    `cascade:ucumUnit "ml/l"`,
    `cascade:ucumUnit "mL/L"`,
    `cascade:unitText "ML"`,
  ),
});

/** What a dosage states of each part of its directions, "" where nothing: a draw of each. */
const PARTS: Readonly<Record<string, (pick: Pick) => string>> = {
  words: (pick) =>
    pick(
      `cascade:dosageText "1 tablet once a day"`,
      `cascade:dosageText " 1  Tablet once a day. "`,
      `cascade:dosageText "take two"`,
      `cascade:dosageText "."`,
      `cascade:dosageTimingCodeText "1 tablet once a day"`,
      `cascade:dosageText "take two" ; cascade:dosageTimingCodeText "once a day"`,
      "",
    ),
  instructions: (pick) =>
    pick(
      "",
      "",
      `cascade:dosagePatientInstructionText "with food"`,
      `cascade:dosagePatientInstructionText "With food."`,
    ),
  timing: (pick) =>
    pick(
      "",
      "",
      `cascade:dosageRepeatFrequency 1 ; cascade:dosageRepeatPeriod ${decimal("1")} ; cascade:dosageRepeatPeriodUnit "d"`,
      `cascade:dosageRepeatFrequency 1 ; cascade:dosageRepeatPeriod ${decimal("24.0")} ; cascade:dosageRepeatPeriodUnit "h"`,
      `cascade:dosageRepeatPeriod ${decimal("1")} ; cascade:dosageRepeatPeriodUnit "d"`,
      `cascade:dosageRepeatFrequency 2 ; cascade:dosageRepeatPeriod ${decimal("1")} ; cascade:dosageRepeatPeriodUnit "d"`,
      `cascade:dosageRepeatFrequency 1 ; cascade:dosageRepeatPeriod ${decimal("0.5")} ; cascade:dosageRepeatPeriodUnit "d"`,
      `cascade:dosageRepeatFrequency 1 ; cascade:dosageRepeatPeriod ${decimal("12")} ; cascade:dosageRepeatPeriodMax ${decimal("24")} ; cascade:dosageRepeatPeriodUnit "h"`,
      `cascade:dosageRepeatFrequency 1 ; cascade:dosageRepeatPeriod ${decimal("0.5")} ; cascade:dosageRepeatPeriodMax ${decimal("1")} ; cascade:dosageRepeatPeriodUnit "d"`,
      `cascade:dosageRepeatFrequency 1`,
      `cascade:dosageRepeatFrequency 1 ; cascade:dosageRepeatFrequencyMax 2`,
    ),
  event: (pick) =>
    pick(
      "",
      "",
      "",
      `cascade:dosageWhen "MORN"`,
      `cascade:dosageWhen "MORN" , "HS"`,
      `cascade:dosageWhen "MORN" ; cascade:dosageOffset 30`,
      `cascade:dosageTimeOfDay "08:00:00"^^xsd:time`,
      `cascade:dosageDayOfWeek "mon" , "thu"`,
    ),
  lasting: (pick) =>
    pick(
      "",
      "",
      "",
      `cascade:dosageDuration ${decimal("2")} ; cascade:dosageDurationUnit "h"`,
      `cascade:dosageDuration ${decimal("2.0")} ; cascade:dosageDurationUnit "h"`,
    ),
  code: (pick) =>
    pick(
      "",
      "",
      `cascade:dosageTimingCodeInOtherSystem "BID"^^${GTS}`,
      `cascade:dosageTimingCodeInOtherSystem "BID"^^<urn:oid:1.2.3>`,
      `cascade:dosageTimingCodeInOtherSystem "QD"^^${GTS} , "BID"^^${GTS}`,
      `cascade:dosageTimingCode <https://ns.cascadeprotocol.org/codes/snomed/229799001>`,
    ),
  asNeeded: (pick) =>
    pick(
      "",
      "",
      "",
      "cascade:dosageAsNeeded true",
      "cascade:dosageAsNeeded false",
      `cascade:dosageAsNeededReasonText "pain"`,
    ),
  step: (pick) =>
    pick(
      "",
      "",
      "cascade:dosageSequence 1",
      "cascade:dosageSequence 2",
      "cascade:dosageSequence 3",
    ),
  route: (pick) => pick("", "", `cascade:dosageRouteText "by mouth"`),
  course: (pick) =>
    pick(
      ...Array.from({ length: 12 }, () => ""),
      "cascade:dosageCount 20",
      `cascade:dosageBoundsPeriodEnd "2026-02-01"^^xsd:date`,
      `cascade:dosageBoundsPeriodEnd "2026-01-05"^^xsd:date`,
      `cascade:dosageBoundsPeriodEnd "2026-01"^^xsd:gYearMonth`,
    ),
};

/** What a dosage states: its own parts, and those of each quantity it links to, by the term. */
interface Dosage {
  readonly says: Parts;
  readonly quantities: Readonly<Record<string, Parts>>;
}

function dosageOf(pick: Pick, silent: readonly string[]): Dosage {
  const linked = pick(
    ["dosageDoseQuantity"],
    ["dosageDoseQuantity"],
    ["dosageDoseQuantity"],
    ["dosageDoseQuantity", "dosageMaxDosePerAdministration"],
    ["dosageDoseRangeLow", "dosageDoseRangeHigh"],
    ["dosageRateQuantity"],
    ["dosageDoseQuantity", "dosageBoundsDuration"],
    [],
  );
  return {
    says: Object.fromEntries(
      Object.entries(PARTS).map(([part, draw]) => [
        part,
        silent.includes(part) ? "" : draw(pick),
      ]),
    ),
    quantities: Object.fromEntries(
      linked.map((term) => [term, quantity(pick)]),
    ),
  };
}

/** The dosage with one part drawn again, so that two of a medicine's may differ in that alone. */
function varied(pick: Pick, dosage: Dosage, silent: readonly string[]): Dosage {
  const again = dosageOf(pick, silent);
  const terms = Object.keys(dosage.quantities);
  if (terms.length > 0 && pick(true, false)) {
    const term = pick(...terms);
    const part = pick("number", "comparator", "unit");
    return {
      ...dosage,
      quantities: {
        ...dosage.quantities,
        [term]: {
          ...dosage.quantities[term],
          [part]: quantity(pick)[part] ?? "",
        },
      },
    };
  }
  if (pick(true, ...Array.from({ length: 5 }, () => false)))
    return { ...dosage, quantities: again.quantities };
  // The timing has the most ways to say one thing, so it is drawn again most.
  const part = pick(
    ...Object.keys(PARTS),
    ...["timing", "timing", "timing", "timing", "timing", "timing"],
    ...["asNeeded", "asNeeded", "event"],
  );
  return {
    ...dosage,
    says: { ...dosage.says, [part]: again.says[part] ?? "" },
  };
}

/** The statements of the parts, those with none left out. */
const stated = (parts: Parts): string =>
  Object.values(parts)
    .filter((each) => each !== "")
    .join(" ; ");

/** A name of its own for what a node says. */
const nameOf = (says: string) =>
  createHash("sha256").update(says).digest("hex").slice(0, 8);

/** When files came in: most before the person answered anything, some since. */
const BROUGHT = ["2026-05-20", "2026-06-02", "2026-06-10"] as const;
const ORGANIZATIONS = `<urn:x:hospital-one> a cascade:Organization . <urn:x:hospital-two> a cascade:Organization .`;
const IMPORTS = BROUGHT.map(
  (day) =>
    `<urn:x:import-${day}> a cascade:Import ; prov:startedAtTime ${time(day)} .`,
).join("\n");
const brought = (
  pick: Pick,
  day = pick(BROUGHT[0], BROUGHT[0], ...BROUGHT),
) => {
  return `prov:generatedAtTime ${time(day)} ; prov:wasGeneratedBy <urn:x:import-${day}>`;
};

/** When a list says it was asserted, which few say, and those to the day, the month or the year. */
const ASSERTED = [
  `"2026-01-03"^^xsd:date`,
  `"2026-01-06"^^xsd:date`,
  `"2026-02"^^xsd:gYearMonth`,
  `"2025"^^xsd:gYear`,
  `"2026-05-02"^^xsd:date`,
].map((day) => `cascade:assertedDate ${day}`);

/** The code that the entries of one medicine share, and no other medicine has. */
const codeOf = (name: string) => `cascade:rxNormCode <urn:x:code-of-${name}>`;

/**
 * The same medicine in entries of its own: another hospital's prescription or list, and a list that says it is not taken,
 * which often says no more of when than the day it was asserted. The person may have answered over the first alone.
 */
function othersOf(pick: Pick, name: string): Map<string, string> {
  const files = new Map<string, string>();
  const record = (
    of: string,
    says: readonly string[],
    basis: string,
    hospital = "",
    came = brought(pick),
  ) =>
    files.set(
      `records/${name}-${of}.ttl`,
      `<urn:x:${name}-${of}> a cascade:PrescribedOrReportedMedication .
       <urn:x:${name}-${of}-version> prov:specializationOf <urn:x:${name}-${of}> ; cascade:patient :subject ;
         ${[`cascade:drugName "${name}"`, codeOf(name), ...says].join(" ; ")} .
       <urn:x:${name}-${of}-revision> a cascade:Revision ; cascade:revisionOf <urn:x:${name}-${of}> ;
         cascade:version <urn:x:${name}-${of}-version> ; prov:wasDerivedFrom <urn:x:${name}-${of}-document> ; ${came} ;
         cascade:observedAsOf ${time(pick("2026-05-01", "2026-05-03"))} ; cascade:observedAsOfBasis cascade:${basis} .
       ${
         hospital === ""
           ? ""
           : `<urn:x:${name}-${of}-document> prov:wasGeneratedBy [ prov:qualifiedAssociation [
                prov:hadRole cascade:CustodianRole ; prov:agent <urn:x:hospital-${hospital}> ] ] .`
       }`,
    );
  /** One of the hospitals, of which two are judged one organization. */
  const some = () => pick("one", "one", "two", "three");
  record(
    "y",
    pick(
      [
        `cascade:prescribedOrReported "prescribed"`,
        `cascade:workflowStatus "active"`,
        `cascade:prescriptionWrittenDate "2026-01-0${String(pick(4, 6))}"^^xsd:date`,
      ],
      [
        `cascade:prescribedOrReported "reportedUse"`,
        `cascade:medicationUseStartDate "2025-01-01"^^xsd:date`,
        ...pick([], [`cascade:workflowStatus "active"`]),
        ...pick([], [pick(...ASSERTED)]),
      ],
    ),
    "ObservedFromDocumentCreated",
    pick("", some()),
  );
  // A course with an end and no status, which a source may list only after the person answered.
  const course = pick(true, false);
  if (course)
    record(
      "x",
      [
        `cascade:prescribedOrReported "reportedUse"`,
        ...pick([], [`cascade:workflowStatus "unknown"`]),
        ...pick(
          [],
          [
            `cascade:medicationUseStartDate "2026-${pick("01-01", "01-08", "05-02", "05-04")}"^^xsd:date`,
          ],
        ),
        `cascade:medicationUseEndDate ${pick(`"2026-01-08"^^xsd:date`, `"2026-05"^^xsd:gYearMonth`, `"2026-05-20"^^xsd:date`)}`,
      ],
      "ObservedFromDocumentCreated",
      pick("", some()),
      brought(pick, pick(BROUGHT[0], BROUGHT[2])),
    );
  for (const list of pick(["z"], ["z"], ["z", "w"], []))
    record(
      list,
      [
        `cascade:prescribedOrReported "reportedUse"`,
        `cascade:workflowStatus "not-taken"`,
        ...pick([], [pick(...ASSERTED)], [pick(...ASSERTED)]),
      ],
      pick("ObservedFromDocumentCreated", "ObservedFromReceived"),
    );
  // And one that says it was stopped or is on hold, which often gives no day, at times beside a medicine taken now.
  if (course || pick(true, false)) {
    const day = (...days: readonly string[]) =>
      `"2026-0${pick(...days)}"^^xsd:date`;
    record(
      "v",
      [
        `cascade:workflowStatus "${pick("stopped", "stopped", "on-hold")}"`,
        ...pick([], [], [], [`cascade:priorPrescription <urn:x:${name}-a>`]),
        ...pick(
          [`cascade:prescribedOrReported "prescribed"`],
          [
            `cascade:prescribedOrReported "prescribed"`,
            `cascade:prescriptionWrittenDate ${day("1-04", "1-05", "1-06", "2-01")}`,
          ],
          [`cascade:prescribedOrReported "reportedUse"`],
          [
            `cascade:prescribedOrReported "reportedUse"`,
            pick(...ASSERTED),
            ...pick(
              [],
              [`cascade:medicationUseEndDate ${day("1-05", "1-06", "5-02")}`],
            ),
          ],
        ),
      ],
      pick(
        "ObservedFromDocumentCreated",
        "ObservedFromReceived",
        "ObservedFromReceived",
      ),
      pick("", some(), some()),
    );
    // What the same hospital may say of it besides: a prescription that ran its course, or a later stop.
    for (const other of pick([], ["t"], ["t", "s"]))
      record(
        other,
        [
          `cascade:prescribedOrReported "prescribed"`,
          `cascade:workflowStatus "${pick("completed", "completed", "stopped", "active")}"`,
          ...pick([], [], [`cascade:medicationRequestIntent "proposal"`]),
          ...pick(
            [],
            [
              `cascade:prescriptionWrittenDate ${day("1-04", "1-06", "5-02", "5-04")}`,
            ],
          ),
        ],
        "ObservedFromReceived",
        some(),
      );
    if (pick(true, false))
      files.set(
        `records/${name}-u.ttl`,
        `<urn:x:${name}-u> a cascade:PrescribedOrReportedMedication .
         <urn:x:${name}-u-version> prov:specializationOf <urn:x:${name}-u> ; cascade:patient :subject ;
           cascade:drugName "${name}-u" ; cascade:prescribedOrReported "prescribed" ; cascade:workflowStatus "active" .
         <urn:x:${name}-u-revision> a cascade:Revision ; cascade:revisionOf <urn:x:${name}-u> ; cascade:version <urn:x:${name}-u-version> ;
           prov:wasDerivedFrom <urn:x:${name}-v-document> ; ${brought(pick)} ;
           cascade:observedAsOf ${time("2026-05-01")} ; cascade:observedAsOfBasis cascade:ObservedFromReceived .`,
      );
  }
  if (pick(true, false))
    files.set(
      `judgments/${name}-y-answer.ttl`,
      answerOf(pick, [`${name}-y`], [`${name}-y-document`], `${name}-y-answer`),
    );
  return files;
}

/** A person's judgment of a verdict. */
const judged = (verdict: string, says: string, of: string, at = "2026-06-01") =>
  `<urn:x:${of}> a cascade:Judgment ; cascade:verdict cascade:${verdict} ; ${says} ; prov:wasAttributedTo :person ;
     prov:wasGeneratedBy [ prov:qualifiedAssociation [ prov:agent :person ; prov:hadRole cascade:PatientRole ] ] ;
     prov:generatedAtTime ${time(at)} .`;

/** What the person answers of the records, shown from the documents; some say when they were put in, or that no one knows the day (D1a). */
const answerOf = (
  pick: Pick,
  records: readonly string[],
  documents: readonly string[],
  of: string,
) =>
  judged(
    pick("Taking", "StoppedTaking", "StoppedTaking", "NotSureIfTaking"),
    `prov:hadMember ${records.map((each) => `<urn:x:${each}>`).join(" , ")} ; prov:wasDerivedFrom ${documents.map((each) => `<urn:x:${each}>`).join(" , ")}`,
    of,
    pick("2026-06-02", "2026-06-02", "2026-06-03"),
  ).replace(
    / ;\s+prov:generatedAtTime (\S+)/,
    pick(
      ...Array.from({ length: 5 }, () => "$&"),
      `$& ; pav:createdOn ${time("2026-06-04")}`,
      `$& ; pav:createdOn ${time("2026-06-04")}`,
      ` ; cascade:valueAbsentForReason <urn:x:${of}#absent-generatedAtTime>`,
    ),
  );

/**
 * The same records, where some lists say when their author wrote them, and some documents when theirs did or when their source
 * answered: no other day says when a list was said.
 */
function dated(pick: Pick, path: string, turtle: string): string {
  if (!path.startsWith("records/")) return turtle;
  const recorded = pick(
    "",
    "",
    "",
    `"2026-01-04"^^xsd:date`,
    `"2026"^^xsd:gYear`,
  );
  const documents = new Set(
    [...turtle.matchAll(/prov:wasDerivedFrom (<[^>]+>)/g)].map(
      ([, iri]) => iri,
    ),
  );
  return [
    recorded === ""
      ? turtle
      : turtle.replaceAll(
          `cascade:prescribedOrReported "reportedUse"`,
          `$& ; cascade:recordedDate ${recorded}`,
        ),
    ...[...documents].map((document) => {
      const says = pick(
        "",
        "",
        `pav:authoredOn "2026-05-01"^^xsd:date`,
        `pav:authoredOn ${time("2026-05-03")}`,
        `pav:authoredOn "2026-01"^^xsd:gYearMonth`,
        `cascade:answeredAsOf ${time("2026-05-02")}`,
        `pav:retrievedOn ${time("2026-05-04")}`,
      );
      return says === "" ? "" : `${document} ${says} .`;
    }),
  ].join("\n");
}

/** One medicine: a file for each of its two to five members, the person's Same of them, and their Befores. */
function medicineOf(pick: Pick, name: string): Map<string, string> {
  // Half are in other entries too.
  const others = pick(true, false);
  // Half are two active members alike in all but one part of their directions, so that each part decides often.
  const pair = pick(true, false);
  // Of the rest some are only on lists, which seldom say whether the medicine is still taken.
  const lists = !pair && pick(true, false);
  // Most of those leave it open in every list: a start, and no stop or status.
  const open = lists && pick(true, true, false);
  // Of the rest, half have some in use beside some halted, with the ends they were planned to run to.
  const halting = !pair && !open && pick(true, false);
  const planned = (dosage: Dosage): Dosage => ({
    ...dosage,
    says: {
      ...dosage.says,
      course: pick(
        "",
        `cascade:dosageBoundsPeriodEnd "2026-02-01"^^xsd:date`,
        `cascade:dosageBoundsPeriodEnd "2026-01-05"^^xsd:date`,
      ),
    },
  });
  // Some have a member that says the medicine was not observed, and then none that is a proposal.
  const absent = pick(true, ...Array.from({ length: 7 }, () => false));
  const names = ["a", "b", "c", "d", "e"]
    .slice(0, pair ? 2 : pick(2, 2, 3, 3, 4, 5))
    .map((each) => `${name}-${each}`);
  // The parts none of the medicine's dosages states, so that each way of comparing two is taken often.
  const silent = pick(
    [],
    ["words", "instructions"],
    ["words", "instructions", "timing", "event"],
    ["timing", "event"],
    ["code", "asNeeded", "lasting"],
  );
  const base = dosageOf(pick, silent);
  const pool = [
    base,
    base,
    varied(pick, base, silent),
    varied(pick, base, silent),
    dosageOf(pick, silent),
  ];
  const at = (step: number, { says, quantities }: Dosage): Dosage => ({
    says: { ...says, step: `cascade:dosageSequence ${String(step)}` },
    quantities,
  });
  const [, , one, two] = pool as [Dosage, Dosage, Dosage, Dosage];
  const pairs = pick<readonly (readonly Dosage[])[]>(
    [[base], [one]],
    [[base], [one]],
    [[base], [one]],
    [
      [at(1, one), at(2, two)],
      pick(
        [at(2, one), at(5, two)],
        [at(1, two), at(2, one)],
        [at(1, one), at(1, two)],
      ),
    ],
  );
  const files = new Map<string, string>();
  const revisions: string[] = [];
  const document = (of: string, made: string) =>
    `prov:wasDerivedFrom <urn:x:${of}-document> ; cascade:observedAsOf ${time(made)} ;
       cascade:observedAsOfBasis cascade:${pick("ObservedFromDocumentCreated", "ObservedFromDocumentCreated", "ObservedFromReceived")}`;
  /** Whose document it is: a hospital's, which others of the medicine often are too, a server's, or no one's it says. */
  const custody = (): ((of: string) => string) =>
    pick(
      () => "",
      ...["one", "one", "two", "three", "three"].map(
        (hospital) => (of: string) =>
          `<urn:x:${of}-document> prov:wasGeneratedBy [ prov:qualifiedAssociation [
             prov:hadRole cascade:CustodianRole ; prov:agent <urn:x:hospital-${hospital}> ] ] .`,
      ),
      (of: string) =>
        `<urn:x:${of}-document> cascade:serverBaseUrl "https://example.invalid/R4" .`,
    );
  /** What the last list said of the use and the directions, which the next may say again under a new name. */
  let last:
    | {
        uses: readonly string[];
        dosages: readonly Dosage[];
        source: (of: string) => string;
        says: readonly string[];
      }
    | undefined;
  for (const [nth, each] of names.entries()) {
    const entered = pick(
      true,
      ...Array.from({ length: halting ? 2 : 9 }, () => false),
    );
    const listed = lists || pick(true, false, false);
    const written = pick(
      "",
      `"2026-01-05"^^xsd:date`,
      `"2026-01-06"^^xsd:date`,
      `"2026-01-06"^^xsd:date`,
      `"2026-02-01"^^xsd:date`,
      `"2026-01-06T09:00:00Z"^^xsd:dateTime`,
      `"2026-01-05T23:00:00-05:00"^^xsd:dateTime`,
      `"2026-01-06T01:00:00+09:00"^^xsd:dateTime`,
      `"2026-01"^^xsd:gYearMonth`,
      `"2025"^^xsd:gYear`,
    );
    const status = pair
      ? "active"
      : open
        ? pick("", "", "unknown")
        : halting
          ? pick(
              "active",
              "active",
              "stopped",
              "on-hold",
              "completed",
              ...(listed ? ["unknown", "unknown", "", ""] : []),
              // What a person enters as stopped, a newer file may still give as active.
              ...(entered ? ["stopped", "stopped", "stopped"] : []),
            )
          : pick(
              ...Array.from({ length: lists ? 24 : 0 }, () => ""),
              ...Array.from({ length: lists ? 12 : 0 }, () => "unknown"),
              ...Array.from({ length: 8 }, () => "active"),
              "",
              "",
              "completed",
              "completed",
              "unknown",
              "intended",
              "stopped",
              "stopped",
              "on-hold",
              "on-hold",
              "cancelled",
              "not-taken",
              ...(listed ? ["not-taken", "not-taken", "not taking"] : []),
              "taking",
              "entered-in-error",
              "nullified",
              "Entered in error",
            );
    const says = [
      `cascade:drugName "${name}"`,
      `cascade:prescribedOrReported "${listed ? "reportedUse" : "prescribed"}"`,
      listed
        ? ""
        : pick(
            "",
            `cascade:medicationRequestIntent "order"`,
            `cascade:medicationRequestIntent "order"`,
            `cascade:medicationRequestIntent "plan"`,
            ...(absent
              ? []
              : pick([], [], [`cascade:medicationRequestIntent "proposal"`])),
          ),
      status === "" ? "" : `cascade:workflowStatus "${status}"`,
      written === "" ? "" : `cascade:prescriptionWrittenDate ${written}`,
      pick(true, false, false)
        ? `cascade:priorPrescription <urn:x:${pick(...names)}>`
        : "",
      // One of them: a record is kept with one word of its own, and one entered in error with none.
      pick(
        ...Array.from({ length: absent ? 2 : 16 }, () => ""),
        "cascade:doNotPerform true",
        absent && !/error|nullified/i.test(status)
          ? "cascade:statedAbsent true"
          : "cascade:doNotPerform true",
      ),
      pick(true, false)
        ? `cascade:rxNormCode <urn:x:code-${String(pick(...Array.from({ length: 12 }, (_, at) => at)))}>`
        : "",
      others && nth === 0 ? codeOf(name) : "",
      listed && pick(true, false, false) ? pick(...ASSERTED) : "",
      open || (listed && pick(true, true, false))
        ? `cascade:medicationUseStartDate "2026-01-0${String(pick(1, 5, 7))}"^^xsd:date`
        : "",
      listed && !open && pick(true, lists, halting, halting)
        ? `cascade:medicationUseEndDate "2026-0${pick("1-04", "1-06", "1-08", "5-01", "5-02", "5-02")}"^^xsd:date`
        : "",
    ].filter((one) => one !== "");
    const again = lists && last !== undefined && pick(true, open, false);
    const source = again && pick(true, true, false) ? last!.source : custody();
    const drawn = pair
      ? pairs[nth]!
      : again
        ? last!.dosages
        : Array.from({ length: pick(0, 1, 1, 1, 1, 2, 2, 3) }, () =>
            halting ? planned(pick(...pool)) : pick(...pool),
          );
    const OF_USE =
      /^cascade:(medicationUse|workflowStatus|doNot|statedAbsent|assertedDate)/;
    // All that it said, or only what it said of the use.
    if (again)
      says.splice(
        0,
        says.length,
        ...(pick(true, true, false)
          ? last!.says
          : [...says.filter((one) => !OF_USE.test(one)), ...last!.uses]),
      );
    if (lists)
      last = {
        uses: says.filter((one) => OF_USE.test(one)),
        says: [...says],
        dosages: drawn,
        source,
      };
    const dosagesOf = (version: string) =>
      drawn.map((dosage, at) => {
        const node = `urn:x:${version}#dosage-${String(at)}`;
        // A node is named by what it says (N3).
        const linked = Object.entries(dosage.quantities).map(
          ([term, parts]) =>
            [term, parts, `${node}-${term}-${nameOf(stated(parts))}`] as const,
        );
        return `<urn:x:${version}> cascade:structuredDosage <${node}> . <${node}> ${[
          "a cascade:StructuredDosage",
          stated(dosage.says),
          ...linked.map(([term, , name]) => `cascade:${term} <${name}>`),
        ]
          .filter((one) => one !== "")
          .join(" ; ")} . ${linked
          .map(([, parts, name]) => `<${name}> ${stated(parts)} .`)
          .join(" ")}`;
      });
    const dosages = dosagesOf(`${each}-version`);
    // A record may have been given before, in an older document: in other words, in the same, in the same but for how they
    // are written or for a note, asserted on another day, or in the very same state.
    const older =
      !entered &&
      pick(
        "other",
        "same",
        "same",
        "written otherwise",
        "noted",
        "very same",
        ...Array.from({ length: 6 }, () => undefined),
      );
    const olderVersion =
      older === "very same" ? `${each}-version` : `${each}-older-version`;
    const saidThen = says.filter(
      (one) => !one.startsWith("cascade:assertedDate"),
    );
    if (older === "written otherwise")
      saidThen[0] = `cascade:drugName " ${name.toUpperCase()}. "`;
    if (older === "noted") saidThen.push(`cascade:addedNoteText "as told"`);
    // And its source may have said something else in between, or before, or no one knows when.
    const between = older !== undefined && pick(true, false, false, false);
    revisions.push(
      `<urn:x:${each}-revision>`,
      ...(older ? [`<urn:x:${each}-older-revision>`] : []),
    );
    const came = brought(pick);
    const changed = pick("", "", `; pav:lastUpdateOn ${time("2026-03-10")}`);
    files.set(
      `records/${each}.ttl`,
      `<urn:x:${each}> a cascade:PrescribedOrReportedMedication .
       <urn:x:${each}-version> prov:specializationOf <urn:x:${each}> ; cascade:patient :subject ; ${says.join(" ; ")} .
       ${dosages.join("\n")}
       <urn:x:${each}-revision> a cascade:Revision ; cascade:revisionOf <urn:x:${each}> ; cascade:version <urn:x:${each}-version> ; ${came} ;
         ${
           entered
             ? `cascade:observedAsOf ${time("2026-04-01")} ; cascade:observedAsOfBasis cascade:ObservedFromEntrySessionStarted`
             : `${document(each, `2026-05-0${String(pick(1, 1, 2, 3))}`)} ${changed}`
         } .
       ${entered ? "" : source(each)}
       ${
         older
           ? `${
               older === "other"
                 ? `<urn:x:${olderVersion}> prov:specializationOf <urn:x:${each}> ; cascade:patient :subject ;
                cascade:drugName "${name}, once" ; cascade:prescribedOrReported "prescribed" .`
                 : older !== "very same"
                   ? `<urn:x:${olderVersion}> prov:specializationOf <urn:x:${each}> ; cascade:patient :subject ;
                ${[...saidThen, ...pick([], [pick(...ASSERTED)])].join(" ; ")} .
              ${dosagesOf(olderVersion).join("\n")}`
                   : ""
             }
              <urn:x:${each}-older-revision> a cascade:Revision ; cascade:revisionOf <urn:x:${each}> ;
                cascade:version <urn:x:${olderVersion}> ; ${brought(pick)} ; ${document(`${each}-older`, "2026-03-01")} .`
           : ""
       }
       ${
         between
           ? `<urn:x:${each}-between-version> prov:specializationOf <urn:x:${each}> ; cascade:patient :subject ;
                cascade:drugName "${name}, twice" ; cascade:prescribedOrReported "prescribed" .
              <urn:x:${each}-between-revision> a cascade:Revision ; cascade:revisionOf <urn:x:${each}> ;
                cascade:version <urn:x:${each}-between-version> ; ${brought(pick)} ; ${document(`${each}-between`, pick("2026-02-01", "2026-03-01", "2026-04-01"))} .`
           : ""
       }`,
    );
  }
  files.set(
    `judgments/${name}-same.ttl`,
    judged(
      "Same",
      `prov:hadMember ${names.map((each) => `<urn:x:${each}>`).join(" , ")}`,
      `${name}-same`,
    ),
  );
  for (let at = pick(0, 0, 0, 1, 1, 2, 3); at > 0; at--) {
    const earlier = pick(...revisions);
    const later = pick(...revisions.filter((each) => each !== earlier));
    files.set(
      `judgments/${name}-before-${String(at)}.ttl`,
      judged(
        "Before",
        `cascade:earlierMember ${earlier} ; prov:hadMember ${earlier} , ${later}`,
        `${name}-before-${String(at)}`,
      ),
    );
  }
  // What the person answered of some of the records, or all, each shown from its document or from an older one.
  for (let at = pick(0, 0, 1, 2); at > 0; at--) {
    const of = pick(names, names, names.slice(1));
    files.set(
      `judgments/${name}-answer-${String(at)}.ttl`,
      answerOf(
        pick,
        of,
        of.map((each) => `${each}${pick("", "", "-older")}-document`),
        `${name}-answer-${String(at)}`,
      ),
    );
  }
  if (others)
    for (const [path, file] of othersOf(pick, name)) files.set(path, file);
  return files;
}

type File = readonly [path: string, triples: readonly Triple[]];

/** Medicines made at random, every file of each. */
async function medicines(
  seed: number,
  count: number,
): Promise<{ names: string[]; files: File[]; pick: Pick }> {
  const random = seeded(seed);
  const pick: Pick = (...of) =>
    of[Math.floor(random() * of.length)] as (typeof of)[number];
  const names = Array.from(
    { length: count },
    (_, at) => `m${String(seed)}n${String(at)}`,
  );
  const files: File[] = [];
  for (const [path, turtle] of [
    PEOPLE,
    ["imports.ttl", IMPORTS],
    ["organizations.ttl", ORGANIZATIONS],
    [
      "judgments/one-organization.ttl",
      judged(
        "Same",
        "prov:hadMember <urn:x:hospital-one> , <urn:x:hospital-two>",
        "one-organization",
      ),
    ],
    ...names.flatMap((name) => [...medicineOf(pick, name)]),
  ])
    files.push([
      path,
      await parsed(PREFIXES + dated(pick, path, turtle), path),
    ]);
  return { names, files, pick };
}

/** What an entry shows: its lead, the members its status and its date come from, its status, date and flag. */
interface Shown {
  readonly lead: string;
  readonly statusFrom: string;
  readonly date: string;
  readonly status: string;
  /** Whether a list of what is taken now has it (C6h). */
  readonly taken: boolean;
  readonly differ: readonly string[];
  /** What its records disagree on, with the records on both sides (C6h), as the row's read and the review each give it. */
  readonly disagree: readonly string[];
  readonly toReview: readonly string[];
}

/** The word that the review asks of a source's whole list, and not of an entry. */
const BY_SOURCE = "no-stop-date";

/** What the medicines that were compared show, so that a comparison of nothing fails. */
interface Seen {
  differ: number;
  disagreed: number;
  /** The questions that cover more than one entry, by whether an answer settled them. */
  together: number;
  settled: number;
  /** Those beside one of another entry that says it was stopped. */
  elsewhere: number;
  /** Those a course has open again after an answer that they stopped. */
  reopened: number;
  /** The stops that are not the last word of their source. */
  outdated: number;
  /** The reports that it was stopped, beside another source's that it is taken, in one entry. */
  disputed: number;
  /** The medicines a person entered as stopped that a document says are taken. */
  entered: number;
  /** The sources asked about for more than one record. */
  lists: number;
  readonly words: Map<string, number>;
}

/** Medicines made at random in a pod of their own: the store shows each as the vocabulary's queries give it. */
async function compared(seed: number, count: number, seen: Seen, day: string) {
  const { names, files } = await medicines(seed, count);
  const store = newPodStore();
  keepNegatives(store.db, meanings.negatives);
  for (const [path, triples] of files) store.load(path, triples);
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  const union = await derived(store);
  const asked = async (query: string) => {
    const { rows } = await union.select(
      query.replaceAll("?today { UNDEF }", `?today { "${day}" }`),
    );
    return rows.map((row) => (name: string) => row.get(name)?.value ?? "");
  };
  const picked = new Map(
    (
      await asked(`PREFIX cascade: <https://ns.cascadeprotocol.org/cascade#>
        SELECT ?entry ?status WHERE { ?entry cascade:leadMember ?lead OPTIONAL { ?entry cascade:statusFrom ?status } }`)
    ).map((cell) => [cell("entry"), cell("status")]),
  );
  type Listed = readonly { kind: string; about: string; named: string }[];
  const review = (rows: Listed, of = ["directions-differ"]) => {
    const found = new Map<string, string[]>();
    for (const { kind, about, named } of rows)
      if (of.includes(kind))
        found.set(
          about,
          [
            ...(found.get(about) ?? []),
            of.length === 1 ? named : `${kind} ${named}`,
          ].sort(),
        );
    return found;
  };
  const WORDS = [...Object.keys(DISAGREEMENTS), NOT_KNOWN].filter(
    (word) => word !== BY_SOURCE,
  );
  const asks = (
    await asked(await readText(vocabulary.files, "queries/reads/review.rq"))
  ).map((cell) => ({
    kind: cell("kind"),
    about: cell("about"),
    named: cell("named"),
  }));
  const differing = review(asks);
  const wordsToReview = review(asks, WORDS);
  const disagreeing = new Map<string, string[]>();
  const disagree = (
    into: Map<string, string[]>,
    entry: string,
    ...of: string[]
  ) => into.set(entry, [...(into.get(entry) ?? []), of.join(" ")].sort());
  for (const cell of await asked(
    await readText(vocabulary.files, "queries/reads/disagreements.rq"),
  ))
    disagree(
      disagreeing,
      cell("entry"),
      cell("disagreement"),
      cell("record"),
      cell("other"),
    );
  const taken = new Set(
    (
      await asked(`PREFIX cascade: <https://ns.cascadeprotocol.org/cascade#>
        SELECT ?entry WHERE {
          { ?entry cascade:listedAsTaken true }
          UNION { ?entry cascade:listedAsTakenDuring ?times FILTER (STRBEFORE(?times, "/") <= "${day}" && STRAFTER(?times, "/") >= "${day}") }
        }`)
    ).map((cell) => cell("entry")),
  );
  const counted = async (term: string) =>
    (
      await asked(
        `PREFIX cascade: <https://ns.cascadeprotocol.org/cascade#> SELECT DISTINCT ?of WHERE { ?of cascade:${term} ?any }`,
      )
    ).length;
  seen.reopened += await counted("reopenedDuring");
  seen.outdated += await counted("sourceSaysSince");
  seen.disputed += await counted("stoppedByAnotherSource");
  const takenNow = new Set(
    new EntryCalls(store.db, meanings)
      .entries({
        kind: "medication",
        status: "active",
        fields: ["id"],
        limit: 500,
      })
      .items.map(({ id }) => id),
  );
  const expected = new Map<string, Shown>();
  for (const cell of await asked(
    await readText(vocabulary.files, "queries/reads/entries.rq"),
  )) {
    const entry = cell("entry");
    const differ = differing.get(entry) ?? [];
    assert.equal(cell("directionsDiffer"), differ.length > 0 ? "true" : "");
    expected.set(entry, {
      lead: cell("lead"),
      statusFrom: picked.get(entry) ?? "",
      date: cell("date"),
      status: cell("status"),
      taken: taken.has(entry),
      differ,
      disagree: disagreeing.get(entry) ?? [],
      toReview: wordsToReview.get(entry) ?? [],
    });
  }
  const items: Listed = reads(store)
    .review()
    .flatMap(({ kind, about, names: of }) =>
      of.map(({ iri }) => ({ kind, about, named: iri })),
    );
  assert.deepEqual(review(items, [BY_SOURCE]), review(asks, [BY_SOURCE]));
  for (const [about, names] of review(asks, [BY_SOURCE]))
    if (!about.startsWith("urn:cascade:entry:") && names.length > 1)
      seen.lists++;
  const listed = review(items);
  const listedWords = review(items, WORDS);
  const found = new Map<string, string[]>();
  for (const { entry, word, record, other } of new Disagreements(
    store.db,
  ).all())
    disagree(found, long(entry), word, long(record), long(other));
  const entryOfRecord = new Map(
    store.db
      .prepare("SELECT record, entry FROM entry_member")
      .all()
      .map((row) => [long(String(row["record"])), long(String(row["entry"]))]),
  );
  for (const [, of] of wordsToReview) {
    const taken = of.flatMap((each) =>
      /^one-(stopped|not-taken) /.test(each) ? [each.split(" ")[1]!] : [],
    );
    if (
      taken.some((one) => one.endsWith("-y")) &&
      taken.some((one) => one.endsWith("-a"))
    )
      seen.together++;
  }
  const isEntered = new Set(
    files.flatMap(([path, triples]) =>
      path.startsWith("records/") &&
      !triples.some(
        ([s, p]) =>
          s.value.endsWith("-revision") && p.value.endsWith("#wasDerivedFrom"),
      )
        ? [`urn:x:${path.slice("records/".length, -".ttl".length)}`]
        : [],
    ),
  );
  for (const of of disagreeing.values())
    if (
      of.some(
        (each) =>
          each.startsWith("one-stopped ") && isEntered.has(each.split(" ")[2]!),
      )
    )
      seen.entered++;
  for (const of of disagreeing.values())
    if (of.some((each) => /^one-stopped .*-v$/.test(each))) seen.elsewhere++;
  const heads = names.flatMap((name) =>
    [`${name}-a`, `${name}-y`].filter((each) =>
      entryOfRecord.has(`urn:x:${each}`),
    ),
  );
  for (const name of heads) {
    const entry = entryOf(store, `urn:x:${name}`) ?? "";
    if (
      name.endsWith("-y") &&
      !taken.has(long(entry)) &&
      (disagreeing.get(long(entry)) ?? []).some((each) =>
        each.startsWith("one-not-taken "),
      )
    )
      seen.settled++;
    const row = store.db
      .prepare(
        `SELECT lead, status_from, date, status, directions_differ
         FROM entry WHERE iri = ?`,
      )
      .get(entry);
    assert.ok(row);
    const stored: Shown = {
      lead: long(String(row["lead"])),
      statusFrom:
        row["status_from"] === null ? "" : long(String(row["status_from"])),
      date: String(row["date"] ?? ""),
      status: String(row["status"]),
      taken: takenNow.has(long(entry)),
      differ: listed.get(long(entry)) ?? [],
      disagree: found.get(long(entry)) ?? [],
      toReview: listedWords.get(long(entry)) ?? [],
    };
    assert.equal(row["directions_differ"], stored.differ.length > 0 ? 1 : 0);
    const given = expected.get(long(entry));
    assert.ok(given, name);
    if (given.differ.length > 0) seen.differ++;
    if (given.disagree.length > 0) seen.disagreed++;
    for (const each of given.disagree)
      seen.words.set(
        each.split(" ")[0]!,
        (seen.words.get(each.split(" ")[0]!) ?? 0) + 1,
      );
    const said = files
      .filter(([path]) => path.includes(`/${name.slice(0, -1)}`))
      .map(([path]) => path)
      .join(", ");
    assert.deepEqual(stored, given, said);
  }
}

/** In many small pods: the vocabulary's list of entries reads each answer of a pod beside every other. */
const same = (seed: number, pods: number, each: number) =>
  test(`${String(pods * each)} medicines made at random (${String(seed)}): the store shows what the vocabulary's queries give`, async () => {
    const seen: Seen = {
      differ: 0,
      disagreed: 0,
      together: 0,
      settled: 0,
      entered: 0,
      elsewhere: 0,
      reopened: 0,
      outdated: 0,
      disputed: 0,
      lists: 0,
      words: new Map(),
    };
    // Each pod on a day of its own, by which some of the ends its lists give are past (C6h).
    const days = ["2026-01-06", "2026-05-02"];
    for (let pod = 0; pod < pods; pod++) {
      const day = days[pod % days.length]!;
      mock.timers.enable({ apis: ["Date"], now: new Date(`${day}T12:00:00`) });
      try {
        await compared(seed * 1000 + pod, each, seen, day);
      } finally {
        mock.timers.reset();
      }
    }
    const { differ, disagreed, words } = seen;
    const count = pods * each;
    // Neither answer is rare enough for the comparison to be of nothing.
    assert.ok(
      differ > count / 10 && differ < (count * 9) / 10,
      `${String(differ)} differ`,
    );
    assert.ok(disagreed > count / 10, `${String(disagreed)} disagree`);
    assert.ok(seen.lists > 2, `${String(seen.lists)} lists`);
    for (const [each, least] of [
      ["together", 3],
      ["settled", 2],
      ["entered", 1],
      ["elsewhere", 5],
      ["reopened", 1],
      ["outdated", 5],
      ["disputed", 5],
    ] as const)
      assert.ok(seen[each] >= least, `${String(seen[each])} ${each}`);
    // The word of an allergy is met in allergies-called-over.test.ts.
    for (const word of [...Object.keys(DISAGREEMENTS), NOT_KNOWN].filter(
      (each) => each !== "still-active",
    ))
      assert.ok(
        (words.get(word) ?? 0) > 2,
        `${word} ${String(words.get(word))}`,
      );
  });

// Sentences of C6f the medicines above seldom draw.
test("C6f: a period with no frequency is once in it, a frequency beside an event is part of the timing, codes that only some dosages rest on are not compared, words are one whatever their spaces, and with no words the two are compared as stated", () => {
  const said = (...dosages: readonly Readonly<Record<string, string>>[]) =>
    directionsOf(
      dosages.map((dosage) =>
        Object.entries({ dosageText: "as told", ...dosage })
          .filter(([, object]) => object !== "")
          .map(([term, object]) => ({
            predicate: `cascade:${term}`,
            object,
            datatype: "",
          })),
      ),
      () => [],
    )!;
  const daily = { dosageRepeatPeriod: "1", dosageRepeatPeriodUnit: "d" };
  const morning = { dosageWhen: "MORN" };
  const [bid, qd] = [
    { dosageTimingCodeInOtherSystem: "BID" },
    { dosageTimingCodeInOtherSystem: "QD" },
  ];
  const differ = (
    ...[a, b]: readonly [ReturnType<typeof said>, ReturnType<typeof said>]
  ) => [directionsDiffer(a, b), directionsDiffer(b, a)];
  assert.deepEqual(
    differ(said(daily), said({ ...daily, dosageRepeatFrequency: "1" })),
    [false, false],
  );
  assert.deepEqual(
    differ(said(morning), said({ ...morning, dosageRepeatFrequency: "1" })),
    [true, true],
  );
  assert.deepEqual(differ(said(bid), said(qd)), [true, true]);
  assert.deepEqual(
    differ(said({ ...morning, ...bid }, qd), said({ ...morning, ...bid }, bid)),
    [false, false],
  );
  assert.deepEqual(
    differ(
      said({ dosageText: "1 tablet" }),
      said({ dosageText: " 1  Tablet. " }),
    ),
    [false, false],
  );
  const wordless = { dosageText: "" };
  assert.deepEqual(
    differ(said({ ...wordless, ...daily }), said({ ...wordless, ...bid })),
    [true, true],
  );
});

// Sentences of C6e the medicines above seldom draw.
test("C6e: the day and the instant must both be later, what a person entered is not put aside by a document's, a ring of names puts nothing aside, and a name does not outrank the days", () => {
  const prescription = (
    record: string,
    more: Partial<Prescription> = {},
  ): Prescription => ({
    record,
    documented: true,
    active: true,
    ...more,
  });
  const on = (date: string, datatype = "xsd:date") => ({
    written: { date, datatype },
  });
  const aside = (...all: readonly Prescription[]) =>
    [...putAside(all, () => [])].map(([record, by]) => [record, ...by]);
  const [june, november] = [on("2026-06-01"), on("2026-11-02")];
  assert.deepEqual(
    aside(prescription("a", june), prescription("b", november)),
    [["a", "b"]],
  );
  // The 6th in one zone, and an instant before the 5th in the other.
  assert.deepEqual(
    aside(
      prescription("a", on("2026-01-05T23:00:00-05:00", "xsd:dateTime")),
      prescription("b", on("2026-01-06T01:00:00+09:00", "xsd:dateTime")),
    ),
    [],
  );
  assert.deepEqual(
    aside(
      prescription("a", { ...june, documented: false }),
      prescription("b", november),
    ),
    [],
  );
  assert.deepEqual(
    aside(
      prescription("a", june),
      prescription("b", { ...november, documented: false }),
    ),
    [["a", "b"]],
  );
  assert.deepEqual(
    aside(prescription("a"), prescription("b", { prior: "a" })),
    [["a", "b"]],
  );
  assert.deepEqual(
    aside(prescription("a", { prior: "b" }), prescription("b", { prior: "a" })),
    [],
  );
  assert.deepEqual(
    aside(
      prescription("a", november),
      prescription("b", { ...june, prior: "a" }),
    ),
    [["b", "a"]],
  );
  // It is placed after the one that names it, through a record that is in no entry of theirs.
  const placed = new Map([
    ["a", ["z"]],
    ["z", ["b"]],
  ]);
  assert.deepEqual(
    [
      ...putAside(
        [prescription("a"), prescription("b", { prior: "a" })],
        (record) => placed.get(record) ?? [],
      ),
    ],
    [],
  );
  // One that is over puts nothing aside, and the older one that names it does not come after it.
  assert.deepEqual(
    aside(
      prescription("a", { ...november, active: false }),
      prescription("b", { ...june, prior: "a" }),
    ),
    [],
  );
});

for (const seed of [2, 4]) same(seed, 10, 16);

test("medicines made at random and written file by file, in any order: the store holds what a store built whole holds", async () => {
  const { names, files, pick } = await medicines(4, 12);
  const unread = { read: () => Promise.resolve(undefined) };
  const held = (index: PodIndex) =>
    ["entry_member", "entry"].flatMap((table) =>
      index.store.db
        .prepare(`SELECT * FROM ${table}`)
        .all()
        .map((row) => `${table} ${JSON.stringify(row)}`)
        .sort(),
    );
  const [people, ...rest] = files as [File, ...File[]];
  for (const name of names) {
    const order = rest.filter(([path]) =>
      [`${name}-`, "organization"].some((part) => path.includes(part)),
    );
    for (let at = order.length - 1; at > 0; at--) {
      const other = pick(...Array.from({ length: at + 1 }, (_, n) => n));
      [order[at], order[other]] = [order[other]!, order[at]!];
    }
    const index = new PodIndex(newPodStore(), unread, ADDRESS);
    for (const [at, [path, triples]] of [people, ...order].entries()) {
      await index.take([{ path, triples }]);
      const whole = new PodIndex(newPodStore(), unread, ADDRESS);
      for (const [each, of] of [people, ...order].slice(0, at + 1))
        whole.store.load(each, of);
      whole.workOutAll();
      assert.deepEqual(held(index), held(whole), `after ${path}`);
    }
  }
});
