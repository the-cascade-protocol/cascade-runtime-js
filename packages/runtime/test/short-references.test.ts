import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { parseGraph } from "../src/graph.js";
import { OxigraphStore } from "../src/oxigraph-store.js";
import {
  idOf,
  kindOfClass,
  parseReference,
  referenceOf,
  REFERENCE_KINDS,
  type ReferenceMarker,
  referencesIn,
} from "../src/short-references.js";
import { vocabulary } from "./vocabulary.js";

// The vectors of the vocabulary's runtime/short-references.feature (tests/vectors/references/vectors.json), which every
// runtime reproduces, and the kind words the ontology gives its classes (`cascade:refKind`).

interface Vectors {
  readonly kinds: {
    readonly marked: readonly string[];
    readonly unmarked: readonly string[];
    readonly held: readonly string[];
  };
  readonly valid: readonly {
    reference: string;
    kind: string;
    marker: string | null;
    id: string;
  }[];
  readonly invalid: readonly { text: string; why: string }[];
  readonly ids: readonly { name: string; id: string; why: string }[];
  readonly noReference: readonly { name: string; why: string }[];
  readonly clashes: readonly {
    kind: string;
    marker?: string;
    names: readonly string[];
    reference: string;
    why: string;
  }[];
  readonly noClash: readonly {
    why: string;
    references: readonly { reference: string; name: string }[];
  }[];
}

describe("A short reference is worked out from a name, and read back, as the vocabulary's vectors say · short-references", () => {
  let vectors: Vectors;
  before(async () => {
    const files = await vocabulary();
    const bytes = await files.read("tests/vectors/references/vectors.json");
    assert.ok(bytes, "the vocabulary holds no reference vectors");
    vectors = JSON.parse(new TextDecoder().decode(bytes)) as Vectors;
  });

  it("gives each name the id its form says, and a name of no form none", () => {
    for (const { name, id, why } of vectors.ids)
      assert.equal(idOf(name), id, `${name}: ${why}`);
    for (const { name, why } of vectors.noReference)
      assert.equal(idOf(name), undefined, `${JSON.stringify(name)}: ${why}`);
  });

  it("reads a valid reference as its kind, marker and id, and refuses every text the vectors list", () => {
    for (const { reference, kind, marker, id } of vectors.valid)
      assert.deepEqual(
        parseReference(reference),
        { kind, marker, id },
        reference,
      );
    for (const { text, why } of vectors.invalid)
      assert.equal(parseReference(text), undefined, `${text}: ${why}`);
  });

  it("gives the names of a clash one reference, and those of a no-clash each its own", () => {
    for (const { kind, marker, names, reference, why } of vectors.clashes) {
      assert.deepEqual(
        names.map((name) =>
          referenceOf(name, kind, marker as ReferenceMarker | undefined),
        ),
        names.map(() => reference),
        why,
      );
      assert.equal(new Set(names).size, names.length, why);
    }
    for (const { references, why } of vectors.noClash) {
      for (const { reference, name } of references) {
        const { kind, marker } = parseReference(reference) ?? {};
        assert.equal(
          referenceOf(name, kind ?? "", marker ?? undefined),
          reference,
          why,
        );
      }
      assert.equal(
        new Set(references.map(({ reference }) => reference)).size,
        references.length,
        why,
      );
    }
  });

  it("makes a reference of a name and a kind, with the marker its kind takes and no other", () => {
    const record = "urn:uuid:25a4876c-740b-8654-81ef-adf78e45f6d2";
    assert.equal(referenceOf(record, "allergy", "r"), "allergy@r:25a4876c740b");
    assert.equal(referenceOf(record, "judgment"), "judgment:25a4876c740b");
    for (const [kind, marker] of [
      ["allergy", undefined],
      ["judgment", "r"],
      ["msg", undefined],
      ["related-person", undefined],
    ] as const)
      assert.equal(
        referenceOf(record, kind, marker),
        undefined,
        `${kind}${marker === undefined ? "" : `@${marker}`}`,
      );
    assert.equal(referenceOf("urn:cascade:output-0", "judgment"), undefined);
  });

  it("holds the kind words of the vectors, and the classes the ontology gives each", async () => {
    assert.deepEqual(
      [...REFERENCE_KINDS].filter(([, { marked }]) => marked).map(([k]) => k),
      vectors.kinds.marked,
    );
    assert.deepEqual(
      [...REFERENCE_KINDS]
        .filter(([, { marked }]) => !marked)
        .map(([k]) => k)
        .sort(),
      [...vectors.kinds.unmarked].sort(),
    );
    for (const word of vectors.kinds.held)
      assert.ok(!REFERENCE_KINDS.has(word), `${word} waits for its kind`);
    const files = await vocabulary();
    const ontology = await parseGraph(
      (await files.read("ontologies/cascade.ttl")) ?? new Uint8Array(),
      `${files.iri}ontologies/cascade.ttl`,
      () => new OxigraphStore(),
    );
    const refKind = "https://ns.cascadeprotocol.org/cascade#refKind";
    const given = ontology.triples
      .filter(([, predicate]) => predicate.value === refKind)
      .map(([cls, , word]) => [cls.value, word.value] as const);
    const held = [...REFERENCE_KINDS].flatMap(([word, { classes }]) =>
      classes.map((cls) => [cls, word] as const),
    );
    assert.deepEqual(held.sort(), given.sort());
    for (const [cls, word] of given) assert.equal(kindOfClass(cls), word);
  });

  it("finds each bracketed reference of a text with where it is, the shape of one that is badly written too", () => {
    const text =
      "Peanut [allergy@r:25a4876c740b] and [see below] not [allergy:25a4876c740b], [https://x.example/a], [judgment:0f3c88e1a7b4]";
    const found = referencesIn(text);
    assert.deepEqual(
      found.map(({ reference }) => reference),
      [
        "allergy@r:25a4876c740b",
        "allergy:25a4876c740b",
        "judgment:0f3c88e1a7b4",
      ],
    );
    for (const { reference, start, end } of found)
      assert.equal(text.slice(start, end), `[${reference}]`);
    // Four citations the vectors list as invalid, each badly written in its own way, are all found.
    const bad =
      "[allergy@r:25a4876c-740b] [ allergy@r:0123456789ab] [lab result@r:0123456789ab] [allergy@r:0123456789ab:0123456789ab]";
    assert.deepEqual(
      referencesIn(bad).map(({ reference }) => reference),
      [
        "allergy@r:25a4876c-740b",
        " allergy@r:0123456789ab",
        "lab result@r:0123456789ab",
        "allergy@r:0123456789ab:0123456789ab",
      ],
    );
    assert.deepEqual(
      referencesIn("[see https://x.example/a] [Allergy@R:0123456789AB]").map(
        ({ reference }) => reference,
      ),
      ["Allergy@R:0123456789AB"],
    );
    assert.deepEqual(referencesIn(""), []);
    assert.deepEqual(referencesIn("[]"), []);
  });
});
