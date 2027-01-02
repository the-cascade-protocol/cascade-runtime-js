import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import {
  CorePod,
  type CorePodOptions,
  type Performed,
} from "../src/core-pod.js";
import { type Files, MemoryFiles } from "../src/files.js";
import { parseGraph } from "../src/graph.js";
import { randomId } from "../src/ids.js";
import { storeMatcherInputs } from "../src/matcher.js";
import { podStoreNode, storeKept } from "../src/node/store-kept.js";
import { OxigraphStore } from "../src/oxigraph-store.js";
import { References, RULE_LIST } from "../src/references.js";
import { replay } from "../src/replay.js";
import { CASCADE } from "../src/step.js";
import {
  layout,
  replayed,
  RUNTIME,
  APP,
  storyFrom,
  vocabulary,
} from "./vocabulary.js";

// An app opens a pod with the reference tables it carries, which may be newer, older or other than those the pod was
// last matched with. `open` adopts what the tables hold of the pod's series, and returns in `unheld` the versions they
// do not hold, so an app can say a newer app has been here.

const FEATURE = "runtime/opening.feature";
const JUDGMENT = `${CASCADE}Judgment`;
const ASSERTION = `${CASCADE}MatcherJudgmentAssertion`;
const newStore = (): OxigraphStore => new OxigraphStore();

/** A pod's options over the files, for the story's address and subject, its clock giving `now`. */
async function podOptions(
  pod: Files,
  story: { readonly address: string; readonly subject: string },
  references: () => Promise<References>,
  now: () => string,
): Promise<CorePodOptions> {
  return {
    runtime: RUNTIME,
    pod,
    address: story.address,
    subject: story.subject,
    title: "",
    vocabulary: await vocabulary(),
    layout: await layout(),
    newStore,
    time: { newId: randomId, now },
    importers: [],
    references,
    keptStore: await storeKept(),
  };
}

/** Each medication the pod holds, with the name a version of it states. */
async function drugNames(pod: Files): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  for (const path of await pod.list("")) {
    if (!(await layout()).loads(path)) continue;
    const graph = await parseGraph(
      (await pod.read(path)) ?? new Uint8Array(),
      pod.iri + path,
      newStore,
    );
    for (const [version, , name] of graph.match(
      undefined,
      `${CASCADE}drugName`,
    ))
      for (const record of graph.objects(
        version,
        "http://www.w3.org/ns/prov#specializationOf",
      ))
        names.set(record.value, name.value);
  }
  return names;
}

/** The files under `prefix` the last step of the replay wrote, as `[path, text]`. */
async function writtenUnder(
  done: Awaited<ReturnType<typeof replayed>>,
  prefix: string,
): Promise<[string, string][]> {
  const found: [string, string][] = [];
  for (const path of done.steps.at(-1)?.wrote ?? [])
    if (path.startsWith(prefix))
      found.push([path, new TextDecoder().decode(await done.pod.read(path))]);
  return found;
}

