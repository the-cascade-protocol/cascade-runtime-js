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
          ["one-stopped", "no-stop-date"].includes(String(kind)),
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
        verdict: "taking" | "stoppedTaking",
        more?: { readonly first?: number; readonly saidAt?: string },
      ) => Promise<void>,
    ) => Promise<void> | void,
  ) => {
    const { pod, session } = await openWithSession();
    const bring = async (file: ReadonlyMap<string, Uint8Array>) => {
      written(await claimingImport(pod, session, file));
    };
    try {
      for (const each of files) await bring(each);
      await check(pod, bring, async (verdict, { first, saidAt } = {}) => {
        const members = pod.store
          .entries({ kind: "medication", limit: 9, include: ["members"] })
          .items.flatMap((row) => row.members ?? [])
          .map(({ ref }) => ref!)
          .slice(0, first);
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
              { note: [{ text: "Ask again." }] },
              "2026-11-20",
            ),
          );
          assert.deepEqual(shown(pod), ASKED);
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
      await bring(list({ note: [{ text: "Still listed." }] }, "2026-11-20"));
      assert.deepEqual(shown(pod), open);
    });
  });

  const CALM = { status: "active", says: undefined, now: true, asked: [] };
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
    it(`a list that says it is taken is not put aside by a newer file's course that ended years before${turned ? ", the other way round" : ""}`, async () => {
      const files = [
        list({ status: "active", effectivePeriod: { start: "2018-02-01" } }),
        ended("2019-03-15", "2026-11-02"),
      ];
      await using(turned ? files.reverse() : files, (pod) => {
        assert.deepEqual(shown(pod), CALM);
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
      await answer("taking", { first: 1 });
      assert.deepEqual(questions(pod), [[SOUTH, 1]]);
      await answer("stoppedTaking");
      assert.deepEqual(questions(pod), []);
    });
  });

  for (const [says, more, covered] of [
    ["the same", {}, true],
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
