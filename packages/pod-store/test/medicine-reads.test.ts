import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { Refusal } from "@cascade-runtime/runtime/refusal";
import type { PodStore } from "../src/index.js";
import { EntryCalls, EntryRows, newPodStore } from "../src/node.js";
import { ShortReferences } from "../src/short-references.js";
import { loadTableRows, TABLES_INDEX } from "../src/tables.js";
import { loadTurtle, PREFIXES, workOutAll } from "./derived.js";
import { parsed } from "./fixtures.js";
import { statementsOfCall } from "./statements-run.js";

// What a medicines screen reads of an entry beside its row: the name of its product's ingredient or ingredients
// (`ingredientName`, cascade-runtime-js#1366) and the other medications offered as the same medicine (`candidates`,
// #1441). The codes are made up; the tables are shaped as the RxNorm builder writes them: a product's active ingredient
// (RO_0002248) is its one ingredient, or, for a combination, the one concept that names its ingredients together, and a
// salt form is the product's precise ingredient (cascade:hasPreciseIngredient), which is not its ingredient.

const RX = "https://ns.cascadeprotocol.org/codes/rxnorm/";
const ACTIVE = "http://purl.obolibrary.org/obo/RO_0002248";
const PRECISE = "https://ns.cascadeprotocol.org/cascade#hasPreciseIngredient";

const series = (kind: string, n: number) => {
  const [id, version] = [
    `urn:uuid:7a1d4e83-9f2b-4c7a-8d36-5e8b2f1c9a${n}0`,
    `urn:uuid:7a1d4e83-9f2b-4c7a-8d36-5e8b2f1c9a${n}1`,
  ];
  return {
    version,
    series: id,
    index: `<${id}> a cascade:ReferenceSeries ; cascade:tableKind cascade:${kind} ; cascade:defaultTableVersion <${version}> .
            <${version}> a prov:Entity ; prov:specializationOf <${id}> ; pav:version "1" .`,
  };
};
const INGREDIENTS = series("ProductIngredients", 1);
const PRODUCTS = series("DrugProducts", 2);
const NAMES = series("CodeNames", 3);

/** Each product's code, and the ingredients the table maps it to by `RO_0002248` and by `hasPreciseIngredient`. */
const MAPPED: readonly [string, readonly string[], readonly string[]][] = [
  ["5553", ["5553"], []], // an ingredient, which is its own
  ["9001", ["5553"], ["5554"]], // a salt form: hydroxyzine pamoate's product
  ["9002", ["5553"], []], // its brand
  ["9003", ["7001"], ["7002", "7003"]], // a combination, by the concept that names its two ingredients
  ["9004", ["6001", "6002"], []], // a product a table version maps to two ingredients
  ["9008", ["6009"], []], // an ingredient no names table names
];

const NAMED: Readonly<Record<string, string>> = {
  "5553": "hydroxyzine",
  "5554": "hydroxyzine pamoate",
  "7001": "amlodipine / benazepril",
  "7002": "amlodipine besylate",
  "7003": "benazepril hydrochloride",
  "6001": "ingredient b",
  "6002": "ingredient a",
  "9001": "hydroxyzine pamoate 25 MG Oral Capsule",
  "9500": "stale ingredient",
};

/** A version of the ingredients series the series does not name current, which maps the salt form's product elsewhere. */
const STALE = "urn:uuid:7a1d4e83-9f2b-4c7a-8d36-5e8b2f1c9a0f";

/**
 * Medication `m<n>` with its name and what else its version says. Entries: m1 and m1b, which a Same joins, state the
 * salt form's product, as do m10, m12 (judged different from m1) and m13 (set apart from m1 by a Separate); m2 its
 * brand; m3 the combination; m4 the product of two ingredients; m5 a code no table knows; m6 none; m7 the product
 * whose ingredient has no name; m8 and m9 the ingredient's own code, which no products table lists; m11 none, but it
 * says it follows m1's prescription; m14, m15 and m16 one product, set apart by a Separate that m16 is the `from` of
 * (m14 and m15 stay offered to each other); m17 and m18 one NDC; and an allergy.
 */
