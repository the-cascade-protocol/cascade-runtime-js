import assert from "node:assert/strict";
import { test } from "node:test";
import {
  OxigraphStore,
  readText,
  type Triple,
  Union,
} from "@cascade-runtime/runtime";
import { long, type PodStore } from "../src/index.js";
import { keepNegatives } from "../src/negatives.js";
import { newPodStore, PodIndex } from "../src/node.js";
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

/** A quantity's statements: its number, and its unit in words, as a UCUM code, in both or in neither. */
const quantity = (pick: Pick): string =>
  [
    pick("", ...Array.from({ length: 9 }, () => "number")) === ""
      ? `cascade:writtenValue "some"`
      : `cascade:decimalValue ${decimal(pick("1", "1", "1.0", "2", "0.5"))}`,
    pick("", "", "", "", "", `cascade:quantityComparator "<="`),
    pick(
      "",
      `cascade:unitText "tablet"`,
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
  ]
    .filter((each) => each !== "")
    .join(" ; ");

/** What a dosage states: its own terms, and each quantity it links to, by the term. */
interface Dosage {
  readonly says: readonly string[];
  readonly quantities: Readonly<Record<string, string>>;
}

function dosageOf(pick: Pick): Dosage {
  const some = (chance: number, ...of: readonly string[]): string[] =>
    pick(...Array.from({ length: 10 }, (_, at) => at < chance))
      ? [pick(...of)]
      : [];
  const amount = pick("one", "one", "one", "one", "range", "rate", "none");
  const quantities: Record<string, string> =
    amount === "one"
      ? { dosageDoseQuantity: quantity(pick) }
      : amount === "range"
        ? {
            dosageDoseRangeLow: quantity(pick),
            dosageDoseRangeHigh: quantity(pick),
          }
        : amount === "rate"
          ? {
              [pick("dosageRateQuantity", "dosageRateRangeLow")]:
                quantity(pick),
            }
          : {};
  if (pick(true, ...Array.from({ length: 7 }, () => false)))
    quantities[
      pick("dosageMaxDosePerAdministration", "dosageMaxDosePerPeriodNumerator")
    ] = quantity(pick);
  const says = [
    ...some(
      7,
      `cascade:dosageText "1 tablet once a day"`,
      `cascade:dosageText " 1  Tablet once a day. "`,
      `cascade:dosageText "take two"`,
      `cascade:dosageText "."`,
    ),
    ...some(1, `cascade:dosageTimingCodeText "once a day"`),
    ...some(
      1,
      `cascade:dosagePatientInstructionText "with food"`,
      `cascade:dosagePatientInstructionText "With food."`,
    ),
    ...some(
      7,
      `cascade:dosageRepeatFrequency 1 ; cascade:dosageRepeatPeriod ${decimal("1")} ; cascade:dosageRepeatPeriodUnit "d"`,
      `cascade:dosageRepeatFrequency 1 ; cascade:dosageRepeatPeriod ${decimal("24.0")} ; cascade:dosageRepeatPeriodUnit "h"`,
      `cascade:dosageRepeatPeriod ${decimal("1")} ; cascade:dosageRepeatPeriodUnit "d"`,
      `cascade:dosageRepeatFrequency 2 ; cascade:dosageRepeatPeriod ${decimal("1")} ; cascade:dosageRepeatPeriodUnit "d"`,
      `cascade:dosageRepeatFrequency 1 ; cascade:dosageRepeatPeriod ${decimal("0.5")} ; cascade:dosageRepeatPeriodUnit "d"`,
      `cascade:dosageRepeatFrequency 1 ; cascade:dosageRepeatPeriod ${decimal("12")} ; cascade:dosageRepeatPeriodMax ${decimal("24")} ; cascade:dosageRepeatPeriodUnit "h"`,
      `cascade:dosageRepeatFrequency 1 ; cascade:dosageRepeatPeriod ${decimal("0.5")} ; cascade:dosageRepeatPeriodMax ${decimal("1")} ; cascade:dosageRepeatPeriodUnit "d"`,
      `cascade:dosageRepeatFrequency 1`,
      `cascade:dosageRepeatFrequency 1 ; cascade:dosageRepeatFrequencyMax 2`,
      `cascade:dosageWhen "MORN"`,
      `cascade:dosageWhen "MORN" , "HS"`,
      `cascade:dosageWhen "MORN" ; cascade:dosageOffset 30`,
      `cascade:dosageTimeOfDay "08:00:00"^^xsd:time`,
      `cascade:dosageDayOfWeek "mon" , "thu"`,
      `cascade:dosageDuration ${decimal("2")} ; cascade:dosageDurationUnit "h"`,
    ),
    ...some(
      2,
      `cascade:dosageTimingCodeInOtherSystem "BID"^^${GTS}`,
      `cascade:dosageTimingCodeInOtherSystem "QD"^^${GTS}`,
      `cascade:dosageTimingCode <https://ns.cascadeprotocol.org/codes/snomed/229799001>`,
    ),
    ...some(
      2,
      "cascade:dosageAsNeeded true",
      "cascade:dosageAsNeeded false",
      `cascade:dosageAsNeededReasonText "pain"`,
    ),
    ...some(
      3,
      "cascade:dosageSequence 1",
      "cascade:dosageSequence 2",
      "cascade:dosageSequence 3",
    ),
    ...some(1, `cascade:dosageRouteText "by mouth"`),
  ];
  return { says, quantities };
}

const time = (day: string) => `"${day}T09:00:00Z"^^xsd:dateTime`;

/** One medicine: a file for each of its two to five members, the person's Same of them, and their Befores. */
function medicineOf(pick: Pick, name: string): Map<string, string> {
  const names = ["a", "b", "c", "d", "e"]
    .slice(0, pick(2, 2, 3, 3, 4, 5))
    .map((each) => `${name}-${each}`);
  const pool = Array.from({ length: 3 }, () => dosageOf(pick));
  const files = new Map<string, string>();
  const revisions: string[] = [];
  const document = (of: string, made: string) =>
    `prov:wasDerivedFrom <urn:x:${of}-document> ; cascade:observedAsOf ${time(made)} ; cascade:observedAsOfBasis cascade:ObservedFromDocumentCreated`;
  for (const each of names) {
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
    const status = pick(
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
    const dosages = Array.from({ length: pick(0, 1, 1, 1, 1, 2, 2, 3) }, () =>
      pick(...pool),
    ).map((dosage, at) => {
      const node = `urn:x:${each}-version#dosage-${String(at)}`;
      const linked = Object.entries(dosage.quantities);
      return `<urn:x:${each}-version> cascade:structuredDosage <${node}> . <${node}> ${[
        "a cascade:StructuredDosage",
        ...dosage.says,
        ...linked.map(([term]) => `cascade:${term} <${node}-${term}>`),
      ].join(" ; ")} . ${linked
        .map(([term, stated]) => `<${node}-${term}> ${stated} .`)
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

for (const seed of [1, 2, 3]) same(seed, 120);

test("medicines made at random and written file by file, in any order: the store holds what a store built whole holds", async () => {
  const { names, files, pick } = await medicines(4, 40);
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
