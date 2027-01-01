import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type Pod, pullFiles } from "cascade-runtime";
import { claimingImport } from "./claiming.js";
import { openWithSession, written } from "./writing.js";

// An allergy one made-up hospital says is over and another says is active (the vocabulary's runtime/currency.feature, C6h):
// it stays among the active ones, says what was found, and the person is asked once, until a source says something new.

type Files = ReadonlyMap<string, Uint8Array>;

/** A hospital's FHIR download of its patient and one allergy to penicillin, as last changed on that day. */
function pull(
  hospital: string,
  clinicalStatus: string,
  changedOn: string,
  { id = "a1", pulledAt = "2026-12-21T09:00:00Z", ...more } = {} as Record<
    string,
    unknown
  > & { id?: string; pulledAt?: string },
): Files {
  const base = `https://${hospital}.example.invalid/R4`;
  const resources = [
    {
      resourceType: "Patient",
      id: "p1",
      name: [{ family: "Example", given: ["Synthetic"] }],
      birthDate: "1979-02-14",
    },
    {
      resourceType: "AllergyIntolerance",
      id,
      meta: { lastUpdated: `${changedOn}T10:00:00Z` },
      clinicalStatus: {
        coding: [
          {
            system:
              "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical",
            code: clinicalStatus,
          },
        ],
      },
      code: {
        coding: [{ system: "http://snomed.info/sct", code: "764146007" }],
        text: "Penicillin",
      },
      patient: { reference: "Patient/p1" },
      ...more,
    },
  ];
  return pullFiles(
    {
      fhirBase: base,
      patient: "p1",
      source: hospital,
      retrievedAt: pulledAt,
      bundle: {
        resourceType: "Bundle",
        type: "collection",
        entry: resources.map((resource) => ({
          fullUrl: `${base}/${resource.resourceType}/${resource.id as string}`,
          resource,
        })),
      },
    },
    hospital,
  );
}

const shown = (pod: Pod) => {
  const listed = (asked: object) =>
    pod.store.entries({ kind: "allergy", limit: 9, ...asked }).items;
  const [row, ...others] = listed({});
  assert.deepEqual(others, []);
  const active = listed({ status: "active" }).length;
  assert.equal(listed({ status: [null, "Active"] }).length, active);
  assert.equal(listed({ notStatus: "active" }).length, 1 - active);
  assert.equal(
    pod.store.counts({ kind: "allergy", status: "active" })[0]?.entries ?? 0,
    active,
  );
  return {
    status: row!.status,
    says: row!.disagreements,
    now: active === 1,
    asked: pod.store
      .review()
      .filter(({ kind }) => kind === "still-active")
      .map(({ names }) => names.length),
  };
};

