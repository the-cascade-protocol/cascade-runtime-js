import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MemoryFiles } from "@cascade-runtime/runtime";
import { parseReference, type ReferenceMarker } from "@cascade-runtime/runtime";
import { Reads } from "../src/index.js";
import { newPodStore, PodIndex } from "../src/node.js";
import { ShortReferences } from "../src/short-references.js";
import { ADDRESS } from "./fixtures.js";

// What the store keeps of the short references of the vocabulary's runtime/short-references.feature: each thing's id, found
// by its kind, marker and id as bytes, and the fault of two things of one kind sharing one (R6). The names are made up.

const PREFIXES = `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> . @prefix prov: <http://www.w3.org/ns/prov#> .
@prefix pav: <http://purl.org/pav/> . @prefix oa: <http://www.w3.org/ns/oa#> . `;

const ALLERGY = "urn:uuid:25a4876c-740b-8654-81ef-adf78e45f6d2";
const ALLERGY_VERSION =
  "ni:///sha-256;mlP4M3MU6FDEoeHJF6GRr-LuhBzOMUoqUdvgpoWlI18";
const OTHER_VERSION =
  "ni:///sha-256;BMVJZrtTlT-XS2y6CvRWFW3r9Pi9GmNMlC-jzs1doZs";
const DOCUMENT = "ni:///sha-256;K96dQ7NMCx_qaokgjdYAocBi7_dSJVtKQmYSfWR4rRc";
const SUBJECT = "urn:uuid:7c2d9e41-5a8b-4f36-b0e2-9d1a4c6f8e53";
const RELATED = "urn:uuid:143730b3-312d-8238-842b-750e73ed9da6";
const JUDGMENT = "urn:uuid:d356363e-e8cb-4420-93f8-1846894d87f2";
const ANNOTATION = "urn:uuid:0b664034-d65f-4afe-bfba-06def43af1a6";
// A source's patient, which a version names and no file describes; and a revision, whose hash gives the allergy's id.
const PROFILE = "urn:uuid:428ff610-55f5-8b55-8661-4540e8cb2517";
const REVISION = "ni:///sha-256;JaSHbHQLAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRo";

/** A store taking the Turtle files given, one take for each, in order. */
async function taken(...files: readonly (readonly [string, string])[]) {
  const pod = new MemoryFiles(ADDRESS);
  const index = new PodIndex(newPodStore(), pod, ADDRESS);
  for (const [path, turtle] of files) {
    await pod.write(path, new TextEncoder().encode(PREFIXES + turtle));
    await index.take([path]);
  }
  return index;
}

/** The reference `text` points at, as the store answers it. */
const pointedAt = (index: PodIndex, text: string) => {
  const parsed = parseReference(text);
  assert.ok(parsed, `${text} is no reference`);
  return index.references.resolve(parsed);
};

const THINGS: readonly (readonly [string, string])[] = [
  ["records/allergy.ttl", `<${ALLERGY}> a cascade:AllergyOrIntolerance .`],
  [
    "records/allergy-version.ttl",
    `<${ALLERGY_VERSION}> prov:specializationOf <${ALLERGY}> ; cascade:patient <${PROFILE}> .`,
  ],
  [
    "records/allergy-revision.ttl",
    `<${REVISION}> a cascade:Revision ; cascade:revisionOf <${ALLERGY}> ; cascade:version <${ALLERGY_VERSION}> .`,
  ],
  [
    "provenance/document.ttl",
    `<${DOCUMENT}> pav:retrievedFrom <https://hospital.example/> .`,
  ],
  [
    "people/people.ttl",
    `<${SUBJECT}> a cascade:Subject . <${RELATED}> a cascade:RelatedPerson .`,
  ],
  ["judgments/one.ttl", `<${JUDGMENT}> a cascade:Judgment .`],
  ["annotations/one.ttl", `<${ANNOTATION}> a oa:Annotation .`],
];

