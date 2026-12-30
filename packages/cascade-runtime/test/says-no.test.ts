import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import {
  type Absence,
  type Backing,
  checkReply,
  type CheckedFact,
  heldInWords,
  heldSaysNo,
  type Pod,
  podFactsOf,
  type Session,
} from "cascade-runtime";
import { TOOL_READS } from "../src/store-tools.js";
import { claimingImport } from "./claiming.js";
import { openWithSession, written } from "./writing.js";

const RXNORM = "http://www.nlm.nih.gov/research/umls/rxnorm";
const SNOMED = "http://snomed.info/sct";
const patient = { reference: "Patient/p1" };
const coded = (system: string, code: string, text: string) => ({
  coding: [{ system, code, display: text }],
  text,
});
const status = (kind: string, code: string) => ({
  coding: [{ system: `http://terminology.hl7.org/CodeSystem/${kind}`, code }],
});
const allergy = (id: string, code: object, more: object = {}) => ({
  resourceType: "AllergyIntolerance",
  id,
  clinicalStatus: status("allergyintolerance-clinical", "active"),
  verificationStatus: status("allergyintolerance-verification", "confirmed"),
  code,
  patient,
  ...more,
});
const refuted = {
  clinicalStatus: undefined,
  verificationStatus: status("allergyintolerance-verification", "refuted"),
};
const medication = (id: string, code: object, more: object = {}) => ({
  resourceType: "MedicationRequest",
  id,
  status: "active",
  intent: "order",
  medicationCodeableConcept: code,
  subject: patient,
  authoredOn: "2026-11-20",
  ...more,
});
const RESOURCES = [
  {
    resourceType: "Patient",
    id: "p1",
    name: [{ family: "Vander", given: ["Odalys"] }],
    birthDate: "1979-02-14",
    gender: "female",
  },
  allergy("a1", coded(RXNORM, "7980", "Penicillin G")),
  allergy("a2", { text: "Peanut" }),
  allergy("a3", { text: "Peanut (skin test)" }, refuted),
  medication("m1", coded(RXNORM, "855334", "Coumadin 5 MG Oral Tablet")),
  medication("m2", coded(RXNORM, "855333", "warfarin sodium 5 MG Oral Tablet")),
  medication("m3", coded(RXNORM, "243670", "Aspirin 81 MG tablet"), {
    doNotPerform: true,
  }),
  {
    resourceType: "Condition",
    id: "c1",
    clinicalStatus: status("condition-clinical", "active"),
    code: { text: "Allergy to shellfish" },
    subject: patient,
  },
  {
    resourceType: "Procedure",
    id: "r1",
    status: "completed",
    code: coded(SNOMED, "80146002", "Appendectomy"),
    subject: patient,
    performedDateTime: "2001-05-05",
  },
  {
    resourceType: "Immunization",
    id: "i1",
    status: "completed",
    vaccineCode: coded(
      "http://hl7.org/fhir/sid/cvx",
      "208",
      "COVID-19, mRNA, LNP-S",
    ),
    patient,
    occurrenceDateTime: "2021-04-04",
  },
];

/** A pod of `resources`, imported and claimed as a hospital's download is. */
async function podOf(
  resources: readonly { resourceType: string; id: string }[],
): Promise<{ pod: Pod; session: Session }> {
  const opened = await openWithSession();
  const { pullFiles } = await import("cascade-runtime");
  written(
    await claimingImport(
      opened.pod,
      opened.session,
      pullFiles(
        {
          fhirBase: "https://f.example",
          patient: "p1",
          source: "Meridian",
          retrievedAt: "2026-12-01T12:00:00Z",
          bundle: {
            resourceType: "Bundle",
            type: "searchset",
            entry: resources.map((resource) => ({
              fullUrl: `https://f.example/${resource.resourceType}/${resource.id}`,
              resource,
            })),
          },
        },
        "pull",
      ),
    ),
  );
  return opened;
}

const point = (more: object) => ({
  answer: "…",
  short: "…",
  items: [{ says: "…", why: "…", confidence: "high", ...more }],
});

/** Whether an absence of `terms` is backed by the list `input` asks for, run on the pod as the tool runs it. */
async function backing(
  pod: Pod,
  terms: readonly string[],
  input: Record<string, unknown> = { limit: 500 },
  match: Partial<Absence["match"]> = {},
): Promise<Backing> {
  const query = { tool: "list_entries", input };
  const checked = await checkReply(
    point({
      absences: [
        { what: "none", coverage: "all", match: { terms, ...match }, query },
      ],
    }),
    {
      pod: podFactsOf(pod.store),
      ran: [
        {
          ...query,
          ok: true,
          answer: JSON.stringify(TOOL_READS.entries(pod.store, input)),
        },
      ],
    },
  );
  assert.deepEqual(checked.errors, []);
  return checked.items[0]!.absences[0]!.backing;
}

