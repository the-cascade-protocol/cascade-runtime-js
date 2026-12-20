import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import {
  type KeepStore,
  type Pod,
  pullFiles,
  type Session,
} from "cascade-runtime";
import { keptStore } from "@cascade-runtime/pod-store/node";
import { enteredRecordName } from "@cascade-runtime/runtime";
import { openWithSession } from "./writing.js";

// A person who parts one medicine's record from the others, or adds a medicine and says they take it, presses one
// button for one thing: the runtime commits it as one act, or the acts of the press together (the vocabulary's
// runtime/writes.feature, D4). The pod is sealed, which is what makes the acts one commit.

const WORDS = "t-shirt abacus yo-yo zoom drop-down felt-tip";
const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const id = () => `urn:uuid:${crypto.randomUUID()}`;
const NAMES = [
  "Ventolin",
  "Albuterol",
  "Proair",
  "Salbutamol",
  "Airomir",
  "Asmasal",
];

describe("A press of one act or of several is written whole or not at all · session.write", () => {
  let folder: string;
  let pod: Pod;
  let session: Session;
  /** The references of the six records of one medicine, which a Same joins. */
  let refs: string[];

  const entries = () =>
    pod.store
      .entries({ kind: "medication", fields: ["id"], limit: 500 })
      .items.map(({ id: entry }) =>
        (pod.store.entry(entry ?? "")?.members ?? [])
          .map(({ ref }) => ref)
          .sort()
          .join(" "),
      )
      .sort();
  const audited = (call: string) =>
    pod.store.audit({ callId: call }).items.map(({ outcome }) => outcome);

  before(async () => {
    folder = await mkdtemp(join(tmpdir(), "write-acts-"));
    ({ pod, session } = await openWithSession(join(folder, "pod"), {
      secret: WORDS,
    }));
    const entered = (await session.write.enter({
      id: id(),
      records: NAMES.map((drugName) => ({
        kind: "medication" as const,
        fields: { drugName, prescribedOrReported: "reportedUse" },
      })),
    })) as { records: { ref: string }[] };
    refs = entered.records.map(({ ref }) => ref);
    assert.equal(refs.length, NAMES.length);
    await session.write.judge({ id: id(), verdict: "same", members: refs });
    assert.deepEqual(entries(), [refs.slice().sort().join(" ")]);
  });
  after(async () => {
    await pod.close();
    await rm(folder, { recursive: true, force: true });
  });

  it("separates one record from several in one judgment: it parts the one from each and the others stay one entry; one retraction joins them again", async () => {
    const [from, ...to] = refs.slice().reverse() as [string, ...string[]];
    const judgment = id();
    const done = (await session.write.judge({
      id: judgment,
      verdict: "separate",
      from,
      to,
    })) as { judgment: string };
    assert.match(done.judgment, /^judgment:[0-9a-f]{12}$/);
    assert.deepEqual(entries(), [from, to.slice().sort().join(" ")].sort());
    const held = pod.store
      .record(from)
      ?.judgments.filter(({ ref }) => ref === done.judgment);
    assert.deepEqual(
      held?.map(({ verdict, stands, fromRef }) => [verdict, stands, fromRef]),
      [[`${CASCADE}Separate`, true, from]],
    );
    await session.write.retract({ id: id(), what: done.judgment });
    assert.deepEqual(entries(), [refs.slice().sort().join(" ")]);
  });

  it("refuses a Separate that names members, a from with no to, a to of none and a from among the to, and a Different that names a from and a to", async () => {
    const [from, one, two] = refs as [string, string, string];
    const body = (more: object) => ({
      id: id(),
      verdict: "separate" as const,
      ...more,
    });
    const refused = async (more: object) =>
      ((await session.write.judge(body(more) as never)) as { refused?: string })
        .refused;
    assert.match(
      (await refused({ from, to: [one], members: [one, two] }))!,
      /./,
    );
    assert.match((await refused({ from }))!, /./);
    assert.match((await refused({ to: [one] }))!, /./);
    assert.match((await refused({ from, to: [] }))!, /at least 1/);
    assert.match(
      (await refused({ verdict: "different", from, to: [one] }))!,
      /./,
    );
    assert.match(
      (await refused({ from, to: [one, from] }))!,
      /two records: .* is both$/,
    );
    assert.deepEqual(entries(), [refs.slice().sort().join(" ")]);
  });

  it("adds a medicine and answers that it is taken in one write, and the pod holds both; the same list again answers the first", async () => {
    const entering = id();
    const taking = id();
    const record = await enteredRecordName(entering, 0);
    const acts = [
      {
        call: "enter" as const,
        body: {
          id: entering,
          records: [
            {
              kind: "medication",
              fields: { drugName: "Zinc", prescribedOrReported: "reportedUse" },
            },
          ],
        },
      },
      {
        call: "judge" as const,
        body: { id: taking, verdict: "taking", members: [record] },
      },
    ];
    const first = await session.write.write(acts);
    assert.ok("answers" in first, JSON.stringify(first));
    assert.equal(first.answers.length, 2);
    const [zinc] = pod.store
      .entries({ kind: "medication", q: "Zinc", fields: ["id"] })
      .items.map(({ id: entry }) => pod.store.entry(entry ?? ""));
    assert.equal(zinc?.takingAnswer?.answer, "taking");
    const again = await session.write.write(acts);
    assert.deepEqual(again, first);
    assert.deepEqual(
      [audited(entering), audited(taking)],
      [
        ["succeeded", "succeeded"],
        ["succeeded", "succeeded"],
      ],
    );
  });

  it("warms a pod: warm settles once what a first write reads is read, and settles again at once", async () => {
    const fresh = await openWithSession(join(folder, "fresh"), {
      secret: WORDS,
    });
    await fresh.pod.warm();
    await fresh.pod.close();
    await pod.warm();
    const again = await Promise.race([
      pod.warm().then(() => "settled"),
      new Promise((resolve) => setTimeout(() => resolve("pending"), 200)),
    ]);
    assert.equal(again, "settled");
  });

  it("writes none of a list when one act of it writes nothing, and leaves that act's audit record saying why", async () => {
    const note = id();
    const bad = id();
    const before = JSON.stringify([
      pod.store.activity().items.length,
      pod.store.counts(),
    ]);
    const answer = await session.write.write([
      {
        call: "annotate",
        body: {
          id: note,
          text: "Why two?",
          about: [refs[0]!],
          purpose: "question",
        },
      },
      {
        call: "judge",
        body: {
          id: bad,
          verdict: "taking",
          members: ["medication@r:000000000000"],
        },
      },
    ]);
    assert.deepEqual(answer, {
      written: false,
      invalid: [{ key: "members", ref: "medication@r:000000000000" }],
      act: 1,
    });
    assert.deepEqual([audited(note), audited(bad)], [[], ["refused"]]);
    assert.equal(
      JSON.stringify([pod.store.activity().items.length, pod.store.counts()]),
      before,
    );
    const noted = await session.write.annotate({
      id: note,
      text: "Why two?",
      about: [refs[0]!],
      purpose: "question",
    });
    assert.ok(
      "annotation" in noted,
      "the note's id was not taken by the refused list",
    );
  });

  it("writes none of a list when an act of it throws, whatever it throws, and throws it as it was", async () => {
    const note = id();
    const boom = new Error("the second act throws");
    const listing = async () =>
      (await readdir(join(folder, "pod"), { recursive: true })).sort();
    const files = await listing();
    const before = JSON.stringify([
      pod.store.activity().items.length,
      pod.store.counts(),
    ]);
    await assert.rejects(
      session.write.write([
        {
          call: "annotate",
          body: {
            id: note,
            text: "Why two?",
            about: [refs[0]!],
            purpose: "question",
          },
        },
        {
          call: "annotate",
          body: {
            get id(): string {
              throw boom;
            },
          },
        },
      ]),
      (error) => error === boom,
    );
    assert.deepEqual(await listing(), files);
    assert.deepEqual(audited(note), []);
    assert.equal(
      JSON.stringify([pod.store.activity().items.length, pod.store.counts()]),
      before,
    );
    const noted = await session.write.annotate({
      id: note,
      text: "Why two?",
      about: [refs[0]!],
      purpose: "question",
    });
    assert.ok("annotation" in noted, "the note's id was free");
  });

  it("refuses a list that is no list of acts, writing nothing", async () => {
    for (const acts of [
      [],
      "judge",
      [{ call: "import", body: {} }],
      [{ body: {} }],
      Array.from({ length: 65 }, () => ({ call: "annotate", body: {} })),
    ])
      assert.match(
        ((await session.write.write(acts as never)) as { refused?: string })
          .refused ?? "",
        /write takes a list of 1 to 64 acts|is no \{ call, body \}/,
        JSON.stringify(acts).slice(0, 40),
      );
  });

  it("refuses a list on a pod that keeps no sealed index, writing nothing, and says to write one at a time", async () => {
    const plain = await openWithSession(undefined);
    try {
      const answer = (await plain.session.write.write([
        {
          call: "annotate",
          body: { id: id(), text: "x", about: [], purpose: "question" },
        },
      ])) as { refused?: string };
      assert.match(answer.refused ?? "", /one at a time/);
      assert.equal(plain.pod.store.audit().items.length, 0);
    } finally {
      await plain.pod.close();
    }
  });

  it("writes an import and its `for` naming whole or not at all: a stop between them leaves neither, so a retry imports and names it; a re-import of the held files writes nothing new", async () => {
    const at = join(folder, "stopped");
    const base = "https://fhir.stopped-import.invalid/r4";
    const files = pullFiles(
      {
        fhirBase: base,
        patient: "p-stop",
        source: "Stopped Import Clinic",
        retrievedAt: "2026-11-06T09:00:00Z",
        bundle: {
          resourceType: "Bundle",
          type: "collection",
          entry: [
            {
              fullUrl: `${base}/AllergyIntolerance/a-stop`,
              resource: {
                resourceType: "AllergyIntolerance",
                id: "a-stop",
                code: {
                  coding: [
                    {
                      system: "http://snomed.info/sct",
                      code: "91935009",
                      display: "Peanuts",
                    },
                  ],
                },
                patient: { reference: "Patient/p-stop" },
              },
            },
          ],
        },
      },
      "pull",
    );
    // The process stops once the import and its audit record are in the store, as the next step, the naming, begins.
    let taken: number | undefined;
    const stopping: KeepStore = async (...args) => {
      const kept = await keptStore(...args);
      return {
        ...kept,
        async written(written) {
          await kept.written(written);
          if (taken !== undefined) taken += 1;
        },
        step(work) {
          if (taken === 2) throw new Error("the process stopped");
          return kept.step === undefined ? work() : kept.step(work);
        },
      };
    };
    const stopped = await openWithSession(at, {
      secret: WORDS,
      store: stopping,
    });
    const options = (naming: string) => ({
      match: false,
      for: { id: naming, subject: stopped.pod.subject },
    });
    const naming = id();
    taken = 0;
    await assert.rejects(
      stopped.session.import(files, options(naming)),
      /the process stopped/,
    );
    await stopped.pod.close().catch(() => undefined);

    const { pod: again, session: retrying } = await openWithSession(at, {
      secret: WORDS,
    });
    try {
      const imports = () =>
        again.store.activity().items.filter(({ kind }) => kind === "import");
      assert.deepEqual(imports(), []);
      const retried = (await retrying.import(files, options(naming))) as {
        activity?: string;
        importedFor?: string;
      };
      assert.match(retried.importedFor ?? "", /^judgment:[0-9a-f]{12}$/);
      assert.equal(
        again.store.import(retried.activity ?? "")?.importedFor?.judgment,
        retried.importedFor,
      );

      const held = JSON.stringify([
        again.store.activity().items.length,
        again.store.counts(),
      ]);
      const late = id();
      const reimported = (await retrying.import(files, options(late))) as {
        activity?: string;
        importedFor?: string;
      };
      assert.deepEqual(
        [reimported.activity, reimported.importedFor],
        [undefined, undefined],
      );
      assert.equal(
        JSON.stringify([
          again.store.activity().items.length,
          again.store.counts(),
        ]),
        held,
      );
      assert.deepEqual(
        again.store.audit({ callId: late }).items.map(({ action }) => action),
        [],
      );
    } finally {
      await again.close();
    }
  });
});
