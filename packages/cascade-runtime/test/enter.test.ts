import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { openPod, type Pod, type Session } from "cascade-runtime";
import { APP } from "./writing.js";

// An app enters what a person says as JSON on a session (the vocabulary's runtime/writes.feature, D3): the records are
// typed by the vocabulary's own ranges, matched, and answered by reference. Each thing is reached through the
// references the call answered. The tests run in order on one pod, each leaving what the next reads.

const id = () => `urn:uuid:${crypto.randomUUID()}`;
const RXNORM = "http://www.nlm.nih.gov/research/umls/rxnorm";
const SNOMED = "http://snomed.info/sct";

interface Entered {
  records: { ref: string; version: string; entry: string }[];
}

describe("A session enters records as JSON · session.write.enter", () => {
  let pod: Pod;
  let session: Session;
  let asthma: Entered["records"][number];
  const firstId = id();

  const entry = (reference: string) =>
    pod.store.entry(pod.refs.resolve(reference)!.iri)!;
  const audits = () => pod.store.audit().items;
  const held = () =>
    JSON.stringify([pod.store.activity().items.length, pod.store.counts()]);

  before(async () => {
    pod = await openPod(undefined, { app: APP });
    session = await pod.session({ requestingPerson: pod.subject });
  });
  after(() => pod.close());

  it("enters a resolved condition with an onset year and an allergy with a coded allergen, reads each back from its list by the references answered; the same body again answers them", async () => {
    const body = {
      id: firstId,
      records: [
        {
          kind: "condition",
          fields: {
            conditionName: "Asthma",
            clinicalStatus: "resolved",
            onsetDate: "2019",
          },
        },
        {
          kind: "allergy",
          fields: {
            allergenName: "Codeine phosphate",
            allergenCode: { system: RXNORM, code: "2670" },
            onsetDate: "2019-04",
          },
        },
      ],
    };
    const answered = (await session.write.enter(body)) as Entered;
    assert.equal(answered.records.length, 2);
    asthma = answered.records[0]!;
    const conditions = pod.store.entries({
      kind: "condition",
      fields: ["onsetDate", "clinicalStatus"],
    }).items;
    assert.deepEqual(
      conditions.map(({ ref, onsetDate, clinicalStatus }) => ({
        ref,
        onsetDate,
        clinicalStatus,
      })),
      [{ ref: asthma.entry, onsetDate: "2019", clinicalStatus: "resolved" }],
    );
    const [member] = entry(asthma.entry).members;
    assert.deepEqual(
      { ref: member?.ref, version: member?.versionRef },
      { ref: asthma.ref, version: asthma.version },
    );
    const allergy = answered.records[1]!;
    assert.deepEqual(entry(allergy.entry).codes, [
      "https://ns.cascadeprotocol.org/codes/rxnorm/2670",
    ]);

    const before = held();
    const again = await session.write.enter({
      records: body.records,
      id: body.id,
    });
    assert.deepEqual(again, answered);
    assert.equal(held(), before);
    assert.deepEqual(
      audits()
        .filter(({ callId }) => callId === firstId)
        .map(({ action, outcome }) => [action, outcome]),
      [
        ["enter", "succeeded"],
        ["enter", "succeeded"],
      ],
    );
  });

  it("enters a medication for the condition it names by the reference answered, a coded reason and the moment it began", async () => {
    const answered = (await session.write.enter({
      id: id(),
      records: [
        {
          kind: "medication",
          fields: {
            drugName: "Albuterol inhaler",
            prescribedOrReported: "reportedUse",
            medicationUseStartDate: "2024-01-05T08:00:00Z",
            reasonCondition: asthma.ref,
            reasonCode: [{ system: SNOMED, code: "195967001" }],
          },
        },
      ],
    })) as Entered;
    const fields = entry(answered.records[0]!.entry).fields;
    const said = (field: string) =>
      fields.find(({ field: each }) => each.endsWith(`#${field}`))?.value;
    assert.equal(said("reasonCondition"), pod.refs.resolve(asthma.ref)!.iri);
    assert.equal(said("reasonCode"), "http://snomed.info/id/195967001");
    assert.equal(said("medicationUseStartDate"), "2024-01-05T08:00:00Z");
  });

  it("refuses what the rules refuse, and writes nothing but its audit record; a reference that names nothing is invalid", async () => {
    const asthmaFields = { conditionName: "Asthma" };
    const record = (kind: string, fields: object) => ({ kind, fields });
    const noOne = await pod.session({ requestingPerson: null });
    const table: [string, Session, object, object][] = [
      ["no record", session, { records: [] }, {}],
      [
        "a field the vocabulary does not define",
        session,
        { records: [record("condition", { diagnosisName: "Asthma" })] },
        {},
      ],
      [
        "a date that is no date",
        session,
        {
          records: [
            record("condition", { ...asthmaFields, onsetDate: "spring 2019" }),
          ],
        },
        {},
      ],
      [
        "a day that is not on the calendar",
        session,
        {
          records: [
            record("condition", { ...asthmaFields, onsetDate: "2019-02-30" }),
          ],
        },
        {},
      ],
      [
        "a number where the range is a string",
        session,
        { records: [record("condition", { conditionName: 5 })] },
        {},
      ],
      [
        "a kind the pod files nowhere",
        session,
        { records: [record("symptom", asthmaFields)] },
        {},
      ],
      [
        "a medication that does not say where it came from",
        session,
        { records: [record("medication", { drugName: "Albuterol inhaler" })] },
        {},
      ],
      [
        "a code in a system the vocabulary gives no IRI form",
        session,
        {
          records: [
            record("allergy", {
              allergenName: "Codeine",
              allergenCode: { system: "http://www.whocc.no/atc", code: "R05" },
            }),
          ],
        },
        {},
      ],
      [
        "a nested value",
        session,
        {
          records: [record("condition", { conditionName: { text: "Asthma" } })],
        },
        {},
      ],
      [
        "a version where a record is named",
        session,
        {
          records: [
            record("medication", {
              drugName: "Albuterol inhaler",
              prescribedOrReported: "reportedUse",
              reasonCondition: asthma.version,
            }),
          ],
        },
        {},
      ],
      [
        "the id of another body",
        session,
        { id: firstId, records: [record("condition", asthmaFields)] },
        {},
      ],
      [
        "a session for no one, though the body says who said it",
        noOne,
        {
          saidBy: pod.refs.of(pod.subject),
          records: [record("condition", asthmaFields)],
        },
        {},
      ],
      [
        "a key it does not take",
        session,
        { records: [record("condition", asthmaFields)], pod: "mine" },
        {},
      ],
      [
        "a reference that names nothing",
        session,
        {
          records: [
            record("medication", {
              drugName: "Albuterol inhaler",
              prescribedOrReported: "reportedUse",
              reasonCondition: "condition@r:000000000000",
            }),
          ],
        },
        { invalid: ["condition@r:000000000000"] },
      ],
    ];
    for (const [why, on, body, invalid] of table) {
      const call = { id: id(), ...body };
      const before = held();
      const calls = audits().length;
      const answered = (await on.write.enter(call as never)) as Record<
        string,
        unknown
      >;
      assert.equal(answered["written"], false, why);
      assert.equal(
        "invalid" in invalid
          ? answered["invalid"] !== undefined
          : answered["refused"] !== undefined,
        true,
        `${why}: ${JSON.stringify(answered)}`,
      );
      if ("invalid" in invalid)
        assert.deepEqual(answered["invalid"], invalid.invalid, why);
      assert.equal(held(), before, why);
      assert.equal(audits().length, calls + 1, why);
      assert.equal(audits()[0]?.outcome, "refused", why);
    }
  });
});
