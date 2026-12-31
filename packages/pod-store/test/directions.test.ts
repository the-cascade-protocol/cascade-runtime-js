import assert from "node:assert/strict";
import { test } from "node:test";
import {
  OxigraphStore,
  readText,
  type Triple,
  Union,
} from "@cascade-runtime/runtime";
import { long, type PodStore } from "../src/index.js";
import { directionsDiffer, directionsOf } from "../src/directions.js";
import { keepNegatives } from "../src/negatives.js";
import { EntryRows, newPodStore, PodIndex } from "../src/node.js";
import { type Prescription, putAside } from "../src/prescriptions.js";
import { derivationsOf } from "./derive.js";
import { entryOf, PREFIXES, reads, workOutAll } from "./derived.js";
import { ADDRESS, parsed, vocabulary } from "./fixtures.js";
import { meanings } from "./meanings.js";

// Which member of a medicine's entry comes first, and whose directions differ (runtime/currency.feature C6e and C6f), on
// medicines made at random: what the store works out is what the vocabulary's own queries give, and a store written one
// document at a time holds what one built whole holds.

/** The same numbers in [0, 1) for the same seed (mulberry32). */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One of `of`, each written as often as it should come. */
type Pick = <T>(...of: readonly T[]) => T;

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

const time = (day: string) => `"${day}T09:00:00Z"^^xsd:dateTime`;

/** One medicine: a file for each of its two to five members, the person's Same of them, and their Befores. */
function medicineOf(pick: Pick, name: string): Map<string, string> {
  // Half are two active members alike in all but one part of their directions, so that each part decides often.
  const pair = pick(true, false);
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
    `prov:wasDerivedFrom <urn:x:${of}-document> ; cascade:observedAsOf ${time(made)} ; cascade:observedAsOfBasis cascade:ObservedFromDocumentCreated`;
  for (const [nth, each] of names.entries()) {
    const entered = pick(true, ...Array.from({ length: 9 }, () => false));
    const listed = pick(true, false, false);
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
      : pick(
          ...Array.from({ length: 8 }, () => "active"),
          "",
          "",
          "completed",
          "completed",
          "unknown",
          "intended",
          "stopped",
          "on-hold",
          "taking",
          "entered-in-error",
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
            ...pick([], [], [`cascade:medicationRequestIntent "proposal"`]),
          ),
      status === "" ? "" : `cascade:workflowStatus "${status}"`,
      written === "" ? "" : `cascade:prescriptionWrittenDate ${written}`,
      pick(true, false, false)
        ? `cascade:priorPrescription <urn:x:${pick(...names)}>`
        : "",
      pick(true, ...Array.from({ length: 14 }, () => false))
        ? "cascade:doNotPerform true"
        : "",
      listed && pick(true, false)
        ? `cascade:medicationUseStartDate "2026-01-0${String(pick(1, 5, 7))}"^^xsd:date`
        : "",
    ].filter((one) => one !== "");
    const dosages = (
      pair
        ? pairs[nth]!
        : Array.from({ length: pick(0, 1, 1, 1, 1, 2, 2, 3) }, () =>
            pick(...pool),
          )
    ).map((dosage, at) => {
      const node = `urn:x:${each}-version#dosage-${String(at)}`;
      const linked = Object.entries(dosage.quantities);
      return `<urn:x:${each}-version> cascade:structuredDosage <${node}> . <${node}> ${[
        "a cascade:StructuredDosage",
        stated(dosage.says),
        ...linked.map(([term]) => `cascade:${term} <${node}-${term}>`),
      ]
        .filter((one) => one !== "")
        .join(" ; ")} . ${linked
        .map(([term, parts]) => `<${node}-${term}> ${stated(parts)} .`)
        .join(" ")}`;
    });
    // A record may have been given before, in an older document, in other words.
    const older = !entered && pick(true, false, false, false);
    revisions.push(
      `<urn:x:${each}-revision>`,
      ...(older ? [`<urn:x:${each}-older-revision>`] : []),
    );
    const changed = pick("", "", `; pav:lastUpdateOn ${time("2026-03-10")}`);
    files.set(
      `records/${each}.ttl`,
      `<urn:x:${each}> a cascade:PrescribedOrReportedMedication .
       <urn:x:${each}-version> prov:specializationOf <urn:x:${each}> ; cascade:patient :subject ; ${says.join(" ; ")} .
       ${dosages.join("\n")}
       <urn:x:${each}-revision> a cascade:Revision ; cascade:revisionOf <urn:x:${each}> ; cascade:version <urn:x:${each}-version> ;
         ${
           entered
             ? `cascade:observedAsOf ${time("2026-04-01")} ; cascade:observedAsOfBasis cascade:ObservedFromEntrySessionStarted`
             : `${document(each, `2026-05-0${String(pick(1, 1, 2, 3))}`)} ${changed}`
         } .
       ${
         older
           ? `<urn:x:${each}-older-version> prov:specializationOf <urn:x:${each}> ; cascade:patient :subject ;
                cascade:drugName "${name}, once" ; cascade:prescribedOrReported "prescribed" .
              <urn:x:${each}-older-revision> a cascade:Revision ; cascade:revisionOf <urn:x:${each}> ;
                cascade:version <urn:x:${each}-older-version> ; ${document(`${each}-older`, "2026-03-01")} .`
           : ""
       }`,
    );
  }
  const judged = (verdict: string, says: string, of: string) =>
    `<urn:x:${of}> a cascade:Judgment ; cascade:verdict cascade:${verdict} ; ${says} ; prov:wasAttributedTo :person ;
       prov:wasGeneratedBy [ prov:qualifiedAssociation [ prov:agent :person ; prov:hadRole cascade:PatientRole ] ] ;
       prov:generatedAtTime ${time("2026-06-01")} .`;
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
  return files;
}

