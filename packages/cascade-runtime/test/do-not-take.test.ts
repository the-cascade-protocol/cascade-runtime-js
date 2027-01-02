import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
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
  beside: readonly object[] = [],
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
    ...(beside as readonly { resourceType: string; id: string }[]),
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
      assert.deepEqual(
        checked.items[0]!.facts[0]!.filled!.disagreementsInWords,
        ["One record says do not take"],
      );
    });
  });
});

// A medicine the records do not settle (the vocabulary's runtime/currency.feature, C6e and C6h): it stays among what the
// person takes now, says what was found, and the review asks once, until a source says something new.
describe("A medicine the records do not settle", () => {
  const order = pull("north", "2026-06-01", {});
  const stopped = (
    authoredOn: string,
    more: object = {},
    changedOn = "2026-11-02",
  ) => pull("south", authoredOn, { status: "stopped", ...more }, changedOn);
  const list = (more: object = {}, changedOn = "2026-06-01") =>
    pull(
      "south",
      "2026-06-01",
      {
        resourceType: "MedicationStatement",
        status: "unknown",
        intent: undefined,
        authoredOn: undefined,
        effectivePeriod: { start: "2026-06-01" },
        ...more,
      },
      changedOn,
    );

  const shown = (pod: Pod) => {
    const listed = (asked: object) =>
      pod.store.entries({ kind: "medication", limit: 9, ...asked }).items;
    const [row, ...others] = listed({});
    assert.deepEqual(others, []);
    const active = listed({ status: "active" }).length;
    assert.equal(listed({ status: [null, "Active"] }).length, active);
    assert.equal(listed({ notStatus: "active" }).length, 1 - active);
    assert.equal(
      pod.store.counts({ kind: "medication", status: "active" })[0]?.entries ??
        0,
      active,
    );
    return {
      status: row!.status,
      says: row!.disagreements,
      now: active === 1,
      asked: pod.store
        .review()
        .filter(({ kind }) =>
          ["one-stopped", "one-not-taken", "no-stop-date"].includes(
            String(kind),
          ),
        )
        .map(({ kind, names }) => [kind, names.length]),
    };
  };
  const using = async (
    files: readonly ReadonlyMap<string, Uint8Array>[],
    check: (
      pod: Pod,
      bring: (file: ReadonlyMap<string, Uint8Array>) => Promise<void>,
      answer: (
        verdict: "taking" | "stoppedTaking" | "notSureIfTaking",
        more?: {
          /** How many of the records, or the status of the one row that is answered, as an app that shows that row alone does. */
          readonly of?: number | string;
          readonly saidAt?: string;
        },
      ) => Promise<void>,
    ) => Promise<void> | void,
  ) => {
    const { pod, session } = await openWithSession();
    const bring = async (file: ReadonlyMap<string, Uint8Array>) => {
      written(await claimingImport(pod, session, file));
    };
    try {
      for (const each of files) await bring(each);
      await check(pod, bring, async (verdict, { of, saidAt } = {}) => {
        const members = pod.store
          .entries({ kind: "medication", limit: 9, include: ["members"] })
          .items.filter(({ status }) => typeof of !== "string" || status === of)
          .flatMap((row) => row.members ?? [])
          .map(({ ref }) => ref!)
          .slice(0, typeof of === "string" ? undefined : of);
        written(
          await session.write.judge({
            id: `urn:uuid:${crypto.randomUUID()}`,
            verdict,
            members,
            ...(saidAt === undefined ? {} : { saidAt }),
          } as never),
        );
      });
    } finally {
      await pod.close();
    }
  };

  const ASKED = {
    status: "active",
    says: ["one-stopped"],
    now: true,
    asked: [["one-stopped", 2]],
  };
  for (const turned of [false, true])
    it(`one hospital prescribes and another stopped it: it is active, and the person is asked once${turned ? ", the other way round" : ""}`, async () => {
      const files = [order, stopped("2026-06-10")];
      await using(
        turned ? files.reverse() : files,
        async (pod, bring, answer) => {
          assert.deepEqual(shown(pod), ASKED);
          await answer("stoppedTaking");
          assert.deepEqual(shown(pod), { ...ASKED, asked: [], now: false });
          await bring(
            stopped(
              "2026-06-10",
              { note: [{ text: "Said again." }] },
              "2026-11-20",
            ),
          );
          assert.deepEqual(shown(pod), { ...ASKED, asked: [], now: false });
          await bring(pull("north", "2026-11-25", {}));
          assert.equal(shown(pod).now, true, "prescribed anew");
        },
      );
    });

  // An answer given in another pod, put in with the day it was given (writes.feature, D1a; C6h).
  const AUGUST = { saidAt: "2026-08-01T09:00:00Z" };
  const OPEN = {
    status: "unknown",
    says: ["no-stop-date"],
    now: true,
    asked: [["no-stop-date", 1]],
  };
  const again = { effectivePeriod: { start: "2026-10-01" } };
  for (const turned of [false, true]) {
    const way = turned ? ", the other way round" : "";
    const inOrder = <T>(files: T[]) => (turned ? files.reverse() : files);

    it(`an answer put in with its day takes a medicine off the list, and what its source says later brings it back${way}`, async () => {
      const early = stopped("2026-06-10", {}, "2026-06-10");
      await using(inOrder([order, early]), async (pod, bring, answer) => {
        assert.deepEqual(shown(pod), ASKED);
        await answer("stoppedTaking", AUGUST);
        assert.deepEqual(shown(pod), { ...ASKED, asked: [], now: false });
        // The same again, in a file of a later day, is nothing new.
        await bring(stopped("2026-06-10", {}, "2026-09-01"));
        assert.deepEqual(shown(pod), { ...ASKED, asked: [], now: false });
        await bring(
          pull("north", "2026-06-01", { note: [{ text: "x" }] }, "2026-10-01"),
        );
        assert.deepEqual(shown(pod), ASKED);
      });
      await using([list()], async (pod, bring, answer) => {
        await answer("stoppedTaking", AUGUST);
        assert.deepEqual(shown(pod), { ...OPEN, asked: [], now: false });
        await bring(list(again, "2026-10-01"));
        assert.deepEqual(shown(pod), OPEN);
      });
    });

    it(`an answer put in with its day, after a file of a later day that says something new, leaves the medicine listed and asked about${way}`, async () => {
      const newer = pull(
        "north",
        "2026-06-01",
        { note: [{ text: "x" }] },
        "2026-10-01",
      );
      const early = stopped("2026-06-10", {}, "2026-06-10");
      await using(
        [...inOrder([order, newer]), early],
        async (pod, _, answer) => {
          await answer("stoppedTaking", AUGUST);
          assert.deepEqual(shown(pod), ASKED);
        },
      );
      const files = [list(), list(again, "2026-10-01")];
      await using(inOrder(files), async (pod, _, answer) => {
        await answer("stoppedTaking", AUGUST);
        assert.deepEqual(shown(pod), OPEN);
        // Nor does one of an unknown day settle it; one given now does.
        await answer("stoppedTaking", { saidAt: "unknown" });
        assert.deepEqual(shown(pod), OPEN);
        await answer("stoppedTaking");
        assert.deepEqual(shown(pod), { ...OPEN, asked: [], now: false });
      });
    });
  }

  // Another hospital's list, which gives no day of the one it stopped (M15), and a medicine taken now.
  const ofNow = {
    resourceType: "MedicationRequest",
    id: "m2",
    status: "active",
    intent: "order",
    medicationCodeableConcept: {
      coding: [{ system: NDC, code: "00093-0058-01" }],
      text: "Another medicine",
    },
    subject: { reference: "Patient/p1" },
    authoredOn: "2026-11-01",
  };
  const stoppedOnNoDay = (beside: readonly object[], changedOn?: string) =>
    pull(
      "south",
      "2026-11-02",
      { status: "stopped", authoredOn: undefined },
      changedOn,
      beside,
    );
  const ofBoth = (pod: Pod) => ({
    rows: pod.store
      .entries({ kind: "medication", fields: ["status"], limit: 9 })
      .items.filter(({ name }) => name?.startsWith("Aspirin"))
      .map(({ status, disagreements }) => [status, disagreements ?? []])
      .sort(),
    now: pod.store
      .entries({ kind: "medication", status: "active", limit: 9 })
      .items.filter(({ name }) => name?.startsWith("Aspirin")).length,
    asked: pod.store
      .review()
      .filter(({ kind }) => kind === "one-stopped")
      .map(({ names }) => names.length),
  });

  for (const turned of [false, true])
    it(`one that another hospital stopped, in a row of its own, says so on the active row, and one answer covers both${turned ? ", the other way round" : ""}`, async () => {
      const files = [order, stoppedOnNoDay([ofNow])];
      await using(
        turned ? files.reverse() : files,
        async (pod, bring, answer) => {
          const rows = [
            ["active", ["one-stopped"]],
            ["stopped", []],
          ];
          assert.deepEqual(ofBoth(pod), { rows, now: 1, asked: [2] });
          await answer("stoppedTaking", { of: "active" });
          assert.deepEqual(ofBoth(pod), { rows, now: 0, asked: [] });
          await bring(stoppedOnNoDay([ofNow], "2026-12-20"));
          assert.deepEqual(ofBoth(pod), { rows, now: 0, asked: [] });
        },
      );
    });

  it("one stopped on no day, alone in its file, may be years old, and marks no other row", async () => {
    await using([order, stoppedOnNoDay([])], (pod) => {
      assert.deepEqual(ofBoth(pod), {
        rows: [
          ["active", []],
          ["stopped", []],
        ],
        now: 1,
        asked: [],
      });
    });
  });

  // A hospital's list of an antibiotic that runs until the 8th, which says "unknown" of its status (C6h). The list is read on a day.
  const endingOn = (end: string, day = "2026-12-28") =>
    list({ effectivePeriod: { start: "2026-12-28", end } }, day);
  const onDay = (day: number, hour = 12) =>
    mock.timers.setTime(new Date(2027, 0, day, hour).getTime());
  const LISTED = {
    status: "unknown",
    says: ["status-not-known"],
    now: true,
    asked: [],
  };
  const GONE = { status: "unknown", says: undefined, now: false, asked: [] };
  const withDays = async (run: () => Promise<void>) => {
    mock.timers.enable({
      apis: ["Date"],
      now: new Date(2027, 0, 2, 12).getTime(),
    });
    try {
      await run();
    } finally {
      mock.timers.reset();
    }
  };

  it("one whose status is not known is listed until the day its use ends is past, by the day the person looks, and nothing is asked", async () => {
    await withDays(async () => {
      await using([endingOn("2027-01-08")], (pod) => {
        assert.deepEqual(shown(pod), LISTED);
        const taken = () =>
          pod.store.medicationHistory()[0]!.listedAsTaken === true;
        assert.equal(taken(), true);
        onDay(8, 23);
        assert.deepEqual(shown(pod), LISTED);
        onDay(9, 0);
        assert.deepEqual(shown(pod), GONE);
        assert.equal(taken(), false);
      });
      await using([endingOn("2027-01")], (pod) => {
        onDay(31);
        assert.deepEqual(shown(pod), LISTED);
        onDay(32);
        assert.deepEqual(shown(pod), GONE);
      });
    });
  });

  for (const turned of [false, true])
    it(`one that another hospital stopped says so until that day is past, and an answer takes it off the list${turned ? ", the other way round" : ""}`, async () => {
      const files = [
        endingOn("2027-01-08"),
        pull("north", "2026-12-30", { status: "stopped" }),
      ];
      await withDays(() =>
        using(turned ? files.reverse() : files, async (pod, bring, answer) => {
          const BOTH = {
            status: "stopped",
            says: ["one-stopped", "status-not-known"],
            now: true,
            asked: [["one-stopped", 2]],
          };
          assert.deepEqual(shown(pod), BOTH);
          onDay(9);
          assert.deepEqual(shown(pod), {
            ...GONE,
            status: "stopped",
          });
          onDay(3);
          await answer("stoppedTaking");
          assert.deepEqual(shown(pod), { ...BOTH, now: false, asked: [] });
          // Its list is the newer record now.
          await bring(endingOn("2027-01-20", "2027-01-02"));
          assert.deepEqual(shown(pod), { ...BOTH, status: "unknown" });
        }),
      );
    });

  // What a list of what is taken now has, and what the person is asked.
  const nowAndAsked = (pod: Pod) => ({
    now: ofBoth(pod).now > 0,
    asked: pod.store
      .review()
      .filter(({ kind }) =>
        ["one-stopped", "one-not-taken", "no-stop-date"].includes(String(kind)),
      ).length,
  });
  const course = (hospital: string, day: string, end: string, more = {}) =>
    pull(
      hospital,
      day,
      {
        resourceType: "MedicationStatement",
        status: "unknown",
        intent: undefined,
        authoredOn: undefined,
        effectivePeriod: { start: day, end },
        ...more,
      },
      day,
    );

  for (const [what, files] of [
    [
      "one hospital prescribes and another stopped it",
      [order, stoppedOnNoDay([ofNow])],
    ],
    [
      "one hospital prescribes and another stopped it on a known day",
      [order, stopped("2026-06-10", {}, "2026-06-10")],
    ],
  ] as const)
    it(`where ${what}, a new course after "stopped taking" is listed and asked about until its end is past, and each only once`, async () => {
      await withDays(() =>
        using(files, async (pod, bring, answer) => {
          await answer("stoppedTaking");
          assert.deepEqual(nowAndAsked(pod), { now: false, asked: 0 });
          await bring(course("west", "2026-12-30", "2027-01-20"));
          assert.deepEqual(nowAndAsked(pod), { now: true, asked: 1 });
          onDay(21);
          assert.deepEqual(nowAndAsked(pod), { now: false, asked: 0 });
          onDay(3);
          await answer("stoppedTaking");
          assert.deepEqual(nowAndAsked(pod), { now: false, asked: 0 });
          // Its next course begins on the 10th; one that is past says nothing more.
          await bring(course("west", "2027-01-10", "2027-01-30"));
          assert.deepEqual(nowAndAsked(pod), { now: false, asked: 0 });
          onDay(10);
          assert.deepEqual(nowAndAsked(pod), { now: true, asked: 1 });
          onDay(3);
          await bring(course("west", "2026-12-01", "2027-01-02"));
          onDay(4);
          assert.deepEqual(nowAndAsked(pod), { now: false, asked: 0 });
        }),
      );
    });

  it("a report whose use is still to begin is listed from that day until its end is past", async () => {
    await withDays(() =>
      using([course("west", "2027-01-05", "2027-01-08")], (pod) => {
        assert.deepEqual(shown(pod), GONE);
        onDay(5, 0);
        assert.deepEqual(shown(pod), LISTED);
        onDay(9, 0);
        assert.deepEqual(shown(pod), GONE);
      }),
    );
  });

  it("the stops that a hospital's renewals leave behind mark nothing, nor one before a prescription that ran its course, and a newer stop of another hospital does", async () => {
    const older = (id: string, more: object = {}) => ({
      ...ofNow,
      id,
      status: "stopped",
      medicationCodeableConcept: {
        coding: [{ system: NDC, code: "00093-7146-56" }],
        text: "Aspirin 81 MG tablet",
      },
      authoredOn: undefined,
      ...more,
    });
    const words = (pod: Pod) =>
      ofBoth(pod).rows.flatMap(([, disagreements]) => disagreements);
    const renewed = pull(
      "south",
      "2026-11-02",
      { authoredOn: undefined },
      "2026-11-02",
      [older("m2"), older("m3"), older("m4")],
    );
    await using([renewed], (pod) => {
      assert.deepEqual([words(pod), ofBoth(pod).asked], [[], []]);
    });
    await using(
      [renewed, pull("north", "2026-12-20", { status: "stopped" })],
      (pod) => {
        assert.deepEqual(
          [words(pod), ofBoth(pod).asked],
          [["one-stopped"], [2]],
        );
      },
    );
    const undatedList = pull("north", "2026-06-01", {
      resourceType: "MedicationStatement",
      intent: undefined,
      authoredOn: undefined,
    });
    for (const [last, expected] of [
      ["completed", []],
      ["stopped", ["one-stopped"]],
    ] as const)
      await using(
        [
          undatedList,
          pull("south", "2026-11-02", { status: last }, "2026-11-02", [
            older("m2", { authoredOn: "2024-11-02" }),
            older("m3", { authoredOn: "2025-11-02" }),
          ]),
        ],
        (pod) => {
          assert.deepEqual(words(pod), expected, last);
          assert.deepEqual(
            ofBoth(pod).asked,
            expected.map(() => 2),
          );
        },
      );
  });

  for (const turned of [false, true])
    it(`an answer put in with its day does not stand for a medicine given in two states, both of an earlier day${turned ? ", the other way round" : ""}`, async () => {
      const files = [
        order,
        stopped("2026-06-10", {}, "2026-06-10"),
        pull("north", "2026-06-01", { note: [{ text: "x" }] }, "2026-07-01"),
      ];
      await using(turned ? files.reverse() : files, async (pod, _, answer) => {
        await answer("stoppedTaking", AUGUST);
        assert.deepEqual(shown(pod), ASKED);
      });
      await using([list()], async (pod, _, answer) => {
        const answers = [
          ["stoppedTaking", AUGUST],
          ["taking", { saidAt: "unknown" }],
        ] as const;
        for (const [verdict, more] of turned ? [...answers].reverse() : answers)
          await answer(verdict, more);
        // No one knows whether they said the other since.
        assert.deepEqual(shown(pod), OPEN);
        await answer("stoppedTaking");
        assert.deepEqual(shown(pod), { ...OPEN, asked: [], now: false });
      });
    });

  it("an answer put in with its day stands for no list without a date, which may be news", async () => {
    const file = (start: string) => {
      const base = "https://south.example.invalid/R4";
      const resource = {
        resourceType: "MedicationStatement",
        id: "m1",
        status: "unknown",
        medicationCodeableConcept: { text: "Aspirin 81 MG tablet" },
        subject: { reference: `${base}/Patient/p1` },
        effectivePeriod: { start },
      };
      const bundle = {
        resourceType: "Bundle",
        type: "collection",
        entry: [{ fullUrl: `${base}/MedicationStatement/m1`, resource }],
      };
      return new Map([
        ["original.json", new TextEncoder().encode(JSON.stringify(bundle))],
      ]);
    };
    const one = file("2026-06-01");
    const other = file("2026-10-01");
    await using([one], async (pod, _, answer) => {
      await answer("stoppedTaking", AUGUST);
      assert.deepEqual(shown(pod), OPEN);
    });
    await using([other, one], async (pod, _, answer) => {
      await answer("stoppedTaking", AUGUST);
      assert.deepEqual(shown(pod), OPEN);
    });
    // Beside a list with a date the one with none is not the current state, and may still be news.
    const dated = list({
      medicationCodeableConcept: { text: "Aspirin 81 MG tablet" },
    });
    await using([dated], async (pod, bring, answer) => {
      await answer("stoppedTaking", AUGUST);
      assert.deepEqual(shown(pod), { ...OPEN, asked: [], now: false });
      await bring(other);
      assert.deepEqual(shown(pod), OPEN);
    });
  });

  it("one stopped before the active one was written is not marked, though its record changed since", async () => {
    await using(
      [pull("south", "2026-05-20", {}), order, stopped("2026-05-20")],
      (pod) => {
        assert.deepEqual(shown(pod), {
          status: "active",
          says: undefined,
          now: true,
          asked: [],
        });
      },
    );
  });

  it("a list with a start and no stop reads unknown, is among what is taken now, and leaves it by the person's answer", async () => {
    await using([list()], async (pod, bring, answer) => {
      const open = {
        status: "unknown",
        says: ["no-stop-date"],
        now: true,
        asked: [["no-stop-date", 1]],
      };
      assert.deepEqual(shown(pod), open);
      await answer("taking");
      assert.deepEqual(shown(pod), { ...open, asked: [] });
      await answer("stoppedTaking");
      assert.deepEqual(shown(pod), { ...open, asked: [], now: false });
      await bring(list({}, "2026-11-20"));
      assert.deepEqual(shown(pod), { ...open, asked: [], now: false });
      await bring(list({ note: [{ text: "Still listed." }] }, "2026-11-22"));
      assert.deepEqual(shown(pod), open, "its source says more of it");
    });
  });

  for (const [what, more] of [
    [
      "another strength",
      {
        medicationCodeableConcept: {
          coding: [{ system: NDC, code: "00000-0325-01" }],
          text: "Aspirin 325 MG tablet",
        },
      },
    ],
    ["that it ended", { effectivePeriod: { end: "2026-11-10" } }],
  ] as const)
    it(`a list that says ${what}, and then the same as before, is asked about again`, async () => {
      await using([list()], async (pod, bring, answer) => {
        await answer("stoppedTaking");
        await bring(list(more, "2026-11-20"));
        await bring(list({}, "2026-11-22"));
        const { now, asked } = shown(pod);
        assert.deepEqual([now, asked], [true, [["no-stop-date", 1]]]);
      });
    });

  it("a prescription that was not in the question stays listed when the list that says not taken comes again", async () => {
    await using(
      [since2018({}, "2026-05-20"), notTaken({}, "2026-08-01")],
      async (pod, bring, answer) => {
        await bring(pull("north", "2026-09-07", {}, "2026-09-07"));
        await answer("stoppedTaking", { of: "unknown" });
        assert.equal(besides(pod).now, 1);
        await bring(notTaken({}, "2026-11-20"));
        assert.equal(besides(pod).now, 2);
        assert.deepEqual(besides(pod).asked, [3]);
      },
    );
  });

  const CALM = { status: "active", says: undefined, now: true, asked: [] };
  const OFF = { status: "stopped", says: undefined, now: false, asked: [] };
  /** A hospital's list of what is taken, on a day. */
  const says = (
    hospital: string,
    status: string,
    day: string,
    period: object = { start: "2018-02-01" },
  ) =>
    pull(
      hospital,
      day,
      {
        resourceType: "MedicationStatement",
        status,
        intent: undefined,
        authoredOn: undefined,
        dateAsserted: day,
        effectivePeriod: period,
      },
      day,
    );
  const north = says("north", "active", "2026-12-01");
  const ends = { start: "2018-02-01", end: "2026-12-10" };
  for (const turned of [false, true])
    for (const [what, other, expected] of [
      ["stopped it since", says("south", "stopped", "2026-12-10"), ASKED],
      [
        "stopped it since, on a day it gives",
        says("south", "stopped", "2026-12-10", ends),
        ASKED,
      ],
      ["has it on hold since", says("south", "on-hold", "2026-12-10"), ASKED],
      [
        "says that its course ran out",
        says("south", "completed", "2026-12-10", ends),
        OFF,
      ],
      [
        "had stopped it before",
        says("south", "stopped", "2026-11-10", {
          start: "2018-02-01",
          end: "2026-11-10",
        }),
        CALM,
      ],
      [
        "does not have it",
        pull("south", "2026-12-10", {
          medicationCodeableConcept: { text: "Something else 5 MG tablet" },
          status: "completed",
        }),
        undefined,
      ],
    ] as const)
      it(`one hospital's list says it is taken, and another ${what}: ${expected === ASKED ? "it stays listed, marked and asked about once" : expected === OFF ? "it leaves the list" : "nothing is asked"}${turned ? ", the other way round" : ""}`, async () => {
        await using(
          turned ? [other, north] : [north, other],
          async (pod, bring, answer) => {
            if (expected === undefined) {
              const { items } = pod.store.entries({
                kind: "medication",
                status: "active",
                limit: 9,
                fields: ["status", "disagreements"],
              });
              assert.deepEqual(
                items.map((row) => [row.status, row.disagreements]),
                [["active", undefined]],
              );
              return;
            }
            assert.deepEqual(shown(pod), expected);
            if (expected !== ASKED) return;
            await answer("stoppedTaking");
            const off = { ...ASKED, asked: [], now: false };
            assert.deepEqual(shown(pod), off);
            // The same facts in the next month's downloads.
            await bring(other);
            assert.deepEqual(shown(pod), off);
            await bring(north);
            assert.deepEqual(shown(pod), off);
          },
        );
      });

  it("a hospital that stops what it had on its own list takes it off in silence", async () => {
    await using([north, says("north", "stopped", "2026-12-10")], (pod) => {
      assert.deepEqual(shown(pod), OFF);
    });
  });
  const ended = (end: string, changedOn: string) =>
    pull(
      "north",
      "2026-06-01",
      {
        resourceType: "MedicationStatement",
        status: "completed",
        intent: undefined,
        authoredOn: undefined,
        effectivePeriod: { start: "2018-02-01", end },
      },
      changedOn,
    );
  for (const turned of [false, true])
    for (const [said, expected] of [
      ["2026-06-01", CALM],
      [
        undefined,
        { ...CALM, says: ["one-stopped"], asked: [["one-stopped", 2]] },
      ],
    ] as const)
      it(`a list that says it is taken, ${said === undefined ? "and not on which day it was said, stays listed and is asked about beside" : "said since, is not put aside by"} a newer file's course that ended years before${turned ? ", the other way round" : ""}`, async () => {
        const files = [
          list({
            status: "active",
            effectivePeriod: { start: "2018-02-01" },
            ...(said === undefined ? {} : { dateAsserted: said }),
          }),
          ended("2019-03-15", "2026-11-02"),
        ];
        await using(turned ? files.reverse() : files, (pod) => {
          assert.deepEqual(shown(pod), expected);
        });
      });

  it("a list of June that gives a start in 2018 and no end keeps it listed, and asked about, beside a newer file's course that ended years before", async () => {
    const files = [
      list({ effectivePeriod: { start: "2018-02-01" } }),
      ended("2019-03-15", "2026-11-02"),
    ];
    await using(files, (pod) => {
      assert.deepEqual(shown(pod), {
        status: "unknown",
        says: ["one-stopped", "no-stop-date"],
        now: true,
        asked: [["one-stopped", 2]],
      });
    });
  });

  /** A hospital's list that says the person is not taking it, which the matcher joins with no record that says they do. */
  const notTaken = (more: object = {}, changedOn = "2026-11-02") =>
    list(
      { status: "not-taken", effectivePeriod: undefined, ...more },
      changedOn,
    );
  const medicinesOf = (pod: Pod) =>
    pod.store
      .entries({
        kind: "medication",
        limit: 9,
        status: "all",
        include: ["members"],
      })
      .items.flatMap((row) => row.members ?? [])
      .map(({ ref }) => ref!);
  const besides = (pod: Pod) => {
    const now = pod.store.entries({ kind: "medication", status: "active" });
    return {
      rows: pod.store
        .entries({ kind: "medication", limit: 9, status: "all" })
        .items.map(({ status, disagreements }) => [status, disagreements])
        .sort(),
      now: now.items.length,
      asked: pod.store
        .review()
        .filter(({ kind }) => String(kind) === "one-not-taken")
        .map(({ names }) => names.length),
    };
  };
  for (const turned of [false, true])
    it(`one hospital prescribes and a newer list says it is not taken: it is marked and asked about once${turned ? ", the other way round" : ""}`, async () => {
      const files = [order, notTaken()];
      await using(
        turned ? files.reverse() : files,
        async (pod, bring, answer) => {
          const open = {
            rows: [
              ["active", ["one-not-taken"]],
              ["not-taken", undefined],
            ],
            now: 1,
            asked: [2],
          };
          assert.deepEqual(besides(pod), open);
          await answer("stoppedTaking");
          assert.deepEqual(besides(pod), { ...open, now: 0, asked: [] });
          await bring(notTaken({ id: "m9" }, "2026-11-20"));
          assert.deepEqual(besides(pod).now, 0, "the same, under a new id");
          assert.deepEqual(besides(pod).asked, []);
          await bring(
            notTaken(
              { id: "m9", effectivePeriod: { start: "2026-11-21" } },
              "2026-11-21",
            ),
          );
          assert.deepEqual(besides(pod).now, 0, "it says what they said");
          assert.deepEqual(besides(pod).asked, []);
          await answer("taking");
          assert.deepEqual(besides(pod).asked, []);
          await bring(
            notTaken(
              { id: "m9", effectivePeriod: { start: "2026-11-22" } },
              "2026-11-22",
            ),
          );
          assert.deepEqual(besides(pod).now, 1, "something new");
          assert.deepEqual(besides(pod).asked, [3]);
        },
      );
    });

  /** A hospital's list that the medicine is taken, asserted on a day, which is also when its file was made. */
  const taken = (day: string, more: object = {}) =>
    pull(
      "north",
      "2026-06-01",
      {
        resourceType: "MedicationStatement",
        status: "active",
        intent: undefined,
        authoredOn: undefined,
        effectivePeriod: { start: "2018-02-01" },
        dateAsserted: day,
        ...more,
      },
      day,
    );
  for (const [turned, verdict] of [
    [false, "stoppedTaking"],
    [true, "taking"],
  ] as const)
    it(`what a person answered (${verdict}) holds while either hospital only gives its list again on a later day${turned ? ", the other way round" : ""}`, async () => {
      const files = [
        taken("2026-10-10"),
        notTaken({ dateAsserted: "2026-10-20" }),
      ];
      await using(
        turned ? files.reverse() : files,
        async (pod, bring, answer) => {
          assert.deepEqual(besides(pod).asked, [2]);
          await answer(verdict);
          const answered = [verdict === "taking" ? 1 : 0, []];
          const reads = () => [besides(pod).now, besides(pod).asked];
          assert.deepEqual(reads(), answered);
          await bring(notTaken({ dateAsserted: "2026-11-20" }, "2026-11-20"));
          assert.deepEqual(reads(), answered, "the one that says not taken");
          await bring(taken("2026-12-10"));
          assert.deepEqual(reads(), answered, "the one that says it is");
          await bring(taken("2026-12-11", { id: "m9" }));
          assert.deepEqual(reads(), answered, "that one under a new id");
          await bring(
            taken("2026-12-20", {
              effectivePeriod: { start: "2026-12-15" },
            }),
          );
          assert.equal(besides(pod).now, 1, "it began again");
        },
      );
    });

  it("what a person answered holds where the list that it is taken gives no start and only comes again", async () => {
    const use = { effectivePeriod: undefined };
    await using(
      [taken("2026-10-10", use), notTaken({ dateAsserted: "2026-10-20" })],
      async (pod, bring, answer) => {
        await answer("stoppedTaking");
        await bring(taken("2026-12-10", use));
        assert.deepEqual([besides(pod).now, besides(pod).asked], [0, []]);
        assert.deepEqual(besides(pod).rows[0], ["active", ["one-not-taken"]]);
        await bring(
          taken("2026-12-20", { effectivePeriod: { start: "2026-12-15" } }),
        );
        assert.deepEqual([besides(pod).now, besides(pod).asked], [1, []]);
      },
    );
  });

  // Each of the files of one or two hospitals: its source and its records.
  const use = {
    resourceType: "MedicationStatement",
    intent: undefined,
    authoredOn: undefined,
  };
  const open = {
    ...use,
    status: "unknown",
    effectivePeriod: { start: "2018-02-01" },
  };
  const no = { ...use, id: "n", status: "not-taken" };
  const noDay = { authoredOn: undefined };
  const noStart = { ...use, status: "active" };
  const FILES: Readonly<
    Record<string, readonly (readonly [source: string, record: object])[]>
  > = {
    "a prescription and a list": [
      ["north", {}],
      ["south", no],
    ],
    "a prescription with no day and a list": [
      ["north", noDay],
      ["south", no],
    ],
    "a prescription with no day and a list with none": [
      ["north", noDay],
      ["south", { ...no, dateAsserted: undefined }],
    ],
    "a use with no start and a list": [
      ["north", noStart],
      ["south", no],
    ],
    "an open use, a prescription and a list": [
      ["north", open],
      ["north", { id: "r" }],
      ["south", no],
    ],
    "an open use and a stopped prescription": [
      ["north", open],
      ["south", { id: "r", status: "stopped" }],
    ],
  };
  for (const [what, files] of Object.entries(FILES))
    for (const [verdict, row] of [
      ["stoppedTaking", true],
      ["taking", true],
      ...(/ no /.test(what) ? ([["stoppedTaking", false]] as const) : []),
    ] as const)
      it(`${what}: after "${verdict}" over ${row ? "one row" : "the whole item"}, ten more imports of the same ask at most once more, and the last five nothing`, async () => {
        const { pod, session } = await openWithSession();
        try {
          const asked: number[] = [];
          for (let time = 0; time <= 10; time++) {
            const day = `2026-11-${String(10 + time)}`;
            // Under new ids in every other import, on a later day in each.
            const renamed = time % 2 === 1 ? `v${String(time)}` : "";
            let here = 0;
            for (const [source, record] of files) {
              const { id = "m" } = record as { id?: string };
              written(
                await claimingImport(
                  pod,
                  session,
                  pull(
                    source,
                    "2026-06-01",
                    {
                      ...("status" in record && record.status === "not-taken"
                        ? { dateAsserted: day }
                        : {}),
                      ...record,
                      id: `${id}${renamed}`,
                    },
                    day,
                  ),
                ),
              );
              const item = pod.store
                .review()
                .find(({ kind }) =>
                  ["one-stopped", "one-not-taken", "no-stop-date"].includes(
                    String(kind),
                  ),
                );
              if (item === undefined) continue;
              here++;
              const names = item.names.map(({ iri }) => iri);
              const shown = pod.store
                .entries({
                  kind: "medication",
                  status: "active",
                  limit: 50,
                  include: ["members"],
                })
                .items.map((each) =>
                  (each.members ?? []).map(({ record: iri }) => iri),
                )
                .find((of) => of.some((iri) => names.includes(iri)));
              written(
                await session.write.judge({
                  id: `urn:uuid:${crypto.randomUUID()}`,
                  verdict,
                  members: row ? shown! : names,
                } as never),
              );
            }
            asked.push(here);
          }
          // The first import may ask as each of its files comes.
          const since = asked.slice(1).reduce((all, each) => all + each, 0);
          assert.ok(asked[0]! > 0 && since <= 1, asked.join(""));
          assert.deepEqual(asked.slice(-5), [0, 0, 0, 0, 0]);
        } finally {
          await pod.close();
        }
      });

  it("a list that says it is not taken, older than the prescription, marks nothing", async () => {
    await using([notTaken({}, "2026-05-02"), order], (pod) => {
      assert.deepEqual(besides(pod), {
        rows: [
          ["active", undefined],
          ["not-taken", undefined],
        ],
        now: 1,
        asked: [],
      });
    });
  });

  /** Another hospital's list, which gives the medicine since 2018 and no end, and never joins the prescription here. */
  const since2018 = (more: object = {}, changedOn = "2026-06-05") =>
    pull(
      "east",
      "2026-06-05",
      {
        resourceType: "MedicationStatement",
        status: "unknown",
        intent: undefined,
        authoredOn: undefined,
        effectivePeriod: { start: "2018-02-01" },
        ...more,
      },
      changedOn,
    );
  for (const [turned, answered] of [
    [false, "active"],
    [true, "unknown"],
  ] as const)
    it(`a prescription and another hospital's list, in two entries, beside one list that says it is not taken: one question, which an answer over the ${answered} one alone settles${turned ? ", the other way round" : ""}`, async () => {
      const files = [order, since2018(), notTaken()];
      await using(
        turned ? files.reverse() : files,
        async (pod, bring, answer) => {
          const rows = besides(pod).rows;
          assert.deepEqual(besides(pod), { rows, now: 2, asked: [3] });
          await answer("stoppedTaking", { of: answered });
          assert.deepEqual(besides(pod), { rows, now: 0, asked: [] });
          await bring(
            notTaken({ note: [{ text: "Asked again." }] }, "2026-11-20"),
          );
          assert.deepEqual(
            besides(pod),
            { rows, now: 2, asked: [3] },
            "the answer names none of the other entry",
          );
          await answer("taking", { of: answered });
          assert.deepEqual(besides(pod), { rows, now: 2, asked: [] });
          await bring(
            notTaken({ effectivePeriod: { end: "2026-11-22" } }, "2026-11-22"),
          );
          assert.deepEqual(besides(pod), { rows, now: 2, asked: [3] });
        },
      );
    });

  // The person's newer answer is over a row that then leaves the question.
  for (const [what, next, listed, [kind, records]] of [
    [
      "says the use ended",
      {
        status: "completed",
        effectivePeriod: { start: "2018-02-01", end: "2026-11-20" },
      },
      1,
      // The list that says the use ended stands beside the prescription too.
      ["one-stopped", 3],
    ],
    [
      "says since that it is active",
      { status: "active", dateAsserted: "2026-11-25" },
      2,
      ["one-not-taken", 2],
    ],
    [
      "withdraws its record",
      { status: "entered-in-error" },
      1,
      ["one-not-taken", 2],
    ],
  ] as const)
    for (const [over, then] of [
      ["active", "taking"],
      [undefined, "notSureIfTaking"],
    ] as const)
      it(`"stopped taking" over ${over === undefined ? "the whole item" : "the prescription"}, then "${then}" over the other row, whose hospital then ${what}: the prescription stays listed and is asked about once`, async () => {
        await using(
          [order, since2018(), notTaken({ dateAsserted: "2026-11-02" })],
          async (pod, bring, answer) => {
            await answer("stoppedTaking", { of: over });
            assert.equal(besides(pod).now, 0);
            await answer(then, { of: "unknown" });
            assert.deepEqual([besides(pod).now, besides(pod).asked], [2, []]);
            await bring(since2018(next, "2026-11-25"));
            const asked = () =>
              pod.store
                .review()
                .filter(({ kind }) => /^one-(stopped|not-taken)$/.test(kind));
            const [item] = asked();
            assert.deepEqual(
              [
                besides(pod).now,
                asked().map(({ kind, names }) => [kind, names.length]),
              ],
              [listed, [[kind, records]]],
            );
            written(
              await pod
                .session({ requestingPerson: pod.subject })
                .then((session) =>
                  session.write.judge({
                    id: `urn:uuid:${crypto.randomUUID()}`,
                    verdict: "stoppedTaking",
                    members: item!.names.map(({ iri }) => iri),
                  } as never),
                ),
            );
            const settled = [listed - 1, []];
            assert.deepEqual(
              [besides(pod).now, asked()],
              settled,
              "the next answer",
            );
            await bring(since2018(next, "2026-11-26"));
            assert.deepEqual(
              [besides(pod).now, asked()],
              settled,
              "the same again",
            );
          },
        );
      });

  it("once the list that joined the two no longer says so, the answer over one is of that one alone", async () => {
    await using(
      [order, since2018(), notTaken()],
      async (pod, bring, answer) => {
        await answer("stoppedTaking", { of: "unknown" });
        assert.equal(besides(pod).now, 0);
        await bring(notTaken({ status: "entered-in-error" }, "2026-11-20"));
        assert.deepEqual(
          pod.store
            .entries({ kind: "medication", status: "active" })
            .items.map(({ status }) => status),
          ["active"],
        );
      },
    );
  });

  it("a list that says it is not taken is of the day it was asserted, whenever its file was made", async () => {
    for (const [asserted, marked] of [
      ["2026-03-01", false],
      ["2026-09", true],
    ] as const)
      await using([order, notTaken({ dateAsserted: asserted })], (pod) => {
        assert.equal(besides(pod).asked.length, marked ? 1 : 0, asserted);
      });
  });

  it("a medicine the person entered as stopped is asked about once a newer file gives it as active, and not beside an older one", async () => {
    // What they enter is of the day this runs: a file years later says more than it, and one of November does not.
    for (const [changedOn, status, words, fileFirst] of [
      ["2099-06-01", "active", ["one-stopped"], false],
      ["2026-11-02", "stopped", undefined, true],
    ] as const) {
      const { pod, session } = await openWithSession();
      try {
        const file = pull("north", "2026-06-01", {}, changedOn);
        const bring = async () =>
          written(await claimingImport(pod, session, file));
        if (fileFirst) await bring();
        written(
          await session.write.enter({
            id: `urn:uuid:${crypto.randomUUID()}`,
            records: [
              {
                kind: "medication",
                fields: {
                  drugName: "Aspirin 81 MG tablet",
                  prescribedOrReported: "reportedUse",
                  workflowStatus: "stopped",
                  medicationUseEndDate: "2026-09-01",
                },
              },
            ],
          } as never),
        );
        if (!fileFirst) await bring();
        const members = medicinesOf(pod);
        assert.equal(members.length, 2);
        written(
          await session.write.judge({
            id: `urn:uuid:${crypto.randomUUID()}`,
            verdict: "same",
            members,
          } as never),
        );
        const [row, ...others] = pod.store.entries({
          kind: "medication",
          limit: 9,
          status: "all",
        }).items;
        assert.deepEqual(others, []);
        assert.deepEqual([row!.status, row!.disagreements], [status, words]);
        assert.equal(
          pod.store
            .review()
            .filter(({ kind }) => String(kind) === "one-stopped").length,
          words === undefined ? 0 : 1,
        );
      } finally {
        await pod.close();
      }
    }
  });

  it("a list that no longer says it is not taken marks nothing, and the answer given stands no more", async () => {
    await using([order, notTaken()], async (pod, bring, answer) => {
      await answer("stoppedTaking");
      await bring(notTaken({ status: "entered-in-error" }, "2026-11-20"));
      assert.deepEqual([besides(pod).now, besides(pod).asked], [1, []]);
    });
  });

  it("the hospital's next file that renames both records asks nothing again", async () => {
    const both = (suffix: string, changedOn: string) => [
      pull("south", "2026-06-01", { id: `a${suffix}` }, changedOn),
      pull(
        "south",
        "2026-06-01",
        { id: `b${suffix}`, status: "stopped" },
        changedOn,
      ),
    ];
    await using(both("1", "2026-11-02"), async (pod, bring, answer) => {
      assert.deepEqual(shown(pod), ASKED);
      await answer("stoppedTaking");
      for (const file of both("2", "2026-11-20")) await bring(file);
      assert.deepEqual(shown(pod), { ...ASKED, asked: [], now: false });
    });
  });

  const until = (end: string) => ({
    dosageInstruction: [
      { text: "one a day", timing: { repeat: { boundsPeriod: { end } } } },
    ],
  });
  it("a prescription of May, stopped, that was planned to run into December is marked beside one of June", async () => {
    const planned = until("2026-12-15");
    await using(
      [
        pull("south", "2026-05-20", planned),
        order,
        stopped("2026-05-20", planned),
      ],
      (pod) => {
        assert.deepEqual(shown(pod), ASKED);
      },
    );
  });

  it("a taper whose last step gives no end is asked about, and one whose every step does is not", async () => {
    const step = (sequence: number, end?: string) => ({
      sequence,
      text: `step ${String(sequence)}`,
      ...(end === undefined
        ? {}
        : { timing: { repeat: { boundsPeriod: { end } } } }),
    });
    for (const [last, now] of [
      [undefined, true],
      ["2026-06-20", false],
    ] as const)
      await using(
        [list({ dosage: [step(1, "2026-06-10"), step(2, last)] })],
        (pod) => {
          assert.equal(shown(pod).now, now);
        },
      );
  });

  /** What the review asks of lists that give no stop date: how many records each item names. */
  const questions = (pod: Pod) =>
    pod.store
      .review()
      .filter(({ kind }) => String(kind) === "no-stop-date")
      .map(({ about, names }) => [about, names.length]);
  const OTHER = {
    id: "m2",
    medicationCodeableConcept: {
      coding: [{ system: NDC, code: "00378-0018-01" }],
      text: "Metoprolol 25 MG tablet",
    },
  };
  const SOUTH = "https://south.example.invalid/R4";

  it("one question covers one hospital's list, names what is not answered yet, and leaves with the last", async () => {
    await using([list(), list(OTHER)], async (pod, _bring, answer) => {
      assert.deepEqual(questions(pod), [[SOUTH, 2]]);
      await answer("taking", { of: 1 });
      assert.deepEqual(questions(pod), [[SOUTH, 1]]);
      await answer("stoppedTaking");
      assert.deepEqual(questions(pod), []);
    });
  });

  for (const [says, more, covered] of [
    ["the same", {}, true],
    ["the same in other letters", { dosage: [{ text: "One a  day." }] }, true],
    ["another dose", { dosage: [{ text: "two a day" }] }, false],
  ] as const)
    it(`the same hospital's next file gives it under a new id and says ${says}: it is ${covered ? "not " : ""}asked about again`, async () => {
      const first = { dosage: [{ text: "one a day" }] };
      await using([list(first)], async (pod, bring, answer) => {
        await answer("stoppedTaking");
        await bring(list({ ...first, ...more, id: "m9" }, "2026-11-20"));
        const { now, asked } = shown(pod);
        assert.deepEqual(
          [now, asked],
          covered ? [false, []] : [true, [["no-stop-date", 2]]],
        );
      });
    });

  it("every check of what is taken reads one flag on its history", async () => {
    const taken = (pod: Pod) =>
      pod.store.medicationHistory().map((row) => row.listedAsTaken);
    await using([list()], async (pod, _bring, answer) => {
      assert.deepEqual(taken(pod), [true]);
      await answer("stoppedTaking");
      assert.deepEqual(taken(pod), [undefined]);
    });
    await using([order], (pod) => {
      assert.deepEqual(taken(pod), [true]);
    });
  });
});