/** @rule runtime/opening.feature O1 */
describe("Opening a pod with tables other than the ones it was matched with · CorePod.open(), Performed.unheld", () => {
  describe("given tables that lack a series the pod was matched with", () => {
    let last: Awaited<ReturnType<typeof replayed>>["steps"][number] | undefined;
    let used: string[];

    before(async () => {
      const { folder, steps } = await replayed(
        FEATURE,
        "a pod made on the vector tables, opened with an app's, is judged by the app's tables and writes nothing of the vector tables",
      );
      last = steps.at(-1);
      const files = await vocabulary();
      const vector = await References.of(
        files,
        `${folder}/references/`,
        newStore,
        files,
      );
      used = vector
        .seriesOfKind(`${CASCADE}VaccineGroups`)
        .map((series) => vector.fallback(series))
        .sort();
    });

    it("returns the pod's versions of those series in `unheld`", () => {
      assert.deepEqual(last?.unheld, used);
    });

    it("opens, refusing nothing", () => {
      assert.deepEqual(
        [last?.step.happened.kind, last?.refused],
        ["open", undefined],
      );
    });
  });

  describe("given tables that list another version of the pod's rule list, on no line with it", () => {
    const other = "0b6f2c1e-9d4a-4e7b-8c3f-5a1d2e6b7f90";
    let rules: string;
    let last: Awaited<ReturnType<typeof replayed>>["steps"][number] | undefined;

    before(async () => {
      const { steps } = await replayed(
        FEATURE,
        "adopting describes each version after the pod's up to the adopted one",
        {
          source: async (files, folder) => {
            const app = await References.of(
              files,
              `${folder}/tables/app/`,
              newStore,
              files,
            );
            rules = app
              .fallback(await app.ruleList())
              .slice("urn:uuid:".length);
            const source = new MemoryFiles(files.iri);
            for (const path of await files.list(`${folder}/`)) {
              const bytes = (await files.read(path)) ?? new Uint8Array();
              await source.write(
                path,
                path === `${folder}/tables/app-later/references.ttl`
                  ? new TextEncoder().encode(
                      new TextDecoder().decode(bytes).replaceAll(rules, other),
                    )
                  : bytes,
              );
            }
            await source.write(
              `${folder}/tables/app-later/${other}.ttl`,
              (await files.read(`${folder}/tables/app/${rules}.ttl`)) ??
                (await files.read(`${RULE_LIST}${rules}.ttl`)) ??
                new Uint8Array(),
            );
            return source;
          },
        },
      );
      last = steps.at(-1);
    });

    it("returns the pod's version in `unheld`", () => {
      assert.deepEqual(last?.unheld, [`urn:uuid:${rules}`]);
    });

    it("opens, refusing nothing", () => {
      assert.deepEqual(
        [last?.step.happened.kind, last?.refused],
        ["open", undefined],
      );
    });
  });

  /** @rule runtime/matcher.feature M8 */
  describe("given a pod whose rule list neither the tables nor the vocabulary holds", () => {
    const MATCHED = "urn:uuid:7ce75db1-a1de-4849-9add-5a67f761ab4a";
    let held: string[][];
    let opened: Performed;
    let after: string[][];
    let again: Performed;
    let owed: readonly string[];

    /** The names of each medication entry's records, as the store reads the pod with the tables. */
    const medicines = async (
      pod: Files,
      tables: References,
    ): Promise<string[][]> => {
      const files = await vocabulary();
      const podLayout = await layout();
      const paths = (await pod.list("")).filter((path) =>
        podLayout.loads(path),
      );
      const names = await drugNames(pod);
      const { conformanceEntries } = await podStoreNode("conformanceEntries");
      const read = await conformanceEntries(pod, pod.iri, paths, {
        ...storeMatcherInputs(tables, files, false, newStore),
        layout: podLayout,
      });
      return (await read.of("medication"))
        .map((of) => of.map((record) => names.get(record) ?? record).sort())
        .sort();
    };

    before(async () => {
      const files = await vocabulary();
      // Gus says that two records are one medicine, and a later entry of his is left for the matcher.
      const { story, folder } = await storyFrom(
        "runtime/matcher.feature",
        "a person's Same over a matcher judgment's records leaves the matcher judgment for the finding to name",
      );
      const pod = new MemoryFiles(story.address);
      const { steps, stopped } = await replay({
        runtime: RUNTIME,
        app: APP,
        story: {
          ...story,
          steps: [
            ...story.steps.slice(0, -1),
            {
              name: "left-for-the-matcher",
              when: "2026-09-02T13:00:00Z",
              happened: {
                kind: "entry",
                file: "entries/ndc-and-product-code.ttl",
              },
            },
          ],
        },
        source: files,
        vocabulary: files,
        folder,
        title: "",
        pod,
        newStore,
        layout: await layout(),
        keptStore: await storeKept(),
      });
      assert.deepEqual(
        [stopped, steps.map(({ refused }) => refused).filter(Boolean)],
        [undefined, []],
      );
      const earlier = await References.of(
        files,
        `${folder}/tables/app-drugs/`,
        newStore,
        files,
      );
      // The app's tables as a later release ships them: the list the pod names is not in their index, nor its rows.
      const shipped = new MemoryFiles("https://tables.example/");
      const from = `${folder}/tables/app-drug-products/`;
      for (const path of await files.list(from)) {
        const bytes = (await files.read(path)) ?? new Uint8Array();
        if (path.includes(MATCHED.slice("urn:uuid:".length))) continue;
        await shipped.write(
          path.slice(from.length),
          path.endsWith("/references.ttl")
            ? new TextEncoder().encode(
                new TextDecoder()
                  .decode(bytes)
                  .replace(
                    / ;\s+prov:wasRevisionOf <urn:uuid:7ce75db1[^>]*>/,
                    "",
                  )
                  .replace(
                    /<urn:uuid:7ce75db1[^>]*> a prov:Entity[^.]*\.\n/,
                    "",
                  ),
              )
            : bytes,
        );
      }
      const later = await References.of(shipped, "", newStore, files);
      assert.equal(later.isVersion(MATCHED), false);
      held = await medicines(pod, earlier);
      let tick = Date.parse("2026-09-03T09:00:00Z");
      const core = new CorePod(
        await podOptions(
          pod,
          story,
          () => Promise.resolve(earlier),
          () => new Date((tick += 1000)).toISOString(),
        ),
      );
      const [april, march] = [...(await drugNames(pod))]
        .filter(([, name]) => name.startsWith("Lisinopril 10 mg"))
        .sort(([, a], [, b]) => (a < b ? -1 : 1))
        .map(([record]) => record);
      // The two fills the later list joins by their code, which he says are two medicines.
      const apart = await core.judge({
        name: "apart",
        base: pod.iri,
        bytes: new TextEncoder().encode(
          `@prefix cascade: <${CASCADE}> . @prefix prov: <http://www.w3.org/ns/prov#> .
<urn:uuid:5d0c4b1e-7a52-4c1f-9b0e-3f6a8d2c7e14> a cascade:Judgment ; cascade:verdict cascade:Different ;
  prov:hadMember <${march}> , <${april}> ; prov:wasAttributedTo <${story.subject}> ;
  prov:wasGeneratedBy [ prov:qualifiedAssociation [ prov:agent <${story.subject}> ; prov:hadRole cascade:PatientRole ] ] ;
  prov:generatedAtTime "2026-09-02T14:00:00Z"^^<http://www.w3.org/2001/XMLSchema#dateTime> .
<${story.subject}> a prov:Person .`,
        ),
      });
      assert.equal(apart.refused, undefined);
      opened = await core.open(later);
      await core.matchTheOwed();
      owed = await core.arrivalsNotTaken();
      after = await medicines(pod, later);
      again = await core.open(later);
    });

    it("opens, refusing nothing, and returns the pod's rule list in `unheld`", () => {
      assert.equal(opened.refused, undefined);
      assert.ok(opened.unheld?.includes(MATCHED));
    });

    it("keeps the joins the pod had and the person's answers, and joins what was owed", () => {
      const [amlodipine, pharmacy] = [
        "amlodipine 5 MG Oral Tablet",
        "Amlodipine 5 mg tablet, pharmacy",
      ];
      const kept = [
        ["Lisinopril 10 mg, April"],
        ["Lisinopril 10 mg, March"],
        ["Lisinopril", "Lisinopril tablets"],
        ["Metformin 500 mg, list", "metformin 500 MG Oral Tablet"],
      ];
      assert.deepEqual(held, [[pharmacy], ...kept, [amlodipine]]);
      assert.deepEqual(after, [[pharmacy, amlodipine], ...kept]);
      assert.deepEqual(owed, []);
    });

    it("writes nothing when it is opened again", () => {
      assert.deepEqual([again.refused, again.wrote], [undefined, []]);
    });
  });

  describe("given tables with no rule list", () => {
    let refused: string | undefined;
    let matched: string | undefined;

    before(async () => {
      const files = await vocabulary();
      const { story, folder } = await storyFrom(
        FEATURE,
        "opening again with the same tables writes nothing",
      );
      const app = await References.of(
        files,
        `${folder}/tables/app/`,
        newStore,
        files,
      );
      const empty = new MemoryFiles("https://tables.example/");
      await empty.write("references.ttl", new Uint8Array());
      const pod = new CorePod(
        await podOptions(
          new MemoryFiles(story.address),
          story,
          () => Promise.resolve(app),
          () => "2026-07-01T09:00:00Z",
        ),
      );
      await pod.create();
      refused = (await pod.open(await References.of(empty, "", newStore)))
        .refused;
      matched = (await pod.match()).refused;
    });

    it("refuses the open", () => {
      assert.ok(refused, "the open was not refused");
    });

    it("leaves the pod able to run its matcher with the tables it had", () => {
      assert.equal(matched, undefined);
    });
  });

  /** @rule runtime/matcher.feature M9 */
  describe("when the clock moves between an open's judgments", () => {
    let refused: string | undefined;
    let wrote: number;
    let judgments: string[];

    before(async () => {
      const files = await vocabulary();
      const { story, folder } = await storyFrom(
        FEATURE,
        "a rule list the pod names that M11 now refuses joins nothing, so the adopted rule list judges every pair, and finds each matcher judgment asserted with the query it runs",
      );
      const pod = new MemoryFiles(story.address);
      await replay({
        runtime: RUNTIME,
        app: APP,
        story: { ...story, steps: story.steps.slice(0, -1) },
        source: files,
        vocabulary: files,
        folder,
        title: "",
        pod,
        newStore,
        layout: await layout(),
        keptStore: await storeKept(),
      });
      const tables = (name: string) =>
        References.of(files, `${folder}/tables/${name}/`, newStore, files);
      let tick = Date.parse("2026-07-03T09:00:00Z");
      const reopened = new CorePod(
        await podOptions(
          pod,
          story,
          () => tables("app"),
          () => new Date(tick++).toISOString(),
        ),
      );
      const opened = await reopened.open(await tables("app-new-rules"));
      refused = opened.refused;
      wrote = opened.wrote.length;
      judgments = [];
      for (const path of opened.wrote) {
        const { triples } = await parseGraph(
          (await pod.read(path)) ?? new Uint8Array(),
          pod.iri + path,
          newStore,
        );
        if (
          triples.some(
            ([, , object]) =>
              object.value === JUDGMENT || object.value === ASSERTION,
          )
        )
          judgments.push(path);
      }
    });

    it("writes no judgment and no assertion for a matcher judgment the pod already holds", () => {
      assert.deepEqual([refused, wrote > 0, judgments], [undefined, true, []]);
    });
  });
});