type File = readonly [path: string, triples: readonly Triple[]];

const PEOPLE: readonly [string, string] = [
  "people.ttl",
  ":subject a cascade:Subject . :person a prov:Person .",
];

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
    ...names.flatMap((name) => [...medicineOf(pick, name)]),
  ])
    files.push([path, await parsed(PREFIXES + turtle, path)]);
  return { names, files, pick };
}

async function derived(store: PodStore): Promise<Union> {
  const files = new Map<string, Triple[]>();
  for (const [path, triple] of store.statements())
    files.set(path, [...(files.get(path) ?? []), triple]);
  const union = new Union(new OxigraphStore());
  for (const [path, triples] of files)
    await union.add(triples, ADDRESS + encodeURI(path));
  await (await derivationsOf(vocabulary.files)).derive(union, "everyday");
  return union;
}

/** What an entry shows: its lead, the members its status and its date come from, its status, date and flag. */
interface Shown {
  readonly lead: string;
  readonly statusFrom: string;
  readonly date: string;
  readonly status: string;
  readonly differ: readonly string[];
}

const same = (seed: number, count: number) =>
  test(`${String(count)} medicines made at random (${String(seed)}): the store shows what the vocabulary's queries give`, async () => {
    const { names, files } = await medicines(seed, count);
    const store = newPodStore();
    keepNegatives(store.db, meanings.negatives);
    for (const [path, triples] of files) store.load(path, triples);
    workOutAll(store);
    new EntryRows(store.db).workOutAll();
    const union = await derived(store);
    const asked = async (query: string) => {
      const { rows } = await union.select(query);
      return rows.map((row) => (name: string) => row.get(name)?.value ?? "");
    };
    const picked = new Map(
      (
        await asked(`PREFIX cascade: <https://ns.cascadeprotocol.org/cascade#>
          SELECT ?entry ?status WHERE { ?entry cascade:leadMember ?lead OPTIONAL { ?entry cascade:statusFrom ?status } }`)
      ).map((cell) => [cell("entry"), cell("status")]),
    );
    const review = (
      rows: readonly { kind: string; about: string; named: string }[],
    ) => {
      const found = new Map<string, string[]>();
      for (const { kind, about, named } of rows)
        if (kind === "directions-differ")
          found.set(about, [...(found.get(about) ?? []), named].sort());
      return found;
    };
    const differing = review(
      (
        await asked(await readText(vocabulary.files, "queries/reads/review.rq"))
      ).map((cell) => ({
        kind: cell("kind"),
        about: cell("about"),
        named: cell("named"),
      })),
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
        differ,
      });
    }
    const listed = review(
      reads(store)
        .review()
        .flatMap(({ kind, about, names: of }) =>
          of.map(({ iri }) => ({ kind, about, named: iri })),
        ),
    );
    let differ = 0;
    for (const name of names) {
      const entry = entryOf(store, `urn:x:${name}-a`) ?? "";
      const row = store.db
        .prepare(
          `SELECT lead, status_from, date, status, directions_differ,
                  EXISTS (SELECT 1 FROM entry_member member JOIN current ON current.record = member.record
                          JOIN other said ON said.subject = current.version
                            AND ((said.predicate = 'cascade:doNotPerform' AND said.object = 'true')
                              OR (said.predicate = 'cascade:workflowStatus' AND said.object = 'entered-in-error'))
                          WHERE member.entry = entry.iri) AS some_say_no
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
        differ: listed.get(long(entry)) ?? [],
      };
      assert.equal(row["directions_differ"], stored.differ.length > 0 ? 1 : 0);
      const given = expected.get(long(entry));
      assert.ok(given);
      if (given.differ.length > 0) differ++;
      const said = files
        .filter(([path]) => path.includes(`${name}-`))
        .map(([path]) => path)
        .join(", ");
      // Where a member says no, which member gives the status and the date is open (cascade-vocabulary#820).
      const compared = (shown: Shown): Partial<Shown> =>
        row["some_say_no"] === 1
          ? { lead: shown.lead, differ: shown.differ }
          : shown;
      assert.deepEqual(compared(stored), compared(given), said);
    }
    // Neither answer is rare enough for the comparison to be of nothing.
    assert.ok(
      differ > count / 10 && differ < (count * 9) / 10,
      `${String(differ)} differ`,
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
    revision: `${record}-revision`,
    documented: true,
    active: true,
    ...more,
  });
  const on = (date: string, datatype = "xsd:date") => ({
    written: { date, datatype },
  });
  const aside = (...all: readonly Prescription[]) =>
    [
      ...putAside(
        all,
        new Map(all.map(({ revision, record }) => [revision, record])),
        () => [],
      ),
    ].map(([record, by]) => [record, ...by]);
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
  // One that is over puts nothing aside, and the older one that names it does not come after it.
  assert.deepEqual(
    aside(
      prescription("a", { ...november, active: false }),
      prescription("b", { ...june, prior: "a" }),
    ),
    [],
  );
});

for (const seed of [1, 2]) same(seed, 160);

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
    const order = rest.filter(([path]) => path.includes(`${name}-`));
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

const unread = { read: () => Promise.resolve(undefined) };

/** What a store shows of every entry: its rows, with the lead, the status, the date and the flag, and the review. */
const shownBy = ({ store }: PodIndex) => ({
  entries: ["entry_member", "entry"].flatMap((table) =>
    store.db
      .prepare(`SELECT * FROM ${table}`)
      .all()
      .map((row) => `${table} ${JSON.stringify(row)}`)
      .sort(),
  ),
  review: reads(store)
    .review()
    .map((row) => JSON.stringify(row))
    .sort(),
});

/** A store kept as files arrive one at a time, and one of the same files that works everything out again. */
class Kept {
  readonly index = new PodIndex(newPodStore(), unread, ADDRESS);
  readonly #whole = new PodIndex(newPodStore(), unread, ADDRESS);
  #count = 0;

  async file(turtle: string): Promise<void> {
    const path = `files/${String(this.#count++)}.ttl`;
    const triples = await parsed(PREFIXES + turtle, path);
    this.#whole.store.load(path, triples);
    await this.index.take([{ path, triples }]);
  }

  async judge(name: string, verdict: string, says: string): Promise<void> {
    await this.file(
      `:${name} a cascade:Judgment ; cascade:verdict cascade:${verdict} ; ${says} ;
         prov:wasAttributedTo :person ; prov:generatedAtTime ${time("2026-12-10")} .`,
    );
  }

  /** A Before of two revisions, in place of another where one is named. */
  before(name: string, earlier: string, later: string, instead?: string) {
    return this.judge(
      name,
      "Before",
      `cascade:earlierMember :${earlier} ; prov:hadMember :${earlier} , :${later}${
        instead === undefined ? "" : ` ; dct:replaces :${instead}`
      }`,
    );
  }

  retract(name: string): Promise<void> {
    return this.file(
      `:${name}-retraction a prov:Activity ; prov:invalidated :${name} .`,
    );
  }

  /** A state of an active prescription: written on one day, changed at its source on another. */
  prescription(
    record: string,
    state: string,
    { written, changed, dose }: Readonly<Record<string, string>>,
  ): Promise<void> {
    return this.file(
      `:${record} a cascade:PrescribedOrReportedMedication .
       :${state}-version prov:specializationOf :${record} ; cascade:patient :subject ; cascade:drugName "${record}" ;
         cascade:prescribedOrReported "prescribed" ; cascade:workflowStatus "active" ;
         cascade:prescriptionWrittenDate "${String(written)}"^^xsd:date ; cascade:structuredDosage :${state}-dosage .
       :${state}-dosage a cascade:StructuredDosage ; cascade:dosageText "${String(dose)} a day" .
       :${state} a cascade:Revision ; cascade:revisionOf :${record} ; cascade:version :${state}-version ;
         prov:wasDerivedFrom :${state}-document ; pav:lastUpdateOn ${time(String(changed))} ;
         cascade:observedAsOf ${time(String(changed))} ; cascade:observedAsOfBasis cascade:ObservedFromDocumentCreated .`,
    );
  }

  leadOf(record: string): string {
    const row = this.index.store.db
      .prepare("SELECT lead FROM entry WHERE iri = ?")
      .get(entryOf(this.index.store, `urn:x:${record}`) ?? "");
    return String(row?.["lead"]).replace("urn:x:", "");
  }

  same(after: string): void {
    this.#whole.workOutAll();
    assert.deepEqual(shownBy(this.index), shownBy(this.#whole), after);
  }
}

test("C6e: a Before between two records outside an entry, filed last or taken back, orders the entry's prescriptions again", async () => {
  const kept = new Kept();
  await kept.file(PEOPLE[1]);
  const june = { written: "2026-06-01", changed: "2026-12-05", dose: "1" };
  const november = { written: "2026-11-02", changed: "2026-11-02", dose: "2" };
  await kept.prescription("june", "june-1", june);
  await kept.prescription("nov", "nov-1", november);
  for (const other of ["z1", "z2"])
    await kept.prescription(other, `${other}-1`, june);
  await kept.judge("same", "Same", "prov:hadMember :june , :nov");
  await kept.before("first", "nov-1", "z1-1");
  await kept.before("last", "z2-1", "june-1");
  assert.equal(kept.leadOf("june"), "nov");

  await kept.before("middle", "z1-1", "z2-1");
  assert.equal(kept.leadOf("june"), "june");
  kept.same("the middle Before filed last");

  await kept.retract("middle");
  assert.equal(kept.leadOf("june"), "nov");
  kept.same("the middle Before taken back");
});

test("chains of Befores made at random, through records in an entry and outside it: each write leaves what a store built whole holds", async () => {
  let through = 0;
  for (const seed of [1, 2, 3, 4, 5]) {
    const random = seeded(seed);
    const pick: Pick = (...of) =>
      of[Math.floor(random() * of.length)] as (typeof of)[number];
    const kept = new Kept();
    await kept.file(PEOPLE[1]);
    // Most Befores run from one of these to the next, so that chains are long and cycles few. The entry's are both ends:
    // `c`, written first and changed last, leads where a chain reaches it from `a` or `b`.
    const records = ["a", "b", "x", "y", "z", "c"];
    const states = new Map<string, string[]>();
    const standing: string[] = [];
    /** The Befores that stand, each with the records it names. */
    const befores = new Map<string, readonly string[]>();
    const state = async (record: string, nth: number) => {
      const name = `${record}-${String(nth)}`;
      states.set(record, [...(states.get(record) ?? []), name]);
      await kept.prescription(record, name, {
        written: `2026-0${String(record === "c" ? pick(1, 2) : pick(2, 3))}-01`,
        changed: `2026-0${String(record === "c" ? pick(6, 7) : pick(4, 5, 6))}-02`,
        dose: pick("1", "2"),
      });
    };
    const revision = (record: string): string => {
      const of = states.get(record)!;
      return pick(true, true, true, true, false) ? of.at(-1)! : pick(...of);
    };
    for (const record of records) await state(record, 0);
    for (const other of ["b", "c"]) {
      const name = `a-${other}`;
      await kept.judge(name, "Same", `prov:hadMember :a , :${other}`);
      standing.push(name);
    }
    for (let step = 1; step <= 50; step++) {
      const act = pick(
        ...["before", "before", "before", "before", "before", "before"],
        ...["before", "before", "retract", "retract", "retract", "retract"],
        ...["replace", "part", "same", "erroneous", "state"],
      );
      const name = `${act}-${String(step)}`;
      const { store } = kept.index;
      const entry = entryOf(store, "urn:x:a");
      const lead = kept.leadOf("a");
      const back =
        act === "part"
          ? pick(...standing)
          : act === "retract" || act === "replace"
            ? pick(...befores.keys())
            : undefined;
      const named = [...(befores.get(back ?? "") ?? [])];
      if (act === "state") await state(pick(...records), step);
      else if (act === "same" || act === "erroneous") {
        const of =
          act === "same"
            ? `:a , :${pick("b", "c", "x")}`
            : `:${revision(pick(...records))}`;
        await kept.judge(
          name,
          act === "same" ? "Same" : "Erroneous",
          `prov:hadMember ${of}`,
        );
        standing.push(name);
      } else if (act === "before" || act === "replace") {
        const first = pick(0, 1, 2, 3, 4);
        const last = pick(true, true, true, false)
          ? first + 1
          : pick(...[1, 2, 3, 4, 5].filter((at) => at > first));
        const ends = [records[first]!, records[last]!];
        if (pick(true, ...Array.from({ length: 9 }, () => false)))
          ends.reverse();
        const [earlier, later] = ends as [string, string];
        await kept.before(name, revision(earlier), revision(later), back);
        befores.set(name, ends);
        named.push(...ends);
      } else if (back !== undefined) await kept.retract(back);
      if (back !== undefined) {
        befores.delete(back);
        if (standing.includes(back)) standing.splice(standing.indexOf(back), 1);
      }
      if (
        named.length > 0 &&
        kept.leadOf("a") !== lead &&
        named.every((record) => entryOf(store, `urn:x:${record}`) !== entry)
      )
        through++;
      kept.same(`seed ${String(seed)}, step ${String(step)}: ${name}`);
    }
  }
  assert.ok(through > 2, `${String(through)} moved a lead from outside`);
});