const MEDICATIONS: readonly [string, string, string][] = [
  [
    "1",
    "Hydroxyzine Pamoate 25 MG Oral Capsule",
    `cascade:rxNormCode <${RX}9001>`,
  ],
  [
    "1b",
    "Hydroxyzine Pamoate 25 MG (refill)",
    `cascade:rxNormCode <${RX}9001>`,
  ],
  ["2", "Vistaril 25 MG Oral Capsule", `cascade:rxNormCode <${RX}9002>`],
  ["3", "Lotrel 5/10 Oral Capsule", `cascade:rxNormCode <${RX}9003>`],
  ["4", "Two-ingredient product", `cascade:rxNormCode <${RX}9004>`],
  ["5", "Unknown product", `cascade:rxNormCode <${RX}9005>`],
  [
    "6",
    "Uncoded cream",
    `cascade:structuredDosage [ cascade:dosageText "apply" ]`,
  ],
  ["7", "Unnamed ingredient product", `cascade:rxNormCode <${RX}9008>`],
  ["8", "Hydroxyzine (by ingredient)", `cascade:rxNormCode <${RX}5553>`],
  ["9", "Hydroxyzine (by ingredient, again)", `cascade:rxNormCode <${RX}5553>`],
  ["10", "Hydroxyzine, another pharmacy", `cascade:rxNormCode <${RX}9001>`],
  ["11", "Atarax", `cascade:priorPrescription :m1`],
  ["12", "Hydroxyzine, judged different", `cascade:rxNormCode <${RX}9001>`],
  ["13", "Hydroxyzine, set apart", `cascade:rxNormCode <${RX}9001>`],
  ["14", "Other product, first", `cascade:rxNormCode <${RX}9010>`],
  ["15", "Other product, second", `cascade:rxNormCode <${RX}9010>`],
  ["16", "Other product, third", `cascade:rxNormCode <${RX}9010>`],
  ["17", "Packaged drug", `cascade:ndcCode <urn:test:ndc/00001000101>`],
  ["18", "Packaged drug, again", `cascade:ndcCode <urn:test:ndc/00001000101>`],
];