describe("Naming which versions a pod names that the tables do not hold · CorePod.unheldTableVersions()", () => {
  it("returns the version a pod names of a series when the tables hold only the version it revises", async () => {
    const pod = new MemoryFiles("https://pod.example/");
    await pod.write(
      "judgments/matcher-judgment.ttl",
      new TextEncoder().encode(`@prefix cascade: <${CASCADE}> .
@prefix pav: <http://purl.org/pav/> .
@prefix prov: <http://www.w3.org/ns/prov#> .
<urn:x:map> a cascade:ReferenceSeries ; cascade:tableKind cascade:ProductIngredients .
<urn:x:map-1> prov:specializationOf <urn:x:map> ; pav:version "1" .
<urn:x:map-2> prov:specializationOf <urn:x:map> ; pav:version "2" ; prov:wasRevisionOf <urn:x:map-1> .
<urn:x:matcher-judgment> a cascade:Judgment ; cascade:verdict cascade:Same ; prov:wasAttributedTo cascade:CascadeMatcher ;
    cascade:matcherRule cascade:SameMappedCodeRule ; prov:wasDerivedFrom <urn:x:map-1> ; prov:hadMember <urn:x:a> , <urn:x:b> .
<urn:x:assertion> a cascade:MatcherJudgmentAssertion ; cascade:assertedJudgment <urn:x:matcher-judgment> .
`),
    );
    // Tables that hold version 1 of the series and nothing else.
    const held = {
      seriesOf: (version: string) =>
        version === "urn:x:map-1" ? "urn:x:map" : undefined,
    } as unknown as References;
    const core = new CorePod(
      await podOptions(
        pod,
        {
          address: "https://pod.example/",
          subject: "urn:uuid:7c2d9e41-5a8b-4f36-b0e2-9d1a4c6f8e53",
        },
        () => Promise.resolve(held),
        () => "2026-02-01T08:00:00Z",
      ),
    );
    assert.deepEqual(await core.unheldTableVersions(), ["urn:x:map-2"]);
  });
});

