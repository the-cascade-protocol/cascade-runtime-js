import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ajvOf, answerChecker } from "../src/api-check.js";
import { API_VERSION, VERDICTS } from "../src/api.generated.js";
import { answerProblems, checkedPod, vocabularyApi } from "./answers.js";

// The runtime describes its calls as the vocabulary's api/*.schema.json do: the types, the verdict table, the default
// fields and the schemas a body is held to are written from them by scripts/api.mjs and committed, because the jobs that
// typecheck do not check the vocabulary out.

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

describe("The runtime's description of its calls is the vocabulary's schemas · scripts/api.mjs", () => {
  it("is what the generator writes now from the vocabulary's api/ folder, in every file it writes", async (t) => {
    const found = await vocabularyApi();
    if (found === undefined)
      return t.skip(
        "no cascade-vocabulary with an api/ folder is checked out beside this repository, so there is nothing to regenerate from",
      );
    const { generated } = (await import(
      pathToFileURL(join(ROOT, "scripts", "api.mjs")).href
    )) as { generated(vocabulary: string): Promise<Record<string, string>> };
    const files = await generated(found.folder);
    assert.ok(Object.keys(files).length >= 2, "the generator wrote no files");
    for (const [path, text] of Object.entries(files))
      assert.equal(
        await readFile(join(ROOT, path), "utf8"),
        text,
        `${path} is stale: run node scripts/api.mjs`,
      );
  });

  it("compiles every api schema of the vocabulary under the runtime's strict ajv", async () => {
    const found = await vocabularyApi();
    assert.ok(
      found,
      "no cascade-vocabulary with an api/ folder is checked out beside this repository",
    );
    const ajv = await ajvOf(Object.values(found.schemas));
    const failures: string[] = [];
    for (const [file, schema] of Object.entries(found.schemas))
      try {
        ajv.getSchema((schema as { $id: string }).$id);
      } catch (error) {
        failures.push(`${file}: ${(error as Error).message}`);
      }
    assert.deepEqual(failures, []);
  });

  it("types what a schema says and refuses to guess at what it does not: a map, a map beside named keys, the keys of an allOf or a $ref, a key that names things and the properties it fills, a member key named exactly, a keyword it does not know, beside a $ref, a choice or a constant too", async () => {
    const generator = (await import(
      pathToFileURL(join(ROOT, "scripts", "api.mjs")).href
    )) as {
      typeOf(
        docs: object,
        file: string,
        node: object,
        named: Map<string, unknown>,
      ): string;
      requestKeys(docs: object, file: string, request: object): string[];
      armsOf(
        docs: object,
        file: string,
        request: object,
      ): { names: { key: string; fills: string[] }[] }[];
    };
    const docs = {
      "x.schema.json": {
        $defs: {
          base: { type: "object", properties: { id: { type: "string" } } },
        },
      },
    };
    const typed = (node: object) =>
      generator.typeOf(docs, "x.schema.json", node, new Map());
    assert.match(
      typed({ type: "object", additionalProperties: { type: "string" } }),
      /\[key: string\]: string/,
    );
    // A key beside a map holds a type the map's own keys may hold, as TypeScript has it: the index signature says both.
    assert.match(
      typed({
        type: "object",
        properties: { a: { type: "number" } },
        additionalProperties: { type: "string" },
      }),
      /a\?: number;[^]*\[key: string\]: string \| number \| undefined;/,
    );
    assert.equal(
      typed({
        type: "object",
        additionalProperties: {
          type: "string",
          contentEncoding: "base64",
          contentMediaType: "application/octet-stream",
        },
      }),
      "{ [key: string]: string }",
    );
    assert.throws(
      () => typed({ type: "object", patternProperties: { "^a": {} } }),
      /x\.schema\.json.*patternProperties/,
    );
    for (const early of [
      { $ref: "#/$defs/base" },
      { oneOf: [{ type: "string" }] },
      { anyOf: [{ type: "string" }] },
      { const: "a" },
      { enum: ["a"] },
    ])
      assert.throws(
        () => typed({ ...early, if: {} }),
        /x\.schema\.json.*keyword if/,
        JSON.stringify(early),
      );
    assert.deepEqual(
      generator.requestKeys(docs, "x.schema.json", {
        allOf: [
          { $ref: "#/$defs/base" },
          { properties: { more: { type: "string" } } },
        ],
      }),
      ["id", "more"],
    );
    assert.deepEqual(
      generator.requestKeys(docs, "x.schema.json", { $ref: "#/$defs/base" }),
      ["id"],
    );
    const namedKeys = (members: object) =>
      generator
        .armsOf(
          {
            "x.schema.json": {
              $defs: {
                arm: {
                  type: "object",
                  properties: { verdict: { const: "same" }, members },
                },
              },
            },
          },
          "x.schema.json",
          { oneOf: [{ $ref: "#/$defs/arm" }] },
        )[0]
        ?.names.map(({ key, fills }) => [key, fills]);
    const named = { items: { "x-cascade-named-by": ["fullName"] } };
    assert.deepEqual(
      namedKeys({
        type: "array",
        ...named,
        "x-cascade-property": ["cascade:earlierMember", "prov:hadMember"],
      }),
      [["members", ["cascade:earlierMember", "prov:hadMember"]]],
    );
    assert.deepEqual(namedKeys({ type: "string" }), []);
    assert.throws(
      () =>
        namedKeys({ type: "array", "x-cascade-property": "prov:hadMember" }),
      /the member key members names no kind/,
    );
    assert.throws(
      () => namedKeys({ type: "array", ...named }),
      /the key members names a thing it fills no property with/,
    );
    assert.throws(
      () =>
        namedKeys({ type: "string", "x-cascade-property": "cascade:subject" }),
      /x\.schema\.json: the key members fills cascade:subject and names no kind/,
    );
  });

  it("names each verdict's members and other names, how many each takes, what it fills, and the family it replaces", () => {
    assert.match(API_VERSION, /^\d+\.\d+\.\d+$/);
    assert.deepEqual(VERDICTS.same.names, [
      {
        key: "members",
        fills: ["prov:hadMember"],
        named: ["recordReference", "fullName"],
        list: true,
        min: 2,
      },
    ]);
    assert.deepEqual(
      VERDICTS.isAboutLink.names.map(({ key, fills, named, list }) => [
        key,
        fills,
        named,
        list,
      ]),
      [
        [
          "from",
          ["cascade:fromMember", "prov:hadMember"],
          ["recordReference", "annotationReference", "fullName"],
          false,
        ],
        ["to", ["prov:hadMember"], ["recordReference", "fullName"], true],
      ],
    );
    assert.deepEqual(VERDICTS.givenForLink.names[0]?.named, [
      "recordReference",
      "fullName",
    ]);
    assert.deepEqual(VERDICTS.taking.names[0]?.named, [
      "medicationReference",
      "fullName",
    ]);
    assert.deepEqual(VERDICTS.noLongerPresent.names[0]?.named, [
      "allergyReference",
      "fullName",
    ]);
    assert.deepEqual(
      VERDICTS.about.names.map(({ key, fills, max }) => [key, fills, max]),
      [
        ["subject", ["cascade:subject"], 1],
        ["members", ["prov:hadMember"], 1],
      ],
    );
    assert.deepEqual(VERDICTS.about.filled, ["cascade:basis"]);
    assert.deepEqual(VERDICTS.notAbout.filled, []);
    assert.deepEqual(VERDICTS.declined.replaces, ["agreed", "declined"]);
    assert.deepEqual(VERDICTS.erroneous.replaces, []);
    assert.deepEqual(VERDICTS.same.keys, [
      "id",
      "verdict",
      "saidBy",
      "saidAt",
      "draftedByModel",
      "members",
    ]);
  });
});

