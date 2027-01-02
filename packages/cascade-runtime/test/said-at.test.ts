import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { enteredRecordName, type Pod, type Session } from "cascade-runtime";
import { checkedPod } from "./answers.js";
import { judgeTurtle } from "../src/turtle-writes.js";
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

  for (const [kind, resourceType, active, over] of [
    ["allergy", "AllergyIntolerance", "active", "inactive"],
    ["condition", "Condition", "active", "resolved"],
    ["medication", "MedicationRequest", "active", "stopped"],
  ] as const)
    it(`reads the ${kind} as the first pod did when its files go in first and the answer after, in any order of the files`, async () => {
      // Over in January, active in June, active again in September; in July they said June's was before January's.
      const files = [
        [over, "2026-01-01"],
        [active, "2026-06-01"],
        [active, "2026-09-01"],
      ] as const;
      /**
       * What one new pod shows after the files, in the order given, and then the answer of each case. Each case has a
       * record of its own in every file, so one pod answers them all: making a pod is most of this test's time.
       */
      const read = async (
        order: readonly number[],
        cases: readonly { saidAt: string; dated?: boolean }[],
      ) => {
        const opened = await openWithSession();
        const pod = await checkedPod(opened.pod);
        for (const n of order) {
          const [status, day] = files[n]!;
          await importClaimingEveryProfile(
            pod,
            stateFile(
              resourceType,
              status,
              cases.map(({ dated = true }) => (dated ? day : undefined)),
              n,
            ),
          );
        }
        const rows = () => pod.store.entries({ kind }).items;
        assert.equal(rows().length, cases.length);
        const asked = () =>
          pod.store.review().filter((each) => each.kind === "no-basis").length;
        assert.equal(asked(), 0);
        const shown: unknown[] = [];
        for (const [at, { saidAt }] of cases.entries()) {
          const row = () => rows().find((each) => each.name === thing(at))!;
          const record = pod.store.entry(row().ref ?? "")!.members[0]!.record;
          const revisions = pod.store.record(record, {
            history: true,
          })!.revisions!;
          // Each state by a revision at it: the one the app names is whichever this pod wrote.
          const isActive = row().status === "active";
          const current = pod.store.record(record)!.current!;
          const revisionAt = (is: boolean) =>
            revisions.find(
              ({ version }) => (version === current.version) === is,
            )!.ref!;
          const before = asked();
          await write(opened.session, "judge", {
            verdict: "before",
            earlier: revisionAt(isActive),
            later: revisionAt(!isActive),
            saidAt:
              saidAt === "since the files" ? new Date().toISOString() : saidAt,
          });
          shown.push([row().status, asked() - before]);
        }
        await opened.pod.close();
        return shown;
      };
      // One file gave each state, so those are what they spoke of: their word stands, and when it was before both, they are asked.
      assert.deepEqual(
        await read([0, 1], [{ saidAt: "2026-10-01T00:00:00Z" }]),
        [[over, 0]],
      );
      assert.deepEqual(
        await read(
          [1, 0],
          [
            { saidAt: "2026-10-01T00:00:00Z" },
            { saidAt: "2025-12-01T00:00:00Z" },
          ],
        ),
        [
          [over, 0],
          ["active", 1],
        ],
      );
      for (const order of [
        [0, 1, 2],
        [2, 1, 0],
        [1, 2, 0],
        [2, 0, 1],
      ])
        assert.deepEqual(
          await read(order, [
            // The source said it again after they spoke: as in the first pod, where September's file came in after.
            { saidAt: "2026-07-01T00:00:00Z" },
            // They spoke after every file, but September's may not have come in when they did: the active state shows, and the review asks.
            { saidAt: "2026-10-01T00:00:00Z" },
            // Nor does it matter that this pod held the files by then: they said it elsewhere.
            { saidAt: "since the files" },
            // No one can tell whether September was before they spoke: the active state shows, and the review asks.
            { saidAt: "unknown" },
            // Nor where no file says when.
            { saidAt: "2026-07-01T00:00:00Z", dated: false },
          ]),
          [
            ["active", 0],
            ["active", 1],
            ["active", 1],
            ["active", 1],
            ["active", 1],
          ],
          `files ${order.join(" ")}`,
        );
    });

  it("counts an order said now whatever the clock that dates it says, since only saidAt says it was put in later", async () => {
    // The clock of the device runs behind the imports, and behind the source's change of the state placed first.
    const read: unknown[] = [];
    for (const clock of [undefined, "2026-02-05T09:00:00Z"]) {
      const at = await made();
      const { store } = at.pod;
      const resolved = store.record(at.condition)!.current!.revision;
      const active = store
        .record(at.condition, { history: true })!
        .revisions!.map(({ id }) => id)
        .find((revision) => revision !== resolved)!;
      const asked = store.review().length;
      await judgeTurtle(
        at.session,
        `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> . @prefix prov: <http://www.w3.org/ns/prov#> .
         <${id()}> a cascade:Judgment ; cascade:verdict cascade:Before ; prov:hadMember <${resolved}> , <${active}> ;
           cascade:earlierMember <${resolved}> ; prov:wasAttributedTo <${at.pod.subject}> ;
           ${clock === undefined ? "" : `prov:generatedAtTime "${clock}"^^<http://www.w3.org/2001/XMLSchema#dateTime> ;`}
           prov:wasGeneratedBy [ prov:qualifiedAssociation [ prov:agent <${at.pod.subject}> ; prov:hadRole cascade:PatientRole ] ] .
         <${at.pod.subject}> a prov:Person .`,
      );
      read.push([at.status(), at.pod.store.review().length - asked]);
      await at.close();
    }
    assert.deepEqual(read, [
      ["active", 0],
      ["active", 0],
    ]);
  });

  it("asks once which of two states holds, and takes the answer given now", async () => {
    for (const answer of ["active", "resolved"] as const) {
      const at = await made();
      const { pod, session } = at;
      const history = pod.store.record(at.condition, {
        history: true,
      })!.revisions!;
      const resolved = pod.store.record(at.condition)!.current!.revisionRef!;
      const active = history
        .map(({ ref }) => ref!)
        .find((ref) => ref !== resolved)!;
      await write(session, "judge", {
        verdict: "before",
        earlier: active,
        later: resolved,
        saidAt: "unknown",
      });
      await importClaimingEveryProfile(pod, file("active", "2026-05-10"));
      const asked = () =>
        pod.store.review().filter((each) => each.kind === "no-basis").length;
      assert.deepEqual([at.status(), asked()], ["active", 1]);
      await write(session, "judge", {
        verdict: "before",
        earlier: answer === "active" ? resolved : active,
        later: answer === "active" ? active : resolved,
      });
      assert.deepEqual(
        [
          at.status(),
          pod.store
            .review()
            .filter((each) =>
              ["no-basis", "befores-form-a-cycle"].includes(each.kind),
            ).length,
        ],
        [answer, 0],
      );
      await at.close();
    }
  });

  it("keeps an answer of an unknown day beside one that differs, whichever went in first, and asks once which holds", async () => {
    const JANUARY = "2026-01-20T09:00:00Z";
    for (const answers of [
      [
        { verdict: "stoppedTaking", saidAt: "unknown" },
        { verdict: "taking", saidAt: JANUARY },
      ],
      [
        { verdict: "taking", saidAt: JANUARY },
        { verdict: "stoppedTaking", saidAt: "unknown" },
      ],
      [
        { verdict: "taking", saidAt: "unknown" },
        { verdict: "stoppedTaking", saidAt: "unknown" },
      ],
    ]) {
      const at = await made();
      const standing = () =>
        at.pod.store
          .entry(at.pod.store.entries({ kind: "medication" }).items[0]!.ref!)!
          .takingAnswers?.map(({ answer }) => answer)
          .sort() ?? [];
      const asked = () =>
        at.pod.store
          .review()
          .filter((each) => (each.kind as string) === "taking-answers-differ");
      for (const each of answers)
        await write(at.session, "judge", { ...each, members: [at.medicine] });
      assert.deepEqual(standing(), ["stoppedTaking", "taking"]);
      assert.deepEqual(
        asked().map(({ names }) => names.map(({ ref }) => ref)),
        [[at.medicine]],
      );
      await write(at.session, "judge", {
        verdict: "stoppedTaking",
        members: [at.medicine],
      });
      assert.deepEqual([standing(), asked()], [["stoppedTaking"], []]);
      await at.close();
    }
    // Two answers that say the same ask nothing.
    assert.equal(
      await answering(
        [
          { verdict: "taking", saidAt: "unknown" },
          { verdict: "taking", saidAt: JANUARY },
        ],
        ({ pod }) =>
          pod.store
            .review()
            .filter((each) => (each.kind as string) === "taking-answers-differ")
            .length,
      ),
      0,
    );
  });

  it("gives with since what was put in since, whenever it was said", async () => {
    const at = await made();
    const since = new Date().toISOString();
    const calls = [id(), id()];
    for (const [n, saidAt] of [MARCH, "unknown"].entries())
      await write(at.session, "enter", {
        id: calls[n],
        records: [
          {
            kind: "medication",
            fields: {
              drugName: `Since ${n}`,
              prescribedOrReported: "reportedUse",
            },
          },
        ],
        saidAt,
      });
    assert.deepEqual(
      at.pod.store
        .imports({ since })
        .items.map(({ id }) => id)
        .sort(),
      [...calls].sort(),
    );
    await at.close();
  });
});

/** What the `at`th record of a `stateFile` is of. */
const thing = (at: number) => `Made-up thing ${"ABCDE"[at]}`;

/** A person's own file holding a record for each of `days`, in the state `status`, `n` telling a file with no date from another. */
function stateFile(
  resourceType: "AllergyIntolerance" | "Condition" | "MedicationRequest",
  status: string,
  days: readonly (string | undefined)[],
  n: number,
) {
  const person = { reference: `${BASE}/Patient/p1` };
  const clinicalStatus = {
    coding: [
      {
        system: `http://terminology.hl7.org/CodeSystem/${resourceType === "Condition" ? "condition" : "allergyintolerance"}-clinical`,
        code: status,
      },
    ],
  };
  const resources = days.map((day, at) => ({
    resourceType,
    id: `s${at}`,
    ...(day === undefined ? {} : { meta: { lastUpdated: `${day}T00:00:00Z` } }),
    ...(resourceType === "MedicationRequest"
      ? {
          status,
          intent: "order",
          subject: person,
          medicationCodeableConcept: { text: thing(at) },
        }
      : {
          clinicalStatus,
          code: { text: thing(at) },
          ...(resourceType === "Condition"
            ? { subject: person }
            : { patient: person }),
        }),
  }));
  return new Map([
    [
      "original.json",
      new TextEncoder().encode(
        JSON.stringify({
          resourceType: "Bundle",
          id: `b${n}`,
          type: "collection",
          entry: resources.map((resource) => ({
            fullUrl: `${BASE}/${resourceType}/${resource.id}`,
            resource,
          })),
        }),
      ),
    ],
  ]);
}
