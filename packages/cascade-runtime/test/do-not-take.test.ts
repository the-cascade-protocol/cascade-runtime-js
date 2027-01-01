import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  checkReply,
  type Pod,
  podFactsOf,
  pullFiles,
  type Session,
} from "cascade-runtime";
import { claimingImport } from "./claiming.js";
import { openWithSession, written } from "./writing.js";

// A "do not take" and a proposal, as two made-up hospitals send them (the vocabulary's runtime/lifecycle.feature, L1):
// neither is active, and two hospitals' requests for one medicine, written on two days, are still one entry. They share
// an NDC, which the matcher reads with no table.

const NDC = "http://hl7.org/fhir/sid/ndc";

/** A hospital's FHIR download of its patient and one request for aspirin. */
function pull(
  hospital: string,
  authoredOn: string,
  more: object,
  changedOn = authoredOn,
): ReadonlyMap<string, Uint8Array> {
  const base = `https://${hospital}.example.invalid/R4`;
  const resources = [
    {
      resourceType: "Patient",
      id: "p1",
      name: [{ family: "Example", given: ["Synthetic"] }],
      birthDate: "1979-02-14",
    },
    {
      resourceType: "MedicationRequest",
      id: "m1",
      meta: { lastUpdated: `${changedOn}T10:00:00Z` },
      status: "active",
      intent: "order",
      medicationCodeableConcept: {
        coding: [{ system: NDC, code: "00093-7146-56" }],
        text: "Aspirin 81 MG tablet",
      },
      subject: { reference: "Patient/p1" },
      authoredOn,
      ...more,
    },
  ];
  return pullFiles(
    {
      fhirBase: base,
      patient: "p1",
      source: hospital,
      retrievedAt: "2026-11-21T09:00:00Z",
      bundle: {
        resourceType: "Bundle",
        type: "collection",
        entry: resources.map((resource) => ({
          fullUrl: `${base}/${resource.resourceType}/${resource.id}`,
          resource,
        })),
      },
    },
    hospital,
  );
}

