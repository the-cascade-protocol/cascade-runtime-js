import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { newPodStore } from "../src/node.js";
import { loadTableRows, TableRows, TABLE_CRITERIA } from "../src/tables.js";
import { loadTurtle, PREFIXES } from "./derived.js";
import { parsed } from "./fixtures.js";

// The current version of a variant classifications series holds two rows found by HGVS expression alone, each
// expression holding characters `encodeURIComponent` leaves as they are: `*` (a 3' UTR position) and `(` `)` (a gene
// named in the expression). The tables write a lookup IRI as `ENCODE_FOR_URI` does, so `*` is `%2A`, `(` `%28` and
// `)` `%29`; a variant stating either expression finds its row (`tables/agreement.rq`, R13).

const SERIES = "urn:uuid:5a0c2e44-1b7d-4c3e-9f20-6d8e1a2b3c40";
const V1 = "urn:uuid:5a0c2e44-1b7d-4c3e-9f20-6d8e1a2b3c41";
const HGVS = "https://ns.cascadeprotocol.org/codes/hgvs/";
const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const UTR = "NM_000249.4:c.*32G>A";
const GENE = "NM_007294.4(BRCA1):c.68_69del";

describe("the rows a variant finds by an HGVS expression holding `*` or `(`", () => {
  let rows: TableRows;
  before(async () => {
    const store = newPodStore();
    await loadTurtle(
      store,
      "references/clinvar.ttl",
      `<${SERIES}> a cascade:ReferenceSeries ; cascade:tableKind cascade:VariantClassifications ; cascade:defaultTableVersion <${V1}> .
<${V1}> a prov:Entity ; prov:specializationOf <${SERIES}> ; pav:version "1" .`,
    );
    loadTableRows(
      store.db,
      V1,
      await parsed(
        `${PREFIXES}
<urn:x:utr> cascade:hgvsExpression <${HGVS}NM_000249.4%3Ac.%2A32G%3EA> ; cascade:clinvarClassification cascade:Pathogenic .
<urn:x:gene> cascade:hgvsExpression <${HGVS}NM_007294.4%28BRCA1%29%3Ac.68_69del> ; cascade:clinvarClassification cascade:Benign .`,
        "rows.ttl",
      ),
    );
    rows = new TableRows(store.db);
  });

  it("variantRows finds each expression's row and its classification", () => {
    assert.deepEqual(
      [UTR, GENE].map((expression) =>
        rows
          .variantRows({ variations: [], hgvs: [expression] })
          .map(({ version, rows }) => ({ version, rows })),
      ),
      [
        [
          {
            version: V1,
            rows: [
              {
                variation: "urn:x:utr",
                classification: [`${CASCADE}Pathogenic`],
              },
            ],
          },
        ],
        [
          {
            version: V1,
            rows: [
              { variation: "urn:x:gene", classification: [`${CASCADE}Benign`] },
            ],
          },
        ],
      ],
    );
  });

  it("R13 keys each expression to its row, and gives the expression back as the code that finds it", () => {
    const criterion =
      TABLE_CRITERIA[
        "matcher/same-variation-through-current-tables-key-joined-first.rq"
      ]!;
    const [origin] = rows.origins("cascade:VariantClassifications");
    assert.deepEqual(
      [UTR, GENE].map((expression) => {
        const said = new Map([
          [
            "cascade:hgvsCodingDnaExpression",
            [{ object: expression, datatype: "" }],
          ],
        ]);
        return criterion
          .keys(rows, origin!, said)
          .map(({ key }) => criterion.codes(rows, origin!, key));
      }),
      [[[UTR]], [[GENE]]],
    );
  });
});