/** @rule runtime/naming.feature N15 */
describe("Writing the same files in two pods taken through the same steps · CorePod.open()", () => {
  let released: Awaited<ReturnType<typeof replayed>>[];
  let matched: Awaited<ReturnType<typeof replayed>>[];

  before(async () => {
    const twice = (feature: string, example: string) =>
      Promise.all([0, 1].map(() => replayed(feature, example)));
    [released, matched] = await Promise.all([
      twice(
        "runtime/naming.feature",
        "adopting a release that declares R4 wrong retracts the assertions of R4's two matcher judgments before the open's matcher runs, and neither matcher judgment counts nor lapses",
      ),
      twice(
        "runtime/matcher.feature",
        'opening a pod matched under version "0" with version 21 files one finding naming the matcher judgments of the rule version 21 changed that it did not file again',
      ),
    ]);
  });

  it("writes a release's two retractions under the same paths, with the same bytes, in both", async () => {
    const [first = [], second] = await Promise.all(
      released.map((done) => writtenUnder(done, "judgments/retractions/")),
    );
    assert.equal(first.length, 2);
    assert.deepEqual(second, first);
  });

  it("writes the finding of matcher judgments no longer reached under the same path, with the same bytes, in both", async () => {
    const [first = [], second] = await Promise.all(
      matched.map((done) => writtenUnder(done, "findings/")),
    );
    assert.equal(first.length, 1);
    assert.deepEqual(second, first);
  });
});
