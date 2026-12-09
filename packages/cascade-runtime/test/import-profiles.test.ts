import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { openPod, ownerAbout, type Pod } from "cascade-runtime";
import { kitDownload } from "cascade-runtime/fixtures";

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
    const done = await pod.import(await another(), { claimProfiles: [] });
    assert.equal(done.refused, undefined, done.refused);
    return done;
  };
  before(async () => {
    folder = await mkdtemp(join(tmpdir(), "import-profiles-"));
    summary = await readFile(
      await kitDownload(KIT, "kestrel-harbor-health-summary.xml"),
      "utf8",
    );
    pod = await openPod();
  });
  after(async () => {
    await pod.close();
    await rm(folder, { recursive: true, force: true });
  });

  it("lists the profile as disclaimed once her NotAbout answers it, and as held back once her About stands against it", async () => {
    const { unclaimedProfiles } = await imported();
    assert.equal(unclaimedProfiles.length, 1);
    const [profile] = unclaimedProfiles as [string];
    await pod.judge(ownerNotAbout(pod, profile));
    const disclaimed = await imported();
    await pod.judge(ownerAbout(pod, profile));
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
    const fresh = await openPod();
    try {
      const path = await another();
      const before = await fresh.look(path);
      const done = await fresh.import(path, {
        claimProfiles: (named) => named,
      });
      assert.equal(done.refused, undefined, done.refused);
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