describe("The store gives each kind of thing the reference its name works out · ShortReferences", () => {
  it("points a reference at what it is, whatever order the files came in", async () => {
    for (const files of [THINGS, [...THINGS].reverse()]) {
      const index = await taken(...files);
      for (const [text, is, iri] of [
        ["allergy@r:25a4876c740b", "record", ALLERGY],
        ["allergy@v:9a53f8337314", "version", ALLERGY_VERSION],
        ["doc:2bde9d43b34c", "document", DOCUMENT],
        ["person:7c2d9e415a8b", "person", SUBJECT],
        ["person:143730b3312d", "person", RELATED],
        ["judgment:d356363ee8cb", "judgment", JUDGMENT],
        ["annotation:0b664034d65f", "annotation", ANNOTATION],
        ["patient-profile:428ff61055f5", "profile", PROFILE],
        ["revision:25a4876c740b", "revision", REVISION],
      ] as const) {
        const kind = text.split(/[@:]/)[0];
        assert.deepEqual(
          pointedAt(index, text),
          {
            iri,
            kind,
            is,
            ...(is === "version" && { record: ALLERGY }),
          },
          text,
        );
        assert.equal(index.references.of(iri), text);
      }
    }
  });

  it("never makes a profile of the subject or a related person a version names, whichever file is taken first", async () => {
    const named = [
      "records/version.ttl",
      `<${ALLERGY}> a cascade:AllergyOrIntolerance . <${ALLERGY_VERSION}> prov:specializationOf <${ALLERGY}> ; cascade:patient <${SUBJECT}> . <${OTHER_VERSION}> prov:specializationOf <${ALLERGY}> ; cascade:patient <${RELATED}> .`,
    ] as const;
    const people = [
      "people/people.ttl",
      `<${SUBJECT}> a cascade:Subject . <${RELATED}> a cascade:RelatedPerson .`,
    ] as const;
    for (const files of [
      [named, people],
      [people, named],
    ]) {
      const index = await taken(...files);
      assert.equal(index.references.of(SUBJECT), "person:7c2d9e415a8b");
      assert.equal(index.references.of(RELATED), "person:143730b3312d");
      assert.equal(pointedAt(index, "patient-profile:7c2d9e415a8b"), undefined);
      assert.equal(pointedAt(index, "patient-profile:143730b3312d"), undefined);
    }
  });

  it("finds nothing for a reference of the wrong kind or marker, or a name that is not held", async () => {
    const index = await taken(...THINGS);
    for (const text of [
      "allergy@v:25a4876c740b",
      "allergy@r:9a53f8337314",
      "condition@r:25a4876c740b",
      "allergy@e:25a4876c740b",
      "person:25a4876c740b",
      "patient-profile:25a4876c740b",
      "revision:428ff61055f5",
      "allergy@r:000000000000",
    ])
      assert.equal(pointedAt(index, text), undefined, text);
    assert.equal(
      index.references.of("urn:uuid:ffffffff-0000-4000-8000-000000000000"),
      undefined,
    );
  });

  it("compares an id as bytes: the same id in capitals is a different one", async () => {
    const index = await taken(...THINGS);
    assert.ok(pointedAt(index, "allergy@r:25a4876c740b"));
    assert.equal(
      index.references.resolve({
        kind: "allergy",
        marker: "r" as ReferenceMarker,
        id: "25A4876C740B",
      }),
      undefined,
    );
  });

  it("points nowhere with a reference two things of one kind share, and refuses neither", async () => {
    // The first 12 digits of each pair agree: two allergies, the subject and a related person, two patient profiles and
    // two revisions.
    const index = await taken(...THINGS, [
      "records/clash.ttl",
      `<urn:uuid:25a4876c-740b-4a1d-93e7-6c0b2f8d5e14> a cascade:AllergyOrIntolerance .
       <urn:uuid:7c2d9e41-5a8b-8e61-a4f9-0b2c6d8e1a37> a cascade:RelatedPerson .
       <urn:uuid:25a4876c-740b-4a1d-93e7-6c0b2f8d5e15> a cascade:ProblemOrDiagnosis .
       <urn:uuid:428ff610-55f5-4a1d-93e7-6c0b2f8d5e14> a cascade:PatientProfile .
       <ni:///sha-256;JaSHbHQLAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA> a cascade:Revision .`,
    ]);
    assert.equal(pointedAt(index, "allergy@r:25a4876c740b"), undefined);
    assert.equal(pointedAt(index, "person:7c2d9e415a8b"), undefined);
    assert.equal(index.references.of(ALLERGY), undefined);
    assert.equal(index.references.of(SUBJECT), undefined);
    assert.equal(pointedAt(index, "patient-profile:428ff61055f5"), undefined);
    assert.equal(pointedAt(index, "revision:25a4876c740b"), undefined);
    assert.equal(index.references.of(PROFILE), undefined);
    assert.equal(index.references.of(REVISION), undefined);
    // The review reports each clash: the reference, and the full names of the things that share it.
    assert.deepEqual(
      index.reads
        .review()
        .filter(({ kind }) => kind === "reference-clash")
        .map(({ about, names }) => [about, names.map(({ iri }) => iri)]),
      [
        [
          "allergy@r:25a4876c740b",
          ["urn:uuid:25a4876c-740b-4a1d-93e7-6c0b2f8d5e14", ALLERGY],
        ],
        [
          "patient-profile:428ff61055f5",
          ["urn:uuid:428ff610-55f5-4a1d-93e7-6c0b2f8d5e14", PROFILE],
        ],
        [
          "person:7c2d9e415a8b",
          [SUBJECT, "urn:uuid:7c2d9e41-5a8b-8e61-a4f9-0b2c6d8e1a37"],
        ],
        [
          "revision:25a4876c740b",
          [
            "ni:///sha-256;JaSHbHQLAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
            REVISION,
          ],
        ],
      ],
    );
    // The same id under another kind is no clash, and a record of another id is untouched.
    assert.equal(
      pointedAt(index, "condition@r:25a4876c740b")?.iri,
      "urn:uuid:25a4876c-740b-4a1d-93e7-6c0b2f8d5e15",
    );
    assert.ok(pointedAt(index, "allergy@v:9a53f8337314"));
  });

  it("finds the profiles of a take by the files it loaded, never by walking every patient of the pod", async () => {
    const store = newPodStore();
    const asked: string[] = [];
    const spy = new Proxy(store.db, {
      get: (target, key) =>
        key === "prepare"
          ? (sql: string) => (asked.push(sql), target.prepare(sql))
          : Reflect.get(target, key).bind?.(target),
    });
    new PodIndex(store, new MemoryFiles(ADDRESS), ADDRESS);
    new ShortReferences(spy);
    const patients = asked.find((sql) =>
      sql.includes("SELECT DISTINCT patient"),
    );
    assert.ok(patients);
    const plan = store.db
      .prepare(`EXPLAIN QUERY PLAN ${patients}`)
      .all(0)
      .map((row) => String(row["detail"]))
      .join("\n");
    assert.match(plan, /USING (COVERING )?INDEX version_file/);
    assert.doesNotMatch(plan, /version_patient/);
  });

  it("gives the review item of an unanswered patient profile the two bodies that answer it, and that of a related person a version names none", async () => {
    const SECOND = "urn:uuid:9a53f833-7314-4e1b-b8c6-3f2d1a0e5c47";
    const OTHER_SUBJECT = "urn:uuid:5e0b8d27-3c61-4a94-8f12-d7b6a3c09e48";
    const SECOND_VERSION =
      "ni:///sha-256;CMVJZrtTlT-XS2y6CvRWFW3r9Pi9GmNMlC-jzs1doZs";
    const SECOND_REVISION =
      "ni:///sha-256;KaSHbHQLAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRo";
    const store = newPodStore();
    const pod = new MemoryFiles(ADDRESS);
    const index = new PodIndex(store, pod, ADDRESS);
    const files = [
      ...THINGS,
      [
        "records/second.ttl",
        `<${SECOND}> a cascade:AllergyOrIntolerance . <${SECOND_VERSION}> prov:specializationOf <${SECOND}> ; cascade:patient <${RELATED}> .
         <${SECOND_REVISION}> a cascade:Revision ; cascade:revisionOf <${SECOND}> ; cascade:version <${SECOND_VERSION}> .`,
      ],
    ] as const;
    for (const [path, turtle] of files)
      await pod.write(path, new TextEncoder().encode(PREFIXES + turtle));
    await index.take(files.map(([path]) => path));
    const body = (verdict: string) => ({
      verdict,
      subject: "person:7c2d9e415a8b",
      members: ["patient-profile:428ff61055f5"],
    });
    assert.deepEqual(
      new Reads(store.db)
        .review()
        .filter(({ kind }) => kind === "profile-unanswered")
        .map(({ aboutRef, answers }) => [aboutRef, answers]),
      [
        ["person:143730b3312d", undefined],
        [
          "patient-profile:428ff61055f5",
          { isMe: body("about"), notMe: body("notAbout") },
        ],
      ],
    );
    // Where two people are the pod's subjects, which one a body would say it for is no one's to choose.
    await pod.write(
      "people/other.ttl",
      new TextEncoder().encode(
        `${PREFIXES}<${OTHER_SUBJECT}> a cascade:Subject .`,
      ),
    );
    await index.take(["people/other.ttl"]);
    assert.deepEqual(
      new Reads(store.db)
        .review()
        .filter(({ kind }) => kind === "profile-unanswered")
        .map(({ answers }) => answers),
      [undefined, undefined],
    );
  });

  it("keeps nothing of a step that fails", async () => {
    const pod = new MemoryFiles(ADDRESS);
    const index = new PodIndex(newPodStore(), pod, ADDRESS);
    const paths = THINGS.slice(0, 2).map(([path]) => path);
    for (const [path, turtle] of THINGS.slice(0, 2))
      await pod.write(path, new TextEncoder().encode(PREFIXES + turtle));
    await assert.rejects(
      index.store.step(async () => {
        await index.take(paths);
        assert.ok(pointedAt(index, "allergy@r:25a4876c740b"));
        assert.ok(pointedAt(index, "allergy@v:9a53f8337314"));
        throw new Error("the step fails");
      }),
    );
    assert.equal(pointedAt(index, "allergy@r:25a4876c740b"), undefined);
    assert.equal(pointedAt(index, "allergy@v:9a53f8337314"), undefined);
  });
});
