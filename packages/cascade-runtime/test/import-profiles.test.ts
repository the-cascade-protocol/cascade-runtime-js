import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import {
  ownerAbout,
  type Pod,
  pullFiles,
  type Session,
  type SessionImportOptions,
} from "cascade-runtime";
import { kitDownload } from "cascade-runtime/fixtures";
import { judgeAsSubject, openWithSession, written } from "./writing.js";

// Priya's Kestrel Harbor C-CDA, imported again each time with another potassium value, so that each import writes a
// revision whose version names its patient profile. What the person said of that profile before an import decides which list
// of the import names it (M2a): none of hers, unclaimed; her NotAbout alone, disclaimed; her About after her NotAbout,
// held back. A source that sent records of hers is one that holds them when she looks at its export again.

const KIT = "priya-natarajan";

/** The owner's NotAbout of a profile: `ownerAbout`'s judgment with the other verdict. */
const ownerNotAbout = (pod: Pod, profile: string) =>
  ownerAbout(pod, profile).replace("cascade:About", "cascade:NotAbout");

describe("the profiles an import names, by what the person said of them", () => {
  let folder: string;
  let pod: Pod;
  let session: Session;
  let summary: string;
  let copies = 0;
  /** The C-CDA with a potassium value it has not had yet, an export the pod does not hold. */
  const another = async () => {
    const path = join(folder, `summary-${++copies}.xml`);
    await writeFile(
      path,
      summary.replace(
        '<value xsi:type="PQ" value="4.1" unit="mmol/l"/>',
        `<value xsi:type="PQ" value="5.${copies}" unit="mmol/l"/>`,
      ),
    );
    return path;
  };
  const imported = async () => {
    return written(
      await session.import(await another(), { claimProfiles: [] }),
    );
  };
  before(async () => {
    folder = await mkdtemp(join(tmpdir(), "import-profiles-"));
    summary = await readFile(
      await kitDownload(KIT, "kestrel-harbor-health-summary.xml"),
      "utf8",
    );
    ({ pod, session } = await openWithSession());
  });
  after(async () => {
    await pod.close();
    await rm(folder, { recursive: true, force: true });
  });

  it("lists the profile as disclaimed once her NotAbout answers it, and as held back once her About stands against it", async () => {
    const { unclaimedProfiles } = await imported();
    assert.equal(unclaimedProfiles.length, 1);
    const [profile] = unclaimedProfiles as [string];
    await judgeAsSubject(pod, ownerNotAbout(pod, profile));
    const disclaimed = await imported();
    await judgeAsSubject(pod, ownerAbout(pod, profile));
    const heldBack = await imported();
    assert.deepEqual(
      [disclaimed, heldBack].map((done) => ({
        unclaimed: done.unclaimedProfiles,
        disclaimed: done.disclaimedProfiles,
        heldBack: done.heldBackProfiles,
      })),
      [
        { unclaimed: [], disclaimed: [profile], heldBack: [] },
        { unclaimed: [], disclaimed: [], heldBack: [profile] },
      ],
    );
  });

  it("looks at a source that sent her records as one that holds them", async () => {
    const { pod: fresh, session: onFresh } = await openWithSession();
    try {
      const path = await another();
      const before = await fresh.look(path);
      written(
        await onFresh.import(path, {
          claimProfiles: (named) => named,
        }),
      );
      const after = await fresh.look(path);
      assert.deepEqual(
        [before, after].map((sources) =>
          sources.map(({ holdsSubjectsRecords }) => holdsSubjectsRecords),
        ),
        [[false], [true]],
      );
    } finally {
      await fresh.close();
    }
  });
});

// A pull from a hospital whose records name three patients, `zeta`, `mu` and `alpha`, one allergy each: an import of it
// names three profiles, and which of them it claims is what `claimProfiles` and the person's earlier answers say.

const BASE = "https://fhir.three-patients.invalid/r4";
const PATIENTS = ["zeta", "mu", "alpha"];