async function medicinesStore(): Promise<PodStore> {
  const store = newPodStore();
  await loadTurtle(
    store,
    TABLES_INDEX,
    [
      ...[INGREDIENTS, PRODUCTS, NAMES].map(({ index }) => index),
      `<${STALE}> a prov:Entity ; prov:specializationOf <${INGREDIENTS.series}> ; pav:version "0" .`,
    ].join("\n"),
  );
  const owl = `${PREFIXES}@prefix owl: <http://www.w3.org/2002/07/owl#> . @prefix skos: <http://www.w3.org/2004/02/skos/core#> .\n`;
  const axioms = MAPPED.flatMap(([product, active, precise]) =>
    [
      ...active.map((to) => [ACTIVE, to] as const),
      ...precise.map((to) => [PRECISE, to] as const),
    ].map(
      ([property, to]) =>
        `:axiom${product}-${to} owl:annotatedSource <${RX}${product}> ; owl:annotatedProperty <${property}> ; owl:annotatedTarget <${RX}${to}> .`,
    ),
  );
  loadTableRows(
    store.db,
    INGREDIENTS.version,
    await parsed(owl + axioms.join("\n"), "ingredients.ttl"),
  );
  loadTableRows(
    store.db,
    PRODUCTS.version,
    await parsed(
      owl +
        ["9001", "9002", "9003", "9004", "9008", "9010"]
          .map((code) => `<${RX}${code}> cascade:termType "SCD" .`)
          .join("\n"),
      "products.ttl",
    ),
  );
  loadTableRows(
    store.db,
    NAMES.version,
    await parsed(
      owl +
        Object.entries(NAMED)
          .map(([code, name]) => `<${RX}${code}> skos:prefLabel "${name}" .`)
          .join("\n"),
      "names.ttl",
    ),
  );
  loadTableRows(
    store.db,
    STALE,
    await parsed(
      `${owl}:staleAxiom owl:annotatedSource <${RX}9001> ; owl:annotatedProperty <${ACTIVE}> ; owl:annotatedTarget <${RX}9500> .`,
      "stale.ttl",
    ),
  );
  const medication = ([n, name, says]: readonly [string, string, string]) =>
    `:m${n} a cascade:PrescribedOrReportedMedication .
     :m${n}V prov:specializationOf :m${n} ; cascade:patient :subject ; cascade:drugName "${name}" ;
       cascade:workflowStatus "active" ; ${says} .
     :m${n}R a cascade:Revision ; cascade:revisionOf :m${n} ; cascade:version :m${n}V ;
       cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`;
  const judgment = (
    name: string,
    verdict: string,
    members: string,
    more = "",
  ) =>
    `:${name} a cascade:Judgment ; cascade:verdict cascade:${verdict} ; prov:hadMember ${members} ;
       prov:wasAttributedTo :person ; prov:generatedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime ${more} .`;
  await loadTurtle(
    store,
    "medicines.ttl",
    `:subject a cascade:Subject . :person a prov:Person .
     ${MEDICATIONS.map(medication).join("\n")}
     ${judgment("joined", "Same", ":m1, :m1b")}
     ${judgment("apart", "Different", ":m1, :m12")}
     ${judgment("split", "Separate", ":m13, :m1", "; cascade:fromMember :m13")}
     ${judgment("third", "Separate", ":m14, :m15, :m16", "; cascade:fromMember :m16")}
     :a a cascade:AllergyOrIntolerance .
     :aV prov:specializationOf :a ; cascade:patient :subject ; cascade:allergen "Peanut" .
     :aR a cascade:Revision ; cascade:revisionOf :a ; cascade:version :aV ;
       cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  new ShortReferences(store.db).workOut(0);
  return store;
}

let store: PodStore;
let calls: EntryCalls;
before(async () => {
  store = await medicinesStore();
  calls = new EntryCalls(store.db);
});

/** The entry medication `m<n>` is in. */
const entryOf = (n: string): string =>
  String(calls.entriesOf([`urn:x:m${n}`])[0]?.entry);

describe("a medication's ingredient name is its product's RxNorm ingredient or ingredients, from the current tables (#1366)", () => {
  const expected: readonly [string, string | readonly string[] | undefined][] =
    [
      ["1", "hydroxyzine"],
      ["2", "hydroxyzine"],
      ["3", "amlodipine / benazepril"],
      ["4", ["ingredient a", "ingredient b"]],
      ["5", undefined],
      ["6", undefined],
      ["7", undefined],
      ["8", "hydroxyzine"],
    ];

  it("gives a salt form its base, a combination the concept that names its ingredients, two the list of both, and none it cannot name", () => {
    const rows = new Map(
      calls
        .entries({
          kind: "medication",
          fields: ["id", "ingredientName"],
          limit: 100,
        })
        .items.map((row) => [String(row.id), row]),
    );
    for (const [n, name] of expected) {
      const entry = entryOf(n);
      assert.deepEqual(rows.get(entry)?.["ingredientName"], name, `m${n}`);
      assert.equal(
        "ingredientName" in (rows.get(entry) ?? {}),
        name !== undefined,
        `m${n}: left out, not undefined`,
      );
      assert.deepEqual(
        (calls.entry(entry) as unknown as Record<string, unknown>)[
          "ingredientName"
        ],
        name,
        `entry(m${n})`,
      );
    }
  });

  it("is given only when asked for, and to no other kind", () => {
    for (const row of calls.entries({ kind: "medication", limit: 100 }).items)
      assert.equal(row["ingredientName"], undefined);
    const [allergy] = calls.entries({
      kind: "allergy",
      fields: ["ingredientName"],
    }).items;
    assert.equal(allergy?.["ingredientName"], undefined);
  });

  it("runs as many queries for a page of ten medications as for a page of one, each with a page after", () => {
    const queries = (limit: number) =>
      statementsOfCall(
        store,
        (each) =>
          void each.entries({
            kind: "medication",
            fields: ["ingredientName"],
            limit,
          }),
      );
    assert.equal(queries(1), queries(10));
  });
});

describe("candidates are the other medications offered as the same medicine, with why (#1441)", () => {
  /** The candidates of medication entries, each as `m<n>` and its reason, `for` as `m<n>` too. */
  const offered = (...ns: string[]) => {
    const asked = ns.map(entryOf);
    const back = new Map(
      MEDICATIONS.filter(([n]) => n !== "1b").map(
        ([n]) => [entryOf(n), `m${n}`] as const,
      ),
    );
    return calls
      .candidates({ entry: asked.length === 1 ? asked[0]! : asked })
      .map((row) => ({
        entry: back.get(idOf(row.ref)),
        for: back.get(row.for),
        reason: row.reason,
      }));
  };
  /** The entry a reference names. */
  const idOf = (ref: string | undefined): string =>
    String(
      calls
        .entries({ kind: "medication", fields: ["id"], limit: 100 })
        .items.find((row) => row.ref === ref)?.id,
    );

  it("offers a shared code, a prior prescription and a shared product code, in that order, never a joined member or a pair judged apart", () => {
    assert.deepEqual(offered("1"), [
      { entry: "m11", for: "m1", reason: "prior-prescription" },
      { entry: "m10", for: "m1", reason: "same-product-code" },
    ]);
    assert.deepEqual(offered("8"), [
      { entry: "m9", for: "m8", reason: "same-code" },
    ]);
    assert.deepEqual(offered("11"), [
      { entry: "m1", for: "m11", reason: "prior-prescription" },
    ]);
    assert.deepEqual(offered("2"), []);
  });

  it("offers a shared NDC as the same code, which no products table lists", () => {
    assert.deepEqual(offered("17"), [
      { entry: "m18", for: "m17", reason: "same-code" },
    ]);
  });

  it("keeps apart by a Separate only the pairs with its `from` member, so two of three it names stay offered to each other", () => {
    assert.deepEqual(offered("14"), [
      { entry: "m15", for: "m14", reason: "same-product-code" },
    ]);
    assert.deepEqual(offered("16"), []);
  });

  it("gives one list for a list asked, an entry offered for two in it twice, ordered by reason, then name", () => {
    assert.deepEqual(offered("10", "1"), [
      { entry: "m11", for: "m1", reason: "prior-prescription" },
      { entry: "m1", for: "m10", reason: "same-product-code" },
      { entry: "m10", for: "m1", reason: "same-product-code" },
      { entry: "m12", for: "m10", reason: "same-product-code" },
      { entry: "m13", for: "m10", reason: "same-product-code" },
    ]);
  });

  it("gives each candidate the default fields entries gives its row, the entry it is for by full name, and its reason", () => {
    const rows = new Map(
      calls
        .entries({ kind: "medication", limit: 100 })
        .items.map((row) => [row.ref, row]),
    );
    const found = calls.candidates({ entry: entryOf("1") });
    assert.ok(found.length > 0);
    for (const { for: asked, reason, ...row } of found) {
      assert.equal(asked, entryOf("1"));
      assert.ok(reason);
      assert.deepEqual(row, rows.get(row.ref));
    }
  });

  it("refuses an ask that names no medication entry, each for its reason", () => {
    const allergy = String(
      calls.entries({ kind: "allergy", fields: ["id"] }).items[0]?.id,
    );
    const refused: [unknown, RegExp][] = [
      [{}, /entry/],
      [{ entry: 5 }, /entry/],
      [{ entry: [] }, /entry/],
      [{ entry: [entryOf("1"), 5] }, /entry/],
      [{ entry: "urn:x:nothing" }, /no entry/],
      [{ entry: allergy }, /not a medication/],
      [{ entry: entryOf("1"), fields: ["name"] }, /fields/],
    ];
    for (const [ask, reason] of refused)
      assert.throws(
        () => calls.candidates(ask as { entry: string }),
        (error: unknown) =>
          error instanceof Refusal && reason.test(error.message),
        JSON.stringify(ask),
      );
  });

  it("runs as many queries for two entries asked as for one", () => {
    const queries = (...ns: string[]) =>
      statementsOfCall(
        store,
        (each) => void each.candidates({ entry: ns.map(entryOf) }),
      );
    assert.equal(queries("1"), queries("1", "10"));
  });
});
