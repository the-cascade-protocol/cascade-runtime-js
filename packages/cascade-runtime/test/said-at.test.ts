import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { enteredRecordName, type Pod, type Session } from "cascade-runtime";
import { checkedPod } from "./answers.js";
import { importClaimingEveryProfile } from "./claiming.js";
import { openWithSession, refusal, written } from "./writing.js";

// What a person said on an earlier day, put into a pod with the time they said it (`saidAt`), as an app does that reads
// the answers out of one pod and puts them into a new one: the time it was said decides which answer counts, and the
// audit record keeps when it was written. Runtime rules: the vocabulary's runtime/writes.feature, D1 to D6.

const BASE = "https://said-at.example/fhir";
const MARCH = "2026-03-01T09:00:00Z";
const APRIL = "2026-04-01T09:00:00+02:00";
const id = () => `urn:uuid:${crypto.randomUUID()}`;

type Body = Record<string, unknown>;

/** A person's own file holding a medicine, and a condition in the state `says` that its source changed on `changed`. */
const file = (says: "active" | "resolved", changed: string) =>
  new Map([
    [
      "original.json",
      new TextEncoder().encode(
        JSON.stringify({
          resourceType: "Bundle",
          type: "collection",
          entry: [
            {
              resourceType: "MedicationRequest",
              id: "m1",
              status: "active",
              intent: "order",
              subject: { reference: `${BASE}/Patient/p1` },
              medicationCodeableConcept: { text: "Made-up medicine" },
            },
            {
              resourceType: "Condition",
              id: "c1",
              meta: { lastUpdated: `${changed}T09:00:00Z` },
              clinicalStatus: {
                coding: [
                  {
                    system:
                      "http://terminology.hl7.org/CodeSystem/condition-clinical",
                    code: says,
                  },
                ],
              },
              code: { text: "Made-up condition" },
              subject: { reference: `${BASE}/Patient/p1` },
            },
          ].map((resource) => ({
            fullUrl: `${BASE}/${resource.resourceType}/${resource.id}`,
            resource,
          })),
        }),
      ),
    ],
  ]);

/** A new pod made from the same two files each time, and what the tests name in it. */
async function made() {
  const opened = await openWithSession();
  const pod = await checkedPod(opened.pod);
  const { session } = opened;
  await importClaimingEveryProfile(pod, file("active", "2026-01-10"));
  await importClaimingEveryProfile(pod, file("resolved", "2026-02-10"));
  const row = (kind: string) => pod.store.entries({ kind }).items[0]!;
  const member = (kind: string) =>
    pod.store.entry(row(kind).ref ?? "")!.members[0]!.ref!;
  return {
    pod,
    session,
    medicine: member("medication"),
    condition: member("condition"),
    answer: () => row("medication").takingAnswer,
    status: () => row("condition").status,
    /** What the pod lists of the act named `act`. */
    act: (act: string) =>
      pod.store
        .activity({ limit: 200 })
        .items.find((each: { id: string }) => each.id === act),
    close: () => opened.pod.close(),
  };
}

type Made = Awaited<ReturnType<typeof made>>;

const write = async (
  session: Session,
  call: "enter" | "judge" | "annotate" | "retract",
  body: Body,
) =>
  written(
    await (session.write[call] as unknown as (body: Body) => Promise<object>)({
      id: id(),
      ...body,
    }),
  ) as Record<string, string>;

const audited = (pod: Pod, call: string) =>
  pod.store.audit({ callId: call }).items[0];

/** The pod with each of the answers put in, in the order given, and the one its medicine shows. */
async function answering(
  answers: readonly { verdict: string; saidAt?: string }[],
  read: (at: Made) => unknown = ({ answer }) => answer()?.answer,
) {
  const at = await made();
  for (const each of answers)
    await write(at.session, "judge", { ...each, members: [at.medicine] });
  const shown = read(at);
  await at.close();
  return shown;
}