/** The pull, as an app saves it. */
const threePatients = () =>
  pullFiles(
    {
      fhirBase: BASE,
      patient: "zeta",
      source: "Three Patients Hospital",
      retrievedAt: "2026-11-01T09:00:00Z",
      bundle: {
        resourceType: "Bundle",
        type: "collection",
        entry: PATIENTS.map((patient) => ({
          fullUrl: `${BASE}/AllergyIntolerance/a-${patient}`,
          resource: {
            resourceType: "AllergyIntolerance",
            id: `a-${patient}`,
            clinicalStatus: {
              coding: [
                {
                  system:
                    "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical",
                  code: "active",
                },
              ],
            },
            code: {
              coding: [
                {
                  system: "http://snomed.info/sct",
                  code: "91935009",
                  display: "Peanuts",
                },
              ],
            },
            patient: { reference: `Patient/${patient}` },
          },
        })),
      },
    },
    "pull",
  );

const claimed = (done: { claimedProfiles: readonly { profile: string }[] }) =>
  done.claimedProfiles.map(({ profile }) => profile).sort();

describe("the profiles an import claims · session.import({ claimProfiles })", () => {
  /** The three profiles the pull names, in the order of their IRIs. */
  let named: string[];
  before(async () => {
    const { pod, session } = await openWithSession();
    try {
      named = [
        ...written(await session.import(threePatients(), { match: false }))
          .unclaimedProfiles,
      ];
    } finally {
      await pod.close();
    }
  });
  /** `claimProfiles` given to an import into a new pod, and what it claimed and left unclaimed. */
  const claiming = async (
    claimProfiles: SessionImportOptions["claimProfiles"],
    first?: (pod: Pod) => Promise<unknown>,
  ) => {
    const { pod, session } = await openWithSession();
    try {
      await first?.(pod);
      const done = written(
        await session.import(threePatients(), {
          claimProfiles,
          match: false,
        }),
      );
      return {
        claimed: claimed(done),
        unclaimed: [...done.unclaimedProfiles],
        disclaimed: [...done.disclaimedProfiles],
        heldBack: [...done.heldBackProfiles],
      };
    } finally {
      await pod.close();
    }
  };

  it("names every patient's profile, unclaimed, in the order of their IRIs, when no list is given", () => {
    assert.equal(named.length, 3);
    assert.deepEqual(named, [...named].sort());
  });

  for (const [title, list, claims] of [
    ["a list of one", (p: string[]) => [p[0]!], [0]],
    ["a list naming one twice", (p: string[]) => [p[1]!, p[1]!], [1]],
    ["an empty list", () => [], []],
    [
      "a list of a profile the import does not name",
      () => ["urn:uuid:not-in-it"],
      [],
    ],
    [
      "a function returning all it is given",
      () => (given: readonly string[]) => given,
      [0, 1, 2],
    ],
    [
      "a function returning one it is given and one it is not",
      (p: string[]) => () => [p[2]!, "urn:uuid:not-in-it"],
      [2],
    ],
  ] as const)
    it(`claims, given ${title}, exactly the listed profiles the import names, once each, and leaves the rest unclaimed`, async () => {
      const done = await claiming(
        (list as (p: string[]) => SessionImportOptions["claimProfiles"])(named),
      );
      const expected = claims.map((at) => named[at]!).sort();
      assert.deepEqual(done.claimed, expected);
      assert.deepEqual(
        done.unclaimed,
        named.filter((profile) => !expected.includes(profile)),
      );
    });

  it("gives a function, once, a frozen list of the profiles the import names, each once", async () => {
    const told: (readonly string[])[] = [];
    const done = await claiming((given) => {
      told.push(given);
      assert.throws(() => (given as string[]).push("urn:uuid:not-named"));
      return given;
    });
    assert.deepEqual(
      told.map((given) => [...given].sort()),
      [named],
    );
    assert.deepEqual(done.claimed, named);
  });

  it("throws a TypeError for a function that returns anything but a list of IRIs, having filed the pull and claimed none of it", async () => {
    for (const returned of [
      undefined,
      "urn:uuid:p",
      [1],
      Promise.resolve([]),
    ]) {
      const { pod, session } = await openWithSession();
      try {
        await assert.rejects(
          session.import(threePatients(), {
            claimProfiles: (() => returned) as never,
          }),
          /^TypeError: pod\.import options\.claimProfiles, a function, returned /,
        );
        // The pull was filed before the function was asked; none of its profiles was claimed.
        const again = written(
          await session.import(threePatients(), { match: false }),
        );
        assert.deepEqual(again.wrote, []);
        const unanswered = (
          (await pod.store.review()) as readonly { kind: string }[]
        ).filter(({ kind }) => kind === "profile-unanswered");
        assert.equal(unanswered.length, 3);
      } finally {
        await pod.close();
      }
    }
  });

  it("files no About for the pod's own subject, nor for a profile the owner's About already ties", async () => {
    let subject = "";
    const done = await claiming(
      () => [...named, subject],
      async (pod) => {
        subject = pod.subject;
        await judgeAsSubject(pod, ownerAbout(pod, named[0]!));
      },
    );
    assert.deepEqual(done.claimed, named.slice(1));
  });

  it("claims nothing the owner's NotAbout answers, though the list names it, and gives it in `disclaimedProfiles`", async () => {
    const done = await claiming(named, (pod) =>
      judgeAsSubject(pod, ownerNotAbout(pod, named[0]!)),
    );
    assert.deepEqual(done.claimed, named.slice(1));
    assert.deepEqual(done.disclaimed, [named[0]]);
    assert.deepEqual(done.unclaimed, []);
  });

  it("claims nothing for a profile whose NotAbout an About of the owner's stands against, and gives it in `heldBackProfiles`", async () => {
    const done = await claiming(named, async (pod) => {
      await judgeAsSubject(pod, ownerNotAbout(pod, named[0]!));
      await judgeAsSubject(pod, ownerAbout(pod, named[0]!));
    });
    assert.deepEqual(done.claimed, named.slice(1));
    assert.deepEqual(done.heldBack, [named[0]]);
    assert.deepEqual(done.disclaimed, []);
  });
});

