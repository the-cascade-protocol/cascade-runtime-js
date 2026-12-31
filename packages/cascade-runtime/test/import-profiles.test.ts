import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { ownerAbout, type Pod, pullFiles, type Session } from "cascade-runtime";
import { kitDownload } from "cascade-runtime/fixtures";
import { appPackageUrl } from "@cascade-runtime/runtime";
import { resolved } from "../src/node/resolved.js";
import { openPodWith } from "../src/pod.js";
import {
  APP,
  judgeAsSubject,
  openWithSession,
  subjectSession,
  written,
} from "./writing.js";
import { claimingImport } from "./claiming.js";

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
    return written(await session.import(await another()));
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
      written(await claimingImport(fresh, onFresh, path));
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
// names three profiles, and claims none: which list each is in is what the person's earlier answers say.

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

describe("the profiles an import names, in a pull of three patients · session.import()", () => {
  /** The three profiles the pull names, in the order of their IRIs. */
  let named: string[];
  let writers: unknown;
  before(async () => {
    const { pod, session } = await openWithSession();
    try {
      named = [
        ...written(await session.import(threePatients(), { match: false }))
          .unclaimedProfiles,
      ];
      const { records } = pod.store.import(pod.store.imports().items[0]!.id)!;
      writers = records.flatMap(({ record }) =>
        pod.store
          .recordFrom(record)
          .writers.map(({ name, kind }) => ({ name, kind })),
      );
    } finally {
      await pod.close();
    }
  });

  it("names every patient's profile, unclaimed, in the order of their IRIs: an import claims none", () => {
    assert.equal(named.length, 3);
    assert.deepEqual(named, [...named].sort());
  });

  it("names the hospital the pull came from as an organization that wrote each record", () => {
    assert.deepEqual(
      writers,
      Array(3).fill({ name: "Three Patients Hospital", kind: "organization" }),
    );
  });

  it("lists a profile by what the person said of it before: an About answers it, a NotAbout disclaims it, an About after her NotAbout holds it back", async () => {
    const { pod, session } = await openWithSession();
    try {
      await judgeAsSubject(pod, ownerAbout(pod, named[0]!));
      await judgeAsSubject(pod, ownerNotAbout(pod, named[1]!));
      await judgeAsSubject(pod, ownerNotAbout(pod, named[2]!));
      await judgeAsSubject(pod, ownerAbout(pod, named[2]!));
      const done = written(
        await session.import(threePatients(), { match: false }),
      );
      assert.deepEqual(
        {
          unclaimed: done.unclaimedProfiles,
          disclaimed: done.disclaimedProfiles,
          heldBack: done.heldBackProfiles,
          claimed: done.profiles.map(({ claimed }) => claimed),
        },
        {
          unclaimed: [],
          disclaimed: [named[1]],
          heldBack: [named[2]],
          claimed: [true, false, false],
        },
      );
    } finally {
      await pod.close();
    }
  });
});