describe("An answer is held to its call's answer schema · answerProblems()", () => {
  it("takes the answer the schema describes and refuses one with a property it does not have or one it lacks", async () => {
    const judgment = "judgment:0123456789ab";
    assert.equal(await answerProblems("judge", { judgment }), undefined);
    assert.match(
      (await answerProblems("judge", { judgment, extra: 1 })) ?? "",
      /extra/,
    );
    assert.match(
      (await answerProblems("judge", { judgement: judgment })) ?? "",
      /judgment/,
    );
    assert.equal(
      await answerProblems("judge", { written: false, refused: "no" }),
      undefined,
    );
    const conformance = await answerChecker();
    assert.equal(conformance("judge", { judgment }), undefined);
    assert.match(conformance("judge", { judgment, extra: 1 }) ?? "", /extra/);
  });

  it("fails the test that reads an answer drifting from its schema, for a read and for a write, and passes the answer that holds", async () => {
    const count = { kind: "allergy", records: 2, current: 2, entries: 1 };
    const drifting = {
      store: { counts: () => [{ ...count, extra: 1 }], people: () => [] },
      refs: {},
      session: async () => ({
        write: {
          judge: async () => ({ judgment: "judgment:0123456789ab", extra: 1 }),
          annotate: async () => ({ annotation: "annotation:0123456789ab" }),
        },
      }),
    };
    const pod = await checkedPod(drifting);
    assert.deepEqual(pod.store.people(), []);
    assert.throws(() => pod.store.counts(), /counts breaks its schema.*extra/);
    const { write } = await pod.session();
    await assert.rejects(write.judge(), /judge breaks its schema.*extra/);
    assert.deepEqual(await write.annotate(), {
      annotation: "annotation:0123456789ab",
    });
  });
});
