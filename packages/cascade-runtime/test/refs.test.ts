import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { openPod, type Pod } from "cascade-runtime";
import { kitDownload } from "cascade-runtime/fixtures";
import { checkedPod } from "./answers.js";
import { APP, openWithSession, subjectSession, written } from "./writing.js";

// Priya's kit (the same pod as pod-store.test.ts): Kestrel Harbor sends her aspirin allergy through Apple Health (E2) and as a
// C-CDA (E3). Each thing is reached through what a read returns, and cited by the reference the pod gives it.

const KIT = "priya-natarajan";

describe("A pod gives its things short references, and checks the ones an app or a model cites · pod.refs", () => {
  let pod: Pod;
  /** What an allergy's entry, its record, that record's version and a document it came from read as. */
  let entry: string;
  let record: string;
  let version: string;
  let document: string;
  /** The patient profile the imports named and the claims answered, and the first revision of the record. */
  let profile: string;
  let revision: string;
  before(async () => {
    pod = await checkedPod(await openPod(undefined, { app: APP }));
    const session = await subjectSession(pod);
    for (const download of [
      join(await kitDownload(KIT, "x-e2"), "apple_health_export"),
      await kitDownload(KIT, "kestrel-harbor-health-summary.xml"),
    ]) {
      written(
        await session.import(download, {
          match: false,
          claimProfiles: (named) => named,
        }),
      );
    }
    entry =
      pod.store.entries({ kind: "allergy", fields: ["id"] }).items[0]?.id ?? "";
    const [member] = pod.store.entry(entry)?.members ?? [];
    record = member?.record ?? "";
    version = member?.version ?? "";
    document =
      pod.store.imports().items.flatMap((each) => each.documents)[0] ?? "";
    profile = pod.store.subjects()[0]?.profiles[0]?.id ?? "";
    revision =
      pod.store.record(record, { history: true })?.revisions?.[0]?.id ?? "";
    assert.ok(
      entry && record && version && document && profile && revision,
      "the pod reads no allergy, profile or revision",
    );
  });
  after(() => pod.close());

  const ref = (name: string): string => {
    const reference = pod.refs.of(name);
    assert.ok(reference, `${name} has no reference`);
    return reference;
  };

  it("gives a record, a version, an entry, a document, the subject, a patient profile and a revision each a reference that resolves back to it", () => {
    const refs = [
      record,
      version,
      entry,
      document,
      pod.subject,
      profile,
      revision,
    ].map(ref);
    assert.deepEqual(
      refs.map((each) => each.replace(/:[0-9a-f]{12}$/, "")),
      [
        "allergy@r",
        "allergy@v",
        "allergy@e",
        "doc",
        "person",
        "patient-profile",
        "revision",
      ],
    );
    assert.deepEqual(pod.refs.resolve(refs), [
      { iri: record, kind: "allergy", is: "record" },
      { iri: version, kind: "allergy", is: "version", record },
      { iri: entry, kind: "allergy", is: "entry" },
      { iri: document, kind: "doc", is: "document" },
      { iri: pod.subject, kind: "person", is: "person" },
      { iri: profile, kind: "patient-profile", is: "profile" },
      { iri: revision, kind: "revision", is: "revision" },
    ]);
    // The reads hand them out: the profile of `subjects`, the revision of `record`'s history and of its current one.
    const read = pod.store.record(record, { history: true });
    assert.equal(pod.store.subjects()[0]?.profiles[0]?.ref, refs[5]);
    assert.equal(read?.revisions?.[0]?.ref, refs[6]);
    assert.equal(
      read?.current?.revisionRef,
      pod.refs.of(read?.current?.revision ?? ""),
    );
    const written = pod.store
      .imports()
      .items.flatMap(({ id }) => pod.store.import(id)?.records ?? [])
      .find((each) => each.revision === revision);
    assert.equal(written?.revisionRef, refs[6]);
    assert.deepEqual(pod.refs.resolve(refs[0] ?? ""), {
      iri: record,
      kind: "allergy",
      is: "record",
    });
    // A read that takes a full name takes the reference too; one that points at nothing, or at another sort of thing, is as unknown as a name.
    assert.deepEqual(pod.store.entry(refs[2] ?? ""), pod.store.entry(entry));
    assert.deepEqual(pod.store.record(refs[0] ?? ""), pod.store.record(record));
    assert.ok(pod.store.record(record));
    for (const given of [refs[1], "allergy@r:000000000000", refs[2]])
      assert.equal(pod.store.record(given ?? ""), undefined, given);
  });

  it("hands out the reference of a patient profile no one has answered yet, which resolves back to it", async () => {
    const { pod: unclaimed, session } = await openWithSession();
    try {
      written(
        await session.import(
          join(await kitDownload(KIT, "x-e2"), "apple_health_export"),
          { match: false },
        ),
      );
      const item = unclaimed.store
        .review()
        .find(({ kind }) => kind === "profile-unanswered");
      assert.ok(item?.aboutRef, "the review lists no unanswered profile");
      assert.equal(item.names[0]?.ref, item.aboutRef);
      assert.deepEqual(unclaimed.refs.resolve(item.aboutRef), {
        iri: item.about,
        kind: "patient-profile",
        is: "profile",
      });
    } finally {
      await unclaimed.close();
    }
  });

  it("gives a name it holds nothing under no reference", () => {
    assert.equal(
      pod.refs.of("urn:uuid:ffffffff-0000-4000-8000-000000000000"),
      undefined,
    );
    assert.equal(pod.refs.of(ref(record)), undefined);
  });

  it("answers `check` with exactly the references that are not valid, each once, in the order given", () => {
    const real = ref(record);
    const id = real.slice(-12);
    const wrong: readonly (readonly [string, string])[] = [
      ["badly written: no marker on a record's kind", `allergy:${id}`],
      ["badly written: capitals", real.toUpperCase()],
      ["badly written: 11 characters", real.slice(0, -1)],
      ["unknown: nothing of this id", "allergy@r:000000000000"],
      ["wrong kind: a condition's word for an allergy", `condition@r:${id}`],
      ["wrong marker: a version's for a record", `allergy@v:${id}`],
      ["wrong marker: an entry's for a record", `allergy@e:${id}`],
      ["a kind that waits: msg", `msg:${id}`],
      [
        "a marker on a patient profile",
        `patient-profile@r:${ref(profile).slice(-12)}`,
      ],
      [
        "a profile's id under the revision kind",
        `revision:${ref(profile).slice(-12)}`,
      ],
      ["profile as a word", `profile:${ref(profile).slice(-12)}`],
      ["a full name", record],
      ["a bracketed reference", `[${real}]`],
      ["empty", ""],
    ];
    const valid = [
      real,
      ref(version),
      ref(entry),
      ref(document),
      ref(profile),
      ref(revision),
    ];
    const mix = [
      ...valid,
      ...wrong.map(([, text]) => text),
      real,
      ...wrong.map(([, text]) => text),
    ];
    assert.deepEqual(
      pod.refs.check(mix).invalid,
      wrong.map(([, text]) => text),
    );
    assert.deepEqual(pod.refs.check([]), { invalid: [] });
    assert.deepEqual(pod.refs.check(valid), { invalid: [] });
  });

  it("finds each `[reference]` of a text with where its brackets are, a badly written one too", () => {
    const real = ref(record);
    const text = `Her allergy [${real}] was seen, not [allergy:${real.slice(-12)}], nor [it].`;
    const found = pod.refs.find(text);
    assert.deepEqual(
      found.map(({ reference }) => reference),
      [real, `allergy:${real.slice(-12)}`],
    );
    for (const { reference, start, end } of found)
      assert.equal(text.slice(start, end), `[${reference}]`);
    assert.deepEqual(pod.refs.check(found.map(({ reference }) => reference)), {
      invalid: [`allergy:${real.slice(-12)}`],
    });
  });

  it("stops pointing an entry's reference at anything once the matcher joins it into another, and keeps its records' and versions' (R5)", async () => {
    const entries = pod.store.entries({
      kind: "allergy",
      fields: ["id"],
    }).items;
    assert.equal(entries.length, 2);
    const members = entries.flatMap(
      (each) => pod.store.entry(each.id ?? "")?.members ?? [],
    );
    const named = [
      ...entries.map(({ id }) => id ?? ""),
      ...members.flatMap(({ record, version }) => [record, version ?? ""]),
    ].map((name) => pod.refs.of(name) ?? "");
    assert.ok(named.every((each) => each !== ""));
    assert.deepEqual(pod.refs.check(named), { invalid: [] });
    const matched = await pod.match();
    assert.equal(matched.refused, undefined, matched.refused);
    assert.equal(pod.store.entries({ kind: "allergy" }).items.length, 1);
    const [first, second, ...kept] = named;
    assert.equal(pod.refs.check([first ?? "", second ?? ""]).invalid.length, 1);
    assert.deepEqual(pod.refs.check(kept), { invalid: [] });
  });
});