describe("What a person said on an earlier day keeps that day · saidAt", () => {
  it("leaves the answer said last, whichever was put in first", async () => {
    const taking = { verdict: "taking", saidAt: MARCH };
    const stopped = { verdict: "stoppedTaking", saidAt: APRIL };
    const shown = ({ answer }: Made) => [answer()?.answer, answer()?.at];
    assert.deepEqual(
      [
        await answering([taking, stopped], shown),
        await answering([stopped, taking], shown),
      ],
      [
        ["stoppedTaking", APRIL],
        ["stoppedTaking", APRIL],
      ],
    );
  });

  it("leaves an answer given today before one said earlier, and one said today after every other", async () => {
    const earlier = { verdict: "taking", saidAt: MARCH };
    const today = { verdict: "stoppedTaking" };
    assert.deepEqual(
      [
        await answering([earlier, today]),
        await answering([today, earlier]),
        await answering([
          { verdict: "taking", saidAt: APRIL },
          { verdict: "notSureIfTaking", saidAt: MARCH },
          today,
        ]),
      ],
      ["stoppedTaking", "stoppedTaking", "stoppedTaking"],
    );
  });

  it("never lets an answer of an unknown day beat one whose day is known, and states no day for it", async () => {
    const unknown = { verdict: "taking", saidAt: "unknown" };
    const known = { verdict: "stoppedTaking", saidAt: MARCH };
    assert.deepEqual(
      [
        await answering([unknown, known]),
        await answering([known, unknown]),
        await answering([unknown], ({ answer }) => [
          answer()?.answer,
          Object.keys(answer() ?? {}).includes("at"),
        ]),
      ],
      ["stoppedTaking", "stoppedTaking", ["taking", false]],
    );
  });

  it("reads in the activity, the notes and the entry, and the audit record says when it was written", async () => {
    const at = await made();
    const { pod, session } = at;
    const before = new Date().toISOString();
    for (const [saidAt, started] of [
      [MARCH, MARCH],
      ["unknown", null],
    ] as const) {
      const calls = {
        judge: id(),
        annotate: id(),
        retract: id(),
        enter: id(),
      };
      const { judgment } = await write(session, "judge", {
        id: calls.judge,
        verdict: "taking",
        members: [at.medicine],
        saidAt,
      });
      await write(session, "annotate", {
        id: calls.annotate,
        text: `Said at ${saidAt}`,
        about: [at.medicine],
        purpose: "comment",
        saidAt,
      });
      await write(session, "retract", {
        id: calls.retract,
        what: judgment,
        saidAt,
      });
      await write(session, "enter", {
        id: calls.enter,
        records: [
          {
            kind: "medication",
            fields: {
              drugName: `Of ${saidAt}`,
              prescribedOrReported: "reportedUse",
            },
          },
        ],
        saidAt,
      });
      for (const [call, name] of Object.entries(calls)) {
        assert.equal(at.act(name)?.started, started, `${call} at ${saidAt}`);
        const record = audited(pod, name);
        assert.equal(record?.outcome, "succeeded");
        assert.ok((record?.recorded ?? "") >= before, `${call} at ${saidAt}`);
      }
      const note = pod.store
        .notes()
        .items.find(({ text }) => text === `Said at ${saidAt}`);
      assert.equal(note?.at, started ?? undefined);
      const [revision] =
        pod.store.record(await enteredRecordName(calls.enter, 0), {
          history: true,
        })?.revisions ?? [];
      assert.ok((revision?.written ?? "") >= before);
      if (started === null) {
        assert.equal(revision?.observedAsOfBasis, "import-started");
        assert.ok((revision?.observedAsOf ?? "") >= before);
      } else {
        assert.equal(revision?.observedAsOfBasis, "entry-session-started");
        assert.equal(revision?.observedAsOf, started);
      }
    }
    // What no one knows the day of comes first, so an act of today is never listed before it.
    assert.equal(pod.store.activity({ limit: 1 }).items[0]?.started, null);
    await at.close();
  });

  it("refuses a time still to come, and a time it would have to complete, and writes nothing", async () => {
    const at = await made();
    const refused: (string | undefined)[] = [];
    const held = pod(at);
    for (const saidAt of [
      new Date(Date.now() + 60_000).toISOString(),
      "2026-03-01",
      "2026-03-01T09:00:00",
      "2026-02-30T09:00:00Z",
      "today",
      "",
      null,
    ])
      for (const [call, body] of [
        ["judge", { verdict: "taking", members: [at.medicine] }],
        ["annotate", { text: "A", about: [at.medicine], purpose: "comment" }],
        ["retract", { what: at.medicine }],
        [
          "enter",
          {
            records: [
              {
                kind: "medication",
                fields: { drugName: "B", prescribedOrReported: "reportedUse" },
              },
            ],
          },
        ],
      ] as const)
        refused.push(
          refusal(
            await (
              at.session.write[call] as unknown as (
                body: Body,
              ) => Promise<never>
            )({ id: id(), ...body, saidAt }),
          ),
        );
    assert.equal(refused.filter((why) => why?.includes("saidAt")).length, 28);
    assert.match(refused[0] ?? "", /later than now/);
    assert.deepEqual(pod(at), held);
    await at.close();

    function pod({ pod }: Made) {
      return pod.store.activity({ limit: 200 }).items.length;
    }
  });

  it("answers a retry, and refuses the same call with another time", async () => {
    const at = await made();
    const call = {
      id: id(),
      verdict: "taking",
      members: [at.medicine],
      saidAt: MARCH,
    };
    const first = await write(at.session, "judge", call);
    assert.deepEqual(await write(at.session, "judge", call), first);
    assert.match(
      refusal(
        (await at.session.write.judge({
          ...call,
          saidAt: APRIL,
        } as never)) as never,
      ) ?? "",
      /retry/,
    );
    await at.close();
  });

  it("orders two states as the person did, and asks nothing they had answered, whenever they said it", async () => {
    const read: unknown[] = [];
    for (const saidAt of [undefined, MARCH, "unknown"]) {
      const at = await made();
      assert.equal(at.status(), "resolved");
      const resolved = at.pod.store.record(at.condition)!.current!.revisionRef!;
      const active = at.pod.store
        .record(at.condition, { history: true })!
        .revisions!.map(({ ref }) => ref!)
        .find((ref) => ref !== resolved)!;
      const asked = at.pod.store.review().length;
      await write(at.session, "judge", {
        verdict: "before",
        earlier: resolved,
        later: active,
        ...(saidAt === undefined ? {} : { saidAt }),
      });
      const put = [at.status(), at.pod.store.review().length - asked];
      // A document whose source changed the record since gives the state again.
      await importClaimingEveryProfile(at.pod, file("resolved", "2026-05-10"));
      const after = at.pod.store.review();
      read.push([...put, at.status(), after.length - asked]);
      await at.close();
    }
    assert.deepEqual(read, [
      ["active", 0, "resolved", 0],
      ["active", 0, "resolved", 0],
      // No one knows whether they said it before that change or after it: what they said stays, and they are asked.
      ["active", 0, "active", 1],
    ]);
  });
});