describe("A record that says no, and what backs an absence, over a pod of real imports · checkReply()", () => {
  let pod: Pod;
  let session: Session;
  const FOUND = { backed: false, reason: "query found it" };
  const NARROWED = { backed: false, reason: "query narrowed" };
  const entryNamed = (name: string) =>
    TOOL_READS.entries(pod.store, { limit: 500 }).items.find(
      (it) => it.name === name,
    )!.id;
  const recordOf = (name: string) =>
    pod.store.entry(entryNamed(name))!.members[0]!.record;
  const same = async (...records: string[]) =>
    written(
      await session.write.judge({
        id: `urn:uuid:${crypto.randomUUID()}`,
        verdict: "same",
        members: records.map((it) => pod.refs.of(it) ?? it),
      }),
    );
  const checkFact = async (fact: object): Promise<CheckedFact> =>
    (
      await checkReply(point({ facts: [{ says: "…", ...fact }] }), {
        pod: podFactsOf(pod.store),
        ran: [],
      })
    ).items[0]!.facts[0]!;
  let saysNo: string;

  before(async () => {
    ({ pod, session } = await podOf(RESOURCES));
    saysNo = recordOf("Peanut (skin test)");
    await same(recordOf("Peanut"), saysNo);
    await same(
      recordOf("Coumadin 5 MG Oral Tablet"),
      recordOf("warfarin sodium 5 MG Oral Tablet"),
    );
  });
  after(() => pod.close());

  it("an allergy a person joined a refuted one to is told as the allergy, and the refuted record's no only when the fact names that record", async () => {
    const cite = { entry: entryNamed("Peanut") };
    for (const field of ["name", "status"]) {
      const { verdict, filled } = await checkFact({ cite, field });
      assert.equal(verdict.ok, true);
      assert.equal(filled!.label, "Peanut");
      assert.ok(!filled!.held.some(heldSaysNo), field);
      assert.doesNotMatch(JSON.stringify([verdict, filled]), /skin|efuted/);
    }
    const { filled } = await checkFact({ cite, field: "name", source: saysNo });
    assert.deepEqual(filled!.held[0]!.records, [saysNo]);
    assert.match(heldInWords(filled!.held[0]!)[0]!, /^Disproven: /);
  });

  it("no penicillin allergy is not backed by a list that shows one, however it is said", async () => {
    for (const term of [
      "penicillin allergy",
      "Penicillin allergies",
      "allergy to penicillin",
      "allergic to penicillin",
      "penicillin drug allergy",
      "known allergy to penicillin or sulfa",
      "penicillin intolerance",
      "penicillin  g",
      "drug allergy",
      "allergic",
      "allergic reaction",
    ])
      assert.deepEqual(await backing(pod, [term]), FOUND, term);
    for (const [term, input] of [
      ["penicillin allergy", { q: "penicillin" }],
      ["penicillin allergy", { kind: "allergy" }],
      ["penicillin allergy", { kind: "allergy", q: "penicillin" }],
      ["penicillin v", { q: "penicillin" }],
    ] as const)
      assert.deepEqual(await backing(pod, [term], input), FOUND, term);
    // The store would have looked for these words in the name.
    assert.deepEqual(
      await backing(pod, ["penicillin allergy"], { q: "penicillin allergy" }),
      NARROWED,
    );
  });

  it("a word that is only a kind's is held by any entry of it, and a condition may say an allergy", async () => {
    for (const term of ["surgery", "vaccine", "medicines", "disease"])
      assert.deepEqual(await backing(pod, [term]), FOUND, term);
    assert.deepEqual(await backing(pod, ["shellfish allergy"]), FOUND);
  });

  it("a true absence of each kind is backed by the list a model would call, of the kind or of every kind", async () => {
    for (const [term, kind] of [
      ["latex allergy", "allergy"],
      ["allergy to warfarin", "allergy"],
      ["metformin medication", "medication"],
      ["kidney disease", "condition"],
      ["heart surgery", "procedure"],
      ["tetanus vaccine", "immunization"],
    ] as const)
      for (const input of [{ kind }, { kind, limit: 500 }, { limit: 500 }])
        assert.deepEqual(
          await backing(pod, [term], input),
          { backed: true },
          `${term} ${JSON.stringify(input)}`,
        );
    for (const kind of ["condition", "medication"])
      assert.equal(
        (await backing(pod, ["latex allergy"], { kind })).backed,
        false,
      );
  });

  it("a search is compared as it was sent, spaces and all", async () => {
    for (const q of ["peanut ", " ", " peanut"])
      assert.deepEqual(await backing(pod, ["peanut"], { q }), NARROWED, q);
    assert.deepEqual(await backing(pod, ["latex"], { q: "Latex" }), {
      backed: true,
    });
  });

  it("a joined entry is found by the name of each of its records, listed or searched for", async () => {
    for (const input of [
      { limit: 500 },
      { q: "warfarin" },
      { kind: "medication", q: "warfarin" },
    ])
      assert.deepEqual(
        await backing(pod, ["warfarin medication"], input),
        FOUND,
        JSON.stringify(input),
      );
  });

  it("an entry that says no and names the thing is cited, never nothing about it", async () => {
    for (const input of [{ limit: 500 }, { q: "aspirin" }]) {
      const found = await backing(pod, ["aspirin"], input);
      assert.ok(!found.backed);
      assert.match(found.reason, /cite that entry as a fact/);
    }
    // It says nothing of an allergy.
    assert.deepEqual(await backing(pod, ["aspirin allergy"]), {
      backed: true,
    });
  });

  it("no known allergies is cited by its own entry, and no allergy is still a true absence beside it", async () => {
    const none = await podOf([
      RESOURCES[0]!,
      allergy("n1", coded(SNOMED, "716186003", "No known allergy")),
    ]);
    try {
      for (const input of [{ kind: "allergy" }, { limit: 500 }])
        assert.deepEqual(await backing(none.pod, ["allergies"], input), {
          backed: true,
        });
      const [entry] = TOOL_READS.entries(none.pod.store, {
        kind: "allergy",
      }).items;
      const checked = await checkReply(
        point({
          facts: [{ says: "…", cite: { entry: entry!.id }, field: "name" }],
        }),
        { pod: podFactsOf(none.pod.store), ran: [] },
      );
      const [fact] = checked.items[0]!.facts;
      assert.equal(fact!.verdict.ok, true);
      assert.match(heldInWords(fact!.filled!.held[0]!)[0]!, /^None known: /);
    } finally {
      await none.pod.close();
    }
  });
});