/** A C-CDA document whose one medication is an activity in INT mood that its entry negates. */
const NEGATED = new Map([
  [
    "original.xml",
    new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8"?>
<ClinicalDocument xmlns="urn:hl7-org:v3" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <realmCode code="US"/><typeId root="2.16.840.1.113883.1.3" extension="POCD_HD000040"/>
  <templateId root="2.16.840.1.113883.10.20.22.1.1" extension="2015-08-01"/><templateId root="2.16.840.1.113883.10.20.22.1.2" extension="2015-08-01"/>
  <id root="2.16.840.1.113883.19.5.99999.1" extension="DOC-1"/>
  <code code="34133-9" codeSystem="2.16.840.1.113883.6.1"/><title>Continuity of Care Document</title>
  <effectiveTime value="20261120090000+0000"/><confidentialityCode code="N" codeSystem="2.16.840.1.113883.5.25"/><languageCode code="en-US"/>
  <recordTarget><patientRole><id root="2.16.840.1.113883.19.5.99999.4" extension="MRN-1"/><patient><name use="L"><given>Synthetic</given><family>Example</family></name><administrativeGenderCode code="M" codeSystem="2.16.840.1.113883.5.1"/><birthTime value="19790214"/></patient></patientRole></recordTarget>
  <author><time value="20261120090000+0000"/><assignedAuthor><id root="2.16.840.1.113883.4.6" extension="1234567893"/><representedOrganization><id root="2.16.840.1.113883.4.6" extension="1234567893"/><name>Example Hospital</name></representedOrganization></assignedAuthor></author>
  <custodian><assignedCustodian><representedCustodianOrganization><id root="2.16.840.1.113883.4.6" extension="1234567893"/><name>Example Hospital</name></representedCustodianOrganization></assignedCustodian></custodian>
  <component><structuredBody><component><section>
    <templateId root="2.16.840.1.113883.10.20.22.2.1.1" extension="2014-06-09"/><code code="10160-0" codeSystem="2.16.840.1.113883.6.1"/><title>Medications</title><text><paragraph>Aspirin.</paragraph></text>
    <entry typeCode="DRIV"><substanceAdministration classCode="SBADM" moodCode="INT" negationInd="true"><templateId root="2.16.840.1.113883.10.20.22.4.16" extension="2014-06-09"/><id root="2.16.840.1.113883.19.5.99999.9" extension="M-1"/><statusCode code="active"/><effectiveTime xsi:type="IVL_TS"><low value="20261120"/></effectiveTime>
      <consumable><manufacturedProduct classCode="MANU"><templateId root="2.16.840.1.113883.10.20.22.4.23" extension="2014-06-09"/><manufacturedMaterial><code code="243670" displayName="aspirin 81 MG Oral Tablet" codeSystem="2.16.840.1.113883.6.88"/></manufacturedMaterial></manufacturedProduct></consumable></substanceAdministration></entry>
  </section></component></structuredBody></component>
</ClinicalDocument>`),
  ],
]);

/** The medication entries of a pod the files are imported in, one after the other, each matched. */
async function medications(...files: ReadonlyMap<string, Uint8Array>[]) {
  const { pod, session } = await openWithSession();
  try {
    for (const each of files) written(await claimingImport(pod, session, each));
    return {
      rows: rowsOf(pod, "all"),
      active: rowsOf(pod, "active").length,
      notToTake: rowsOf(pod, "do-not-take").length,
    };
  } finally {
    await pod.close();
  }
}

const rowsOf = (pod: Pod, status: string) =>
  pod.store
    .entries({
      kind: "medication",
      status,
      limit: 9,
      fields: ["status", "negative", "sources"],
    })
    .items.map(({ status: shown, negative, sources }) => ({
      status: shown,
      negative,
      sources,
    }));

describe("A request that a medicine not be taken, and a proposal of one, imported", () => {
  const cases = [
    ["a do not take", { doNotPerform: true }, "do-not-take", 1],
    ["a proposal", { intent: "proposal" }, "unknown", 0],
  ] as const;
  for (const [what, says, status, notToTake] of cases)
    it(`two hospitals' requests of ${what}, written on two days, are one entry that is never active, whichever came first`, async () => {
      const north = pull("north", "2026-11-01", says);
      const south = pull("south", "2026-11-20", says);
      for (const files of [
        [north, south],
        [south, north],
      ])
        assert.deepEqual(await medications(...files), {
          rows: [{ status, negative: true, sources: 2 }],
          active: 0,
          notToTake,
        });
    });

  it("a newer proposal one hospital sends hides no active order of another, whichever came first", async () => {
    const order = pull("north", "2026-11-01", {});
    const proposal = pull("south", "2026-11-20", { intent: "proposal" });
    for (const files of [
      [order, proposal],
      [proposal, order],
    ])
      assert.deepEqual(await medications(...files), {
        rows: [{ status: "active", negative: undefined, sources: 2 }],
        active: 1,
        notToTake: 0,
      });
  });

  it("of two hospitals' proposals, joined, one that turns into a do not take makes the entry one, whichever came first", async () => {
    const north = pull("north", "2026-11-01", { intent: "proposal" });
    const south = pull("south", "2026-11-20", { intent: "proposal" });
    for (const turned of [
      { doNotPerform: true },
      { doNotPerform: true, intent: "proposal" },
    ])
      for (const files of [
        [north, south],
        [south, north],
      ])
        assert.deepEqual(
          await medications(...files, pull("north", "2026-11-25", turned)),
          {
            rows: [{ status: "do-not-take", negative: true, sources: 2 }],
            active: 0,
            notToTake: 1,
          },
        );
  });

  it("a do not take in force is not hidden by another hospital's newer one on hold, whichever came first", async () => {
    const inForce = pull("north", "2026-11-01", { doNotPerform: true });
    const onHold = pull("south", "2026-11-20", {
      doNotPerform: true,
      status: "on-hold",
    });
    for (const files of [
      [inForce, onHold],
      [onHold, inForce],
    ])
      assert.deepEqual(await medications(...files), {
        rows: [{ status: "do-not-take", negative: true, sources: 2 }],
        active: 0,
        notToTake: 1,
      });
  });

  it("a C-CDA medication activity in INT mood that its entry negates is a do not take", async () => {
    assert.deepEqual(await medications(NEGATED), {
      rows: [{ status: "do-not-take", negative: true, sources: 1 }],
      active: 0,
      notToTake: 1,
    });
  });
});