describe("telling how far an import has got · session.import({ onProgress })", () => {
  it("tells `loading the adapter`, `converting`, `saving` and `judging` in that order, counting the claims and the matcher's run upward", async () => {
    const told: { part: string; done?: number; of?: number }[] = [];
    const { pod, session } = await openWithSession();
    try {
      await session.import(threePatients(), {
        claimProfiles: (given) => given.slice(0, 2),
        onProgress: (part) => void told.push({ ...part }),
      });
    } finally {
      await pod.close();
    }
    assert.deepEqual(
      told
        .map(({ part }) => part)
        .filter((part, at, parts) => part !== parts[at - 1]),
      ["loading the adapter", "converting", "saving", "judging"],
    );
    assert.deepEqual(
      told.filter(({ part }) => part === "judging"),
      [0, 1, 2].map((done) => ({ part: "judging", done, of: 3 })),
    );
  });

  it("throws the callback's own error when it throws at its first call, and writes nothing to the pod's folder", async () => {
    const at = await mkdtemp(join(tmpdir(), "import-progress-"));
    try {
      const { pod, session } = await openWithSession(at);
      const held = await readdir(at, { recursive: true });
      const thrown = new Error("not told");
      try {
        await assert.rejects(
          session.import(threePatients(), {
            onProgress: () => {
              throw thrown;
            },
          }),
          (error) => error === thrown,
        );
      } finally {
        await pod.close();
      }
      assert.deepEqual(await readdir(at, { recursive: true }), held);
    } finally {
      await rm(at, { recursive: true, force: true });
    }
  });
});