const using = async (
  files: readonly Files[],
  check: (
    pod: Pod,
    bring: (file: Files) => Promise<void>,
    answer: (
      verdict: "stillPresent" | "noLongerPresent" | "notSureIfPresent",
      saidAt?: string,
    ) => Promise<void>,
  ) => Promise<void> | void,
) => {
  const { pod, session } = await openWithSession();
  const bring = async (file: Files) => {
    written(await claimingImport(pod, session, file));
  };
  try {
    for (const each of files) await bring(each);
    await check(pod, bring, async (verdict, saidAt) => {
      const members = pod.store
        .entries({ kind: "allergy", limit: 9, include: ["members"] })
        .items.flatMap((row) => row.members ?? [])
        .map(({ ref }) => ref!);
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

const ACTIVE = { status: "active", says: undefined, now: true, asked: [] };
const OVER = { status: "resolved", says: undefined, now: false, asked: [] };
const ASKED = {
  status: "resolved",
  says: ["still-active"],
  now: true,
  asked: [2],
};

describe("An allergy one record says is over and another says is active", () => {
  const active = pull("north", "active", "2026-10-05");
  const over = pull("south", "resolved", "2026-11-05");

  for (const turned of [false, true])
    it(`stays listed, says so, and is asked about once${turned ? ", the other way round" : ""}`, async () => {
      await using(
        turned ? [over, active] : [active, over],
        async (pod, bring, answer) => {
          assert.deepEqual(shown(pod), ASKED);
          await answer("noLongerPresent");
          assert.deepEqual(shown(pod), { ...ASKED, now: false, asked: [] });
          await bring(
            pull("north", "active", "2026-11-04", {
              criticality: "high",
              pulledAt: "2026-12-22T09:00:00Z",
            }),
          );
          assert.deepEqual(shown(pod), ASKED);
          await answer("stillPresent");
          assert.deepEqual(shown(pod), { ...ASKED, asked: [] });
        },
      );
    });

  for (const [named, id] of [
    ["the same name", "a1"],
    ["a new name", "a2"],
  ] as const)
    it(`stays off the list, once the person says it is over, while the hospitals only repeat themselves under ${named}`, async () => {
      await using([active, over], async (pod, bring, answer) => {
        await answer("noLongerPresent");
        const GONE = { says: ["still-active"], now: false, asked: [] };
        const repeat = { id, pulledAt: "2026-12-22T09:00:00Z" };
        await bring(pull("north", "active", "2026-12-05", repeat));
        assert.deepEqual(shown(pod), { status: "active", ...GONE });
        await bring(pull("south", "resolved", "2026-12-10", repeat));
        assert.deepEqual(shown(pod), { status: "resolved", ...GONE });
        await bring(
          pull("north", "active", "2026-12-15", {
            ...repeat,
            criticality: "high",
            pulledAt: "2026-12-23T09:00:00Z",
          }),
        );
        // What it says anew the person was not asked about, whatever the day.
        assert.deepEqual(shown(pod), {
          ...ASKED,
          status: "active",
          asked: [id === "a1" ? 2 : 4],
        });
      });
    });

  it("stays off the list when a third clinic agrees that it is over, and then comes back once a further one says it is active", async () => {
    await using([active, over], async (pod, bring, answer) => {
      await answer("noLongerPresent");
      await bring(pull("east", "resolved", "2026-11-20"));
      const GONE = { says: ["still-active"], now: false, asked: [] };
      assert.deepEqual(shown(pod), { status: "resolved", ...GONE });
      await bring(
        pull("north", "active", "2026-12-05", {
          pulledAt: "2026-12-22T09:00:00Z",
        }),
      );
      assert.deepEqual(shown(pod), { status: "active", ...GONE });
      await bring(pull("west", "active", "2026-12-10"));
      assert.deepEqual(shown(pod), {
        ...ASKED,
        status: "active",
        asked: [4],
      });
    });
  });

  // An answer copied out of one pod into a new one that holds the same files, and perhaps later ones.
  const january = pull("north", "active", "2026-01-05", {
    pulledAt: "2026-06-01T09:00:00Z",
  });
  const march = pull("south", "resolved", "2026-03-05", {
    pulledAt: "2026-06-02T09:00:00Z",
  });
  const may = pull("north", "active", "2026-05-05", {
    criticality: "high",
    pulledAt: "2026-06-03T09:00:00Z",
  });
  const SAID = "2026-04-15T09:00:00Z";

  for (const [order, files] of [
    ["January, March, May", [january, march, may]],
    ["January, May, March", [january, may, march]],
    ["March, January, May", [march, january, may]],
    ["March, May, January", [march, may, january]],
    ["May, January, March", [may, january, march]],
    ["May, March, January", [may, march, january]],
  ] as const)
    it(`stays listed, and is asked about, after an old "no longer have it" copied in, where its hospital said something new since: ${order}`, async () => {
      for (const saidAt of [SAID, "unknown"])
        await using(files, async (pod, _, answer) => {
          assert.deepEqual(shown(pod), ACTIVE);
          await answer("noLongerPresent", saidAt);
          const listed = {
            status: "active",
            says: ["still-active"],
            now: true,
            asked: [2],
          };
          assert.deepEqual(shown(pod), listed);
          await answer("noLongerPresent");
          assert.deepEqual(shown(pod), { ...listed, now: false, asked: [] });
          await answer("stillPresent");
          assert.deepEqual(shown(pod), ACTIVE);
        });
    });

  for (const files of [
    [january, march],
    [march, january],
  ])
    it(`leaves the list after one copied in where nothing was said since, and not where no one knows the day${files[0] === march ? ", the other way round" : ""}`, async () => {
      await using(files, async (pod, bring, answer) => {
        await answer("noLongerPresent", SAID);
        assert.deepEqual(shown(pod), { ...ASKED, now: false, asked: [] });
        await bring(may);
        assert.deepEqual(shown(pod), {
          ...ASKED,
          status: "active",
        });
      });
      await using(files, async (pod, _, answer) => {
        await answer("noLongerPresent", "unknown");
        assert.deepEqual(shown(pod), ASKED);
      });
    });

  // North changed it on 1 April, in a download of 20 April: the person, who spoke on the 15th, had not seen that.
  const april = pull("north", "active", "2026-04-01", {
    criticality: "high",
    pulledAt: "2026-04-20T09:00:00Z",
  });
  for (const [order, files] of [
    ["in the order they came", [january, march, april]],
    ["the last one first", [april, march, january]],
    ["the last one between", [march, april, january]],
  ] as const)
    it(`stays listed, and is asked about, after one copied in where a hospital gave it in two states, both of an earlier day: ${order}`, async () => {
      await using(files, async (pod, _, answer) => {
        await answer("noLongerPresent", SAID);
        assert.deepEqual(shown(pod), { ...ASKED, status: "active" });
      });
    });

  for (const other of ["stillPresent", "notSureIfPresent"] as const)
    for (const unknownFirst of [false, true])
      it(`stays listed, and is asked about, where a "no longer have it" and a ${other} of an unknown day are copied in${unknownFirst ? ", the other way round" : ""}`, async () => {
        await using([january, march], async (pod, _, answer) => {
          const answers = [
            ["noLongerPresent", SAID],
            [other, "unknown"],
          ] as const;
          for (const [verdict, saidAt] of unknownFirst
            ? [...answers].reverse()
            : answers)
            await answer(verdict, saidAt);
          assert.deepEqual(shown(pod), ASKED);
          await answer("noLongerPresent");
          assert.deepEqual(shown(pod), { ...ASKED, now: false, asked: [] });
        });
      });

  it("names a record a later active one settled too, where another that is over has no day", async () => {
    const undated = pull("east", "resolved", "", {
      meta: {},
      pulledAt: "2026-10-20T09:00:00Z",
    });
    await using(
      [
        pull("south", "resolved", "2026-10-05"),
        undated,
        pull("north", "active", "2026-11-05"),
      ],
      async (pod, _, answer) => {
        assert.deepEqual([shown(pod).now, shown(pod).asked], [true, [3]]);
        await answer("noLongerPresent");
        assert.deepEqual([shown(pod).now, shown(pod).asked], [false, []]);
      },
    );
  });

  it("is not marked where the record that says it is active is the newer", async () => {
    await using(
      [
        pull("north", "active", "2026-11-05"),
        pull("south", "resolved", "2026-10-05"),
      ],
      (pod) => {
        assert.deepEqual(shown(pod), ACTIVE);
      },
    );
  });

  it("leaves the list, unmarked, when its one hospital says that it is over", async () => {
    await using([active], async (pod, bring) => {
      assert.deepEqual(shown(pod), ACTIVE);
      await bring(
        pull("north", "resolved", "2026-11-05", {
          pulledAt: "2026-12-22T09:00:00Z",
        }),
      );
      assert.deepEqual(shown(pod), OVER);
    });
  });
});