// One hospital's order and another's "do not take" of one medicine (the vocabulary's runtime/currency.feature, C6h):
// whichever status the row shows, it says that one record says do not take, and the review names both records until the
// person has seen it.
describe('An order of one hospital and a "do not take" of another', () => {
  const NO = { doNotPerform: true };
  const order = pull("north", "2026-11-01", {});
  const before = pull("south", "2026-11-02", {});
  const no = pull("south", "2026-11-02", NO, "2026-11-20");

  /** The medicine's rows, the two ways a store gives them, its items in the review, and how many are listed as active. */
  const shown = (pod: Pod) => {
    const rows = pod.store.entries({ kind: "medication", limit: 9 }).items;
    for (const { ref, disagreements, status } of rows) {
      const whole = pod.store.entry(ref!)!;
      assert.deepEqual(
        [whole.disagreements, whole.status],
        [disagreements, status],
      );
    }
    return {
      rows: rows
        .map(({ status, disagreements }) => [status, disagreements])
        .sort(),
      review: pod.store
        .review()
        .filter(({ kind }) => String(kind) === "do-not-take")
        .map(({ names }) => names.length),
      active: pod.store.counts({ kind: "medication", status: "active" })[0]
        ?.entries,
    };
  };
  const medicines = (pod: Pod) =>
    pod.store
      .entries({ kind: "medication", limit: 9, include: ["members"] })
      .items.flatMap(({ members }) => members ?? []);

  /** A pod the files are imported in, one after the other, each matched. */
  const using = async (
    files: readonly ReadonlyMap<string, Uint8Array>[],
    check: (pod: Pod, session: Session) => Promise<void> | void,
  ) => {
    const { pod, session } = await openWithSession();
    try {
      for (const each of files)
        written(await claimingImport(pod, session, each));
      await check(pod, session);
    } finally {
      await pod.close();
    }
  };
  const id = () => `urn:uuid:${crypto.randomUUID()}`;
  const acknowledged = async (pod: Pod, session: Session, warning: string) =>
    session.write.judge({
      id: id(),
      verdict: "acknowledged",
      warning,
      members: medicines(pod).map(({ ref }) => ref!),
    } as never);

  const SAID = { rows: [["active", ["do-not-take"]]], review: [2], active: 1 };

  for (const [when, files] of [
    ["the order first", [order, before, no]],
    ["the do not take's hospital first", [before, order, no]],
  ] as const)
    it(`joined before the one said no, they are one active row that says a record says do not take, ${when}`, async () => {
      await using(files, (pod) => {
        assert.deepEqual(shown(pod), SAID);
        assert.deepEqual(
          medicines(pod)
            .map(({ status, negative }) => [status, negative])
            .sort(),
          [
            ["active", undefined],
            ["do-not-take", true],
          ],
        );
      });
    });

  for (const [when, files] of [
    ["the order first", [order, no]],
    ["the do not take first", [no, order]],
  ] as const)
    it(`never joined, the order's row says it too, and a person's Same changes nothing of that, ${when}`, async () => {
      await using(files, async (pod, session) => {
        assert.deepEqual(shown(pod), {
          rows: [
            ["active", ["do-not-take"]],
            ["do-not-take", undefined],
          ],
          review: [2],
          active: 1,
        });
        written(
          await session.write.judge({
            id: id(),
            verdict: "same",
            members: medicines(pod).map(({ ref }) => ref!),
          }),
        );
        assert.deepEqual(shown(pod), SAID);
      });
    });

  it("leaves the review once the person has seen it, stays on the row, and comes back when a record changes", async () => {
    await using([order, no], async (pod, session) => {
      const { refused } = (await acknowledged(
        pod,
        session,
        "no-such-word",
      )) as {
        refused?: string;
      };
      assert.ok(refused);
      written(await acknowledged(pod, session, "says-no"));
      assert.deepEqual(shown(pod).review, [2]);
      written(await acknowledged(pod, session, "do-not-take"));
      assert.deepEqual(shown(pod), { ...shown(pod), review: [], active: 1 });
      assert.deepEqual(shown(pod).rows[0], ["active", ["do-not-take"]]);
      written(
        await claimingImport(
          pod,
          session,
          pull(
            "south",
            "2026-11-02",
            { ...NO, note: [{ text: "Nor any other." }] },
            "2026-11-25",
          ),
        ),
      );
      assert.deepEqual(shown(pod).review, [2]);
    });
  });

  it("is told beside an answer that calls the medicine active", async () => {
    await using([order, no], async (pod) => {
      const [active] = pod.store.entries({
        kind: "medication",
        status: "active",
        fields: ["id"],
      }).items;
      const reply = {
        answer: "You take aspirin.",
        short: "You take aspirin.",
        items: [
          {
            n: 1,
            says: "Aspirin is an active medicine.",
            why: "It is on the list.",
            confidence: "high",
            facts: [
              { says: "active", cite: { entry: active!.id }, field: "status" },
            ],
          },
        ],
      };
      const checked = await checkReply(reply, {
        pod: podFactsOf(pod.store),
        ran: [],
      });
      assert.deepEqual(checked.errors, []);
      assert.deepEqual(checked.items[0]!.facts[0]!.filled!.disagreements, [
        "One record says do not take",
      ]);
    });
  });
});