describe("telling how far an import has got · session.import({ onProgress })", () => {
  it("tells `loading the adapter`, `converting`, `saving` and `judging` in that order, `judging` once, for the matcher's run", async () => {
    const told: { part: string; done?: number; of?: number }[] = [];
    const { pod, session } = await openWithSession();
    try {
      await session.import(threePatients(), {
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
      [{ part: "judging", done: 0, of: 1 }],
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

describe("the adapters are loaded as a pod opens · pod.warm()", () => {
  /** A new pod in memory, opened with `APP`, whose loads of the adapters are counted, and fail while `failing`. */
  const opened = async (failing: boolean, adaptersAtHand = true) => {
    const parts = await resolved();
    const loads = { count: 0, failing };
    const pod = await openPodWith(
      {
        ...parts,
        adaptersAtHand,
        loadAdapters: async () => {
          loads.count += 1;
          if (loads.failing) {
            // Slow to fail, so that a close finds the load under way.
            await new Promise((resolve) => setTimeout(resolve, 100));
            throw new Error("no adapter today");
          }
          return parts.loadAdapters();
        },
      },
      undefined,
      { app: appPackageUrl(APP) },
    );
    return { pod, loads };
  };

  it("loads them with no import asked for, and an import soon after the open loads none itself", async () => {
    const { pod, loads } = await opened(false);
    try {
      assert.equal(loads.count, 1);
      written(await (await subjectSession(pod)).import(threePatients()));
      assert.equal(loads.count, 1);
    } finally {
      await pod.close();
    }
  });

  it("leaves them to the first import where they are not at hand, as in a browser, which fetches them", async () => {
    const { pod, loads } = await opened(false, false);
    try {
      await pod.warm();
      assert.equal(loads.count, 0);
      written(await (await subjectSession(pod)).import(threePatients()));
      assert.equal(loads.count, 1);
    } finally {
      await pod.close();
    }
  });

  it("fails the import, not the open, the warm or the close, where an adapter cannot be loaded, and loads it again at the next", async () => {
    await (await opened(true)).pod.close();
    const { pod, loads } = await opened(true);
    try {
      await pod.warm();
      const session = await subjectSession(pod);
      await assert.rejects(session.import(threePatients()), /no adapter today/);
      loads.failing = false;
      written(await session.import(threePatients()));
      assert.equal(loads.count, 3);
    } finally {
      await pod.close();
    }
  });
});

// Two hospitals describe the person, one by an official name beside a previous one, one by a nickname and a temporary
// name, of which neither is theirs. Each describes its own profile, whichever is imported first.

const described = (source: string, patient: object) => {
  const base = `https://fhir.${source}.invalid/r4`;
  return pullFiles(
    {
      fhirBase: base,
      patient: "p",
      source,
      retrievedAt: "2026-11-01T09:00:00Z",
      bundle: {
        resourceType: "Bundle",
        type: "collection",
        entry: [
          {
            fullUrl: `${base}/Patient/p`,
            resource: {
              resourceType: "Patient",
              id: "p",
              birthDate: "1980-05-04",
              ...patient,
            },
          },
          // A record that names the patient, so the import asks about their profile.
          {
            fullUrl: `${base}/Condition/c`,
            resource: {
              resourceType: "Condition",
              id: "c",
              code: { text: "Asthma" },
              subject: { reference: "Patient/p" },
            },
          },
        ],
      },
    },
    source,
  );
};

const larkspur = () =>
  described("larkspur", {
    name: [
      { use: "old", given: ["Rosa"], family: "Berg" },
      { use: "official", given: ["Rosa", "May"], family: "Lind" },
    ],
    address: [{ use: "home", line: ["1 Fern Way"], city: "Salem" }],
    contact: [{ name: { use: "official", family: "Berg", given: ["Ada"] } }],
  });

const juniper = () =>
  described("juniper", {
    name: [
      { use: "nickname", given: ["Ro"] },
      { use: "temp", given: ["Rosie"] },
    ],
  });

/** What the pod says of the person's profiles, without the names of nodes and records, which are each pod's own. */
async function profilesAfter(exports: (() => ReturnType<typeof described>)[]) {
  const { pod, session } = await openWithSession();
  try {
    for (const each of exports)
      written(await claimingImport(pod, session, each()));
    return pod.store
      .subjects()[0]!
      .profiles.map(({ id, name, names, birthDate }) => ({
        subject: { name, names, birthDate },
        read: JSON.parse(
          JSON.stringify(pod.store.record(id)!.profile, (key, value) =>
            key === "node" ? undefined : (value as unknown),
          ),
        ) as { name?: string; contactParties?: unknown },
      }))
      .sort((a, b) =>
        JSON.stringify(a.subject) < JSON.stringify(b.subject) ? -1 : 1,
      );
  } finally {
    await pod.close();
  }
}

describe("two hospitals' descriptions of the person · subjects() and record()", () => {
  it("gives each hospital's profile its own name by the rule, and the same in either order of import", async () => {
    const one = await profilesAfter([larkspur, juniper]);
    assert.deepEqual(await profilesAfter([juniper, larkspur]), one);
    assert.deepEqual(
      one.map(({ subject }) => subject),
      [
        {
          name: "Rosa Lind",
          names: undefined,
          birthDate: "1980-05-04",
        },
        {
          name: null,
          names: [
            { name: "Ro", use: "nickname" },
            { name: "Rosie", use: "temp" },
          ],
          birthDate: "1980-05-04",
        },
      ],
    );
    assert.equal(one[0]!.read.name, "Rosa Lind");
    assert.ok(one[0]!.read.contactParties);
    assert.equal(one[1]!.read.contactParties, undefined);
  });
});
