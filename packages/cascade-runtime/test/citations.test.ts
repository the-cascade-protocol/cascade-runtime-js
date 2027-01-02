import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import {
  type Absence,
  type Citation,
  checkAbsence as checkAbsenceIn,
  checkCitation,
  checkRecordsAbsence,
  checkReply,
  type PodFacts,
  downloadsSource,
  isoDate,
  podRowsSource,
  type Source,
  type Tie,
} from "cascade-runtime";

const FOLDER = fileURLToPath(
  new URL("../../test/fixtures/citations/", import.meta.url),
);
const downloads = downloadsSource(FOLDER);
const LDL = "pod://p/clinical/lab-results.ttl#ldl";
const REPORT = "pod://p/clinical/reports.ttl#ct";
const PERSON = "urn:uuid:a6bce037-019e-4220-92b1-cab8d308410a";
const NS = "https://ns.cascadeprotocol.org/cascade#";
const DCT = "http://purl.org/dc/terms/";

const ldl = { file: "bundle.json", resource: "Observation/ldl-1" };
const fit = { file: "bundle.json", resource: "Observation/fit-1" };
const metformin = {
  file: "bundle.json",
  resource: "MedicationStatement/med-1",
};
const report = { file: "bundle.json", resource: "DiagnosticReport/dr-1" };
const condition = { file: "bundle.json", resource: "Condition/c-1" };
const order = { file: "bundle.json", resource: "MedicationRequest/m-1" };
const patient = { file: "bundle.json", resource: "Patient/p-1" };
const dead = { file: "bundle.json", resource: "Patient/p-2" };
const summary = (line: number) => ({ file: "summary.xml", line });
const recorded = (line: number) => ({ file: "recorded.xml", line });

/** A verdict as the test compares it: what was held, why not, what was missing and where it is. */
interface Expected {
  readonly ok: boolean;
  readonly reason?: string;
  readonly missing?: readonly string[];
  readonly foundAt?: readonly number[];
}

const ok: Expected = { ok: true };
const otherwise = (...missing: string[]): Expected => ({
  ok: false,
  reason: "says otherwise",
  missing,
});

/** What checking the citation against the source returns, without the one line summary of the record. */
async function verdictOf(
  citation: Citation,
  source: Source,
): Promise<Expected> {
  const verdict = (await checkCitation(citation, source)) as Expected;
  return {
    ok: verdict.ok,
    ...(verdict.reason ? { reason: verdict.reason } : {}),
    ...(verdict.missing ? { missing: verdict.missing } : {}),
    ...(verdict.foundAt ? { foundAt: verdict.foundAt } : {}),
  };
}

/** Checks each citation against the source, and names the example whose verdict is not the one given. */
async function assertVerdicts(
  source: Source,
  examples: readonly (readonly [string, Citation, Expected])[],
): Promise<void> {
  for (const [what, citation, expected] of examples)
    assert.deepEqual(await verdictOf(citation, source), expected, what);
}

/** Checks each citation against the source, and names the example that does not hold, or holds, as given. */
async function assertHolds(
  source: Source,
  examples: readonly (readonly [string, Citation, boolean])[],
): Promise<void> {
  for (const [what, citation, held] of examples)
    assert.equal((await checkCitation(citation, source)).ok, held, what);
}

/** `checkAbsence` with no pod's facts: what the lists that ran say alone. */
const checkAbsence = (
  absence: Absence,
  ran: Parameters<typeof checkAbsenceIn>[1],
  tied?: Tie,
) => checkAbsenceIn(absence, ran, tied, null);
const stillBacked = { backed: true };
const found = { backed: false, reason: "query found it" };
const cut = { backed: false, reason: "query cut short" };
/** An absence whose query is no list that would show the thing, told which would: of every kind, or of `kind`. */
const notShown = (kind?: string) => ({
  backed: false,
  reason: `not a list that would show it: ask list_entries with no "kind", or with ${
    kind === undefined
      ? 'the kind every one of "terms" names ("penicillin allergy" names allergy)'
      : `"kind": "${kind}"`
  }`,
});
const cited = {
  backed: false,
  reason:
    'an entry with "negative": true names it: cite that entry as a fact, with field "status"',
};

/** A `list_entries` call that ran, with its answer as the text a model was given. */
const asked = (
  input: Readonly<Record<string, unknown>>,
  answer: unknown,
  ok = true,
) => ({
  tool: "list_entries",
  input,
  ok,
  answer: JSON.stringify(answer),
});

/**
 * An absence is what a reply says the records lack, such as a colonoscopy after a positive stool test: the codes and
 * words a record of it would carry, and the tool call that looked. `checkAbsence` backs it only when that call ran,
 * returned every row and none matches, so a model cannot report "no record of it" after reading part of a pod.
 * @rule runtime/currency.feature C9
 */
describe("Checking what a reply says a pod lacks · checkAbsence()", () => {
  const input = { pod: "p", limit: 500 };
  const procedures = (answer: unknown, ran = true) => asked(input, answer, ran);
  const none = {
    total: 1,
    rows: [{ procedure: "CT angiography of the chest" }],
  };
  const colonoscopy: Absence = {
    what: "a colonoscopy after the positive FIT",
    coverage: "every procedure the pod holds",
    match: { codes: ["73761001"], terms: ["colonoscopy"] },
    query: { tool: "list_entries", input: { limit: 500, pod: "p" } },
  };

  describe("checkAbsence(absence, ran)", () => {
    it("returns `backed: true` when the query ran, returned every row and no row holds one of the absence's codes or words", () => {
      assert.deepEqual(
        checkAbsence(colonoscopy, [procedures(none)]),
        stillBacked,
      );
    });

    it("returns `no query` for an absence that names no tool call", () => {
      assert.deepEqual(
        checkAbsence({ ...colonoscopy, query: undefined }, [procedures(none)]),
        { backed: false, reason: "no query" },
      );
    });

    it("returns `query not run` when no call that ran has the query's tool and input", () => {
      const other = asked({ pod: "p", kind: "lab-result" }, none);
      assert.deepEqual(checkAbsence(colonoscopy, [other]), {
        backed: false,
        reason: "query not run",
      });
    });

    it("returns `query refused` when the call did not succeed", () => {
      assert.deepEqual(
        checkAbsence(colonoscopy, [
          procedures("no question pod/My procedures", false),
        ]),
        { backed: false, reason: "query refused" },
      );
    });

    it("returns `query found it` when a row holds one of the absence's codes or words", () => {
      const colonoscopyDone = procedures({
        total: 1,
        rows: [
          {
            procedure: "Colonoscopy",
            procedureCode: "http://snomed.info/id/73761001",
          },
        ],
      });
      assert.deepEqual(checkAbsence(colonoscopy, [colonoscopyDone]), found);
    });

    it("returns `query cut short` when the call returned fewer rows than its `total`", () => {
      assert.deepEqual(
        checkAbsence(colonoscopy, [
          procedures({ total: 80, rows: [{ procedure: "CT" }] }),
        ]),
        cut,
      );
    });

    it("returns `query cut short` for a page of a list with a `next`", () => {
      assert.deepEqual(
        checkAbsence(colonoscopy, [
          procedures({ items: [{ name: "CT" }], next: "Zm9v" }),
        ]),
        cut,
      );
    });

    it("returns `query cut short` for the last page of a list, asked with a `cursor`", () => {
      const paged = { ...input, cursor: "Zm9v" };
      assert.deepEqual(
        checkAbsence(
          { ...colonoscopy, query: { tool: "list_entries", input: paged } },
          [asked(paged, { items: [{ name: "CT" }] })],
        ),
        cut,
      );
    });

    it("reads a list's items, each without the id and sources that say where it came from", () => {
      const listed = (name: string) =>
        procedures({ items: [{ id: "urn:x:colonoscopy", name, sources: 1 }] });
      assert.deepEqual(
        checkAbsence(colonoscopy, [listed("CT angiography")]),
        stillBacked,
      );
      assert.deepEqual(
        checkAbsence(colonoscopy, [listed("Colonoscopy")]),
        found,
      );
    });

    it("returns `nothing to look for` for an absence with no code and no word", () => {
      assert.deepEqual(
        checkAbsence({ ...colonoscopy, match: {} }, [procedures(none)]),
        { backed: false, reason: "nothing to look for" },
      );
    });

    it("returns `no coverage` for an absence that does not say what was looked through", () => {
      assert.deepEqual(
        checkAbsence({ ...colonoscopy, coverage: " " }, [procedures(none)]),
        { backed: false, reason: "no coverage" },
      );
    });

    it("returns `no such call` when the query names a call by number and no call with that tool and input has it", () => {
      const ran = [
        { call: 1, ...procedures("no", false) },
        { call: 2, ...procedures(none) },
        {
          call: 3,
          ...asked({ pod: "p", kind: "lab-result" }, none),
        },
      ];
      const asking = (call: number): Absence => ({
        ...colonoscopy,
        query: { tool: "list_entries", input, call },
      });
      for (const [what, call] of [
        ["a number no call has", 99],
        ["the number of a call with another input", 3],
      ] as const)
        assert.deepEqual(
          checkAbsence(asking(call), ran),
          { backed: false, reason: "no such call" },
          what,
        );
      assert.deepEqual(checkAbsence(asking(2), ran), stillBacked);
    });
  });

  describe("given an absence after a day (`match.after`)", () => {
    const labsInput = { pod: "p" };
    const a1cOn = (taken: string, more: object = {}) =>
      asked(labsInput, {
        total: 1,
        rows: [
          {
            test: "Hemoglobin A1c",
            code: "http://loinc.org/rdf/4548-4",
            taken,
            ...more,
          },
        ],
      });
    const a1cAfter = (after: string): Absence => ({
      what: "an A1c since February",
      coverage: "every lab result the pod holds",
      match: { codes: ["4548-4"], after },
      query: { tool: "list_entries", input: labsInput },
    });

    it("ignores a matching row whose date is before that day", () => {
      assert.deepEqual(
        checkAbsence(a1cAfter("2026-02-17"), [a1cOn("2026-02-16T16:00:00Z")]),
        stillBacked,
      );
    });

    it("returns `query found it` for a matching row dated after it", () => {
      assert.deepEqual(
        checkAbsence(a1cAfter("2026-01-01"), [a1cOn("2026-02-16T16:00:00Z")]),
        found,
      );
    });

    it("ignores the date a row was retrieved, which is not the date of what it records", () => {
      const written =
        "urn:uuid:91490b7d from ni:///sha-256;Uh, retrieved 2026-10-15T00:00:00Z, written by Cascade North Demo Hospital";
      for (const [what, more] of [
        ["sources written as one text", { sources: written }],
        [
          "sources written as a list",
          { sources: [{ retrieved: "2026-10-15" }] },
        ],
      ] as const)
        assert.deepEqual(
          checkAbsence(a1cAfter("2026-02-17"), [a1cOn("2026-02-16", more)]),
          stillBacked,
          what,
        );
    });

    it("reads no date in a code that is a long number", () => {
      const conditions = { pod: "p" };
      assert.deepEqual(
        checkAbsence(
          {
            what: "x",
            coverage: "every condition",
            match: { codes: ["44054006"], after: "2030-01-01" },
            query: { tool: "list_entries", input: conditions },
          },
          [
            asked(conditions, {
              total: 1,
              rows: [{ condition: "T2DM 44054006", onset: "2022-01-01" }],
            }),
          ],
        ),
        stillBacked,
      );
    });
  });

  describe("given a kind of record the absence is of", () => {
    const immunizations = asked(
      { pod: "p", kind: "immunization" },
      { total: 0, rows: [] },
    );
    const askedOfImmunizations: Absence = {
      ...colonoscopy,
      query: { tool: "list_entries", input: immunizations.input },
    };

    it("says which list would show it when the query asked for another kind of record than the tie's `kind`", () => {
      assert.deepEqual(
        checkAbsence(askedOfImmunizations, [immunizations], {
          kind: "procedure",
          terms: ["colonoscopy"],
        }),
        notShown("procedure"),
      );
    });

    it("takes no kind from a LOINC code", () => {
      assert.deepEqual(
        checkAbsence(
          {
            ...askedOfImmunizations,
            what: "no urine albumin",
            match: { codes: ["14959-1"] },
          },
          [immunizations],
        ),
        notShown(),
      );
    });
  });

  describe("with a tie (`tied`)", () => {
    it("returns `query found it` when a row holds one of the tie's codes, though none of the absence's own", () => {
      const labs = asked(
        { pod: "p", kind: "lab-result" },
        {
          total: 1,
          rows: [{ test: "FIT", code: "http://loinc.org/rdf/29771-3" }],
        },
      );
      assert.deepEqual(
        checkAbsence(
          {
            what: "no stool test",
            coverage: "every result",
            match: { terms: ["guaiac"] },
            query: { tool: "list_entries", input: labs.input },
          },
          [labs],
          { kind: "lab", codes: ["29771-3"] },
        ),
        found,
      );
    });
  });

  describe("given a row its source withdrew", () => {
    const pulmonaryEmbolism: Absence = {
      what: "a pulmonary embolism",
      coverage: "every record",
      match: { codes: ["59282003"], terms: ["pulmonary embolism"] },
    };
    const history = { pod: "p" };
    const withStatus = (status: string) =>
      checkAbsence(
        {
          ...pulmonaryEmbolism,
          query: { tool: "list_entries", input: history },
        },
        [
          asked(history, {
            total: 1,
            rows: [{ medication: "Pulmonary embolism", status }],
          }),
        ],
      );
    const conditions = { pod: "p" };
    const withConditionStatus = (row: Record<string, string>) =>
      checkAbsence(
        {
          ...pulmonaryEmbolism,
          query: { tool: "list_entries", input: conditions },
        },
        [
          asked(conditions, {
            total: 1,
            rows: [
              {
                condition: "Pulmonary embolism",
                conditionCode: "http://snomed.info/id/59282003",
                onset: "2025-07-08",
                abated: "2025-07-08",
                ...row,
              },
            ],
          }),
        ],
      );

    it("ignores a row whose `status` is `entered-in-error`, `refuted` or `ruled out`", () => {
      for (const status of [
        "entered-in-error",
        "refuted",
        "ruled out",
        "stated-absent",
      ])
        assert.deepEqual(withStatus(status), stillBacked, status);
    });

    it("returns `query found it` for a row whose `status` is `active` or `resolved`", () => {
      assert.deepEqual(withStatus("active"), found, "active");
      assert.deepEqual(
        withConditionStatus({ status: "resolved" }),
        found,
        "resolved",
      );
    });
  });
});

/**
 * A download is a file of a person's records as a hospital gave it: FHIR resources in JSON, or a C-CDA document. A
 * citation names a resource or a line of one and gives what the record there holds, field by field, and `checkCitation`
 * returns `ok: true` only when that record's own fields say so: never its reference range, a neighbouring record or the
 * day the file was updated.
 */
describe("Checking a citation of a download · checkCitation(), downloadsSource(), isoDate()", () => {
  describe("given a citation of a FHIR resource", () => {
    it("returns `ok: true` for a result's own value, unit and date, the value given as a number or as text", async () => {
      await assertVerdicts(downloads, [
        [
          "as text",
          { cite: ldl, value: "131", unit: "mg/dL", date: "2025-02-18" },
          ok,
        ],
        ["as a number", { cite: ldl, value: 131 }, ok],
      ]);
    });

    it("returns `says otherwise`, with the value in `missing`, for a value that is the reference range's or the interpretation's", async () => {
      await assertVerdicts(downloads, [
        [
          "the reference range's high end",
          { cite: ldl, value: "99" },
          otherwise("value 99"),
        ],
        ["the interpretation", { cite: ldl, value: "H" }, otherwise("value H")],
        [
          "a range written as text",
          { cite: fit, value: "Negative" },
          otherwise("value Negative"),
        ],
      ]);
    });

    it("returns `ok: true` for a coded result's text, with its code and date", async () => {
      await assertVerdicts(downloads, [
        [
          "a positive stool test",
          { cite: fit, value: "Positive", code: "29771-3", date: "2025-11-04" },
          ok,
        ],
      ]);
    });

    it("returns `says otherwise` for a date that is only when the resource was last updated", async () => {
      await assertVerdicts(downloads, [
        [
          "the day it was last updated",
          { cite: fit, date: "2025-11-20" },
          otherwise("date 2025-11-20"),
        ],
      ]);
    });

    it("returns `ok: true` for the end of a period given as `end`, and `says otherwise` for it given as `start`", async () => {
      await assertVerdicts(downloads, [
        [
          "the stop date as the start",
          { cite: metformin, date: "2024-04-15", dateKind: "start" },
          otherwise("start 2024-04-15"),
        ],
        [
          "the stop date as the end",
          {
            cite: metformin,
            date: "2024-04-15",
            dateKind: "end",
            status: "completed",
          },
          ok,
        ],
      ]);
    });

    it("returns `ok: true` for a medication's name and code and the start of its period", async () => {
      await assertVerdicts(downloads, [
        [
          "metformin",
          {
            cite: metformin,
            name: "metformin",
            code: "861007",
            date: "2022-03-01",
            dateKind: "start",
          },
          ok,
        ],
      ]);
    });

    it("returns `ok: true` for a name only as whole words of the record's name, in any case", async () => {
      await assertHolds(downloads, [
        ["a fragment of a word", { cite: patient, name: "Tam" }, false],
        [
          "a whole name in lower case",
          { cite: patient, name: "tamsin vale" },
          true,
        ],
        [
          "a whole name with the birth date",
          { cite: patient, name: "Tamsin Vale", date: "1957-09-30" },
          true,
        ],
      ]);
    });

    it("returns `ok: true` for a status exactly as the resource writes it", async () => {
      await assertVerdicts(downloads, [
        ["a refuted condition", { cite: condition, status: "refuted" }, ok],
      ]);
    });

    it("returns `says otherwise` for another status, part of a status, or the resource's `intent`", async () => {
      await assertVerdicts(downloads, [
        [
          "another status",
          { cite: condition, status: "active" },
          otherwise("status active"),
        ],
        [
          "part of a status",
          { cite: metformin, status: "ted" },
          otherwise("status ted"),
        ],
        [
          "the intent",
          { cite: order, status: "order" },
          otherwise("status order"),
        ],
      ]);
    });

    it("returns `ok: true` for a code with the system the resource names for it, and `says otherwise` with another system", async () => {
      await assertVerdicts(downloads, [
        ["LOINC, which it names", { cite: fit, code: "loinc:29771-3" }, ok],
        [
          "SNOMED, which it does not",
          { cite: fit, code: "snomed:29771-3" },
          otherwise("code snomed:29771-3"),
        ],
      ]);
    });

    it("returns `ok: true` for words quoted from a report's conclusion, a medication's dosage text or its instruction to the patient", async () => {
      await assertHolds(downloads, [
        [
          "a report's conclusion",
          { cite: report, quote: "No pulmonary embolism" },
          true,
        ],
        [
          "a request's dosage text",
          {
            cite: order,
            quote: "Take 1 tablet by mouth once daily in the morning.",
          },
          true,
        ],
        [
          "a request's instruction to the patient",
          { cite: order, quote: "Take with food." },
          true,
        ],
        [
          "a statement's dosage text",
          { cite: metformin, quote: "500 mg twice daily" },
          true,
        ],
      ]);
    });

    it("returns `says otherwise` for a quote that is other words, or part of a word", async () => {
      await assertHolds(downloads, [
        ["other words", { cite: order, quote: "Take 2 tablets daily" }, false],
        [
          "words from mid-word",
          { cite: order, quote: "ake 1 tablet by mouth" },
          false,
        ],
      ]);
    });

    it("reads a patient's gender, and whether they have died, as a value", async () => {
      await assertHolds(downloads, [
        ["female", { cite: patient, value: "female" }, true],
        ["another gender", { cite: patient, value: "male" }, false],
        ["having died", { cite: dead, value: "true" }, true],
      ]);
    });

    it("reads a patient's death as an `end`, and never as the date the citation gives without a kind", async () => {
      await assertHolds(downloads, [
        [
          "the death as an end",
          { cite: patient, date: "2024-03-04", dateKind: "end" },
          true,
        ],
        [
          "the death as a birth date",
          { cite: patient, date: "2024-03-04" },
          false,
        ],
      ]);
    });
  });

  describe("given a citation of a line of a file", () => {
    it("returns `ok: true` for the id, code and date of the C-CDA record the line is in", async () => {
      await assertVerdicts(downloads, [
        [
          "a vaccine",
          {
            cite: summary(9),
            id: "VX-251108-2",
            code: "187",
            date: "2025-11-08",
          },
          ok,
        ],
      ]);
    });

    it("returns `ok: true` for a result in a panel, cited by any line of that result", async () => {
      await assertVerdicts(downloads, [
        [
          "a thyroid result",
          {
            cite: summary(27),
            value: "7.9",
            unit: "m[IU]/L",
            date: "2026-03-03",
          },
          ok,
        ],
      ]);
    });

    it("returns `says otherwise` for the low end of the reference range", async () => {
      await assertVerdicts(downloads, [
        ["0.40", { cite: summary(29), value: "0.40" }, otherwise("value 0.40")],
      ]);
    });

    it("returns `not at that line`, with the first line of the record that does say it in `foundAt`, for a neighbouring record's value", async () => {
      await assertVerdicts(downloads, [
        [
          "the next result in the same panel",
          { cite: summary(29), value: "1.0", code: "3024-7" },
          {
            ok: false,
            reason: "not at that line",
            missing: ["value 1.0", "code 3024-7"],
            foundAt: [34],
          },
        ],
        [
          "the next JSON resource",
          {
            cite: { file: "bundle.json", line: 34 },
            value: "7.1",
            date: "2025-08-18",
          },
          {
            ok: false,
            reason: "not at that line",
            missing: ["value 7.1", "date 2025-08-18"],
            foundAt: [7],
          },
        ],
      ]);
    });

    it("returns `ok: true` for words quoted from the narrative line cited", async () => {
      await assertVerdicts(downloads, [
        [
          "a discharge instruction",
          { cite: summary(47), quote: "repeated in 6-8 weeks" },
          ok,
        ],
      ]);
    });

    it("returns `ok: true` for a code with the system its OID names, and `says otherwise` with another system", async () => {
      await assertVerdicts(downloads, [
        ["CVX, which its OID names", { cite: summary(9), code: "cvx:187" }, ok],
        [
          "LOINC, which it does not",
          { cite: summary(9), code: "loinc:187" },
          otherwise("code loinc:187"),
        ],
      ]);
    });

    it("takes a C-CDA record's own author time as its recorded date", async () => {
      await assertVerdicts(downloads, [
        [
          "a result's author time",
          { cite: summary(29), date: "2026-03-04", dateKind: "recorded" },
          ok,
        ],
      ]);
    });

    it("takes the document's author time as the recorded date of a record or a narrative line that has none", async () => {
      await assertVerdicts(downloads, [
        [
          "a record with no author",
          { cite: summary(39), date: "2026-03-10", dateKind: "recorded" },
          ok,
        ],
        [
          "a narrative line",
          { cite: summary(47), date: "2026-03-10", dateKind: "recorded" },
          ok,
        ],
      ]);
    });

    it("returns `says otherwise` for a recorded date the document does not state", async () => {
      await assertVerdicts(downloads, [
        [
          "a day nothing was written",
          { cite: summary(39), date: "2026-03-03", dateKind: "recorded" },
          otherwise("recorded 2026-03-03"),
        ],
      ]);
    });

    it('takes a date that follows "reported", "recorded" or "documented" in a narrative line as its recorded date', async () => {
      await assertHolds(
        downloads,
        (
          [
            ["reported, the day written in words", 6],
            ["recorded", 7],
            ["documented", 8],
          ] as const
        ).map(([what, line]) => [
          what,
          { cite: recorded(line), date: "2026-05-14", dateKind: "recorded" },
          true,
        ]),
      );
    });

    it('takes no recorded date from a date that follows "started", a negated word, or a longer word that ends in one of them', async () => {
      await assertHolds(
        downloads,
        (
          [
            ["started", 9],
            ["unreported", 10],
            ["not documented", 11],
            ["never recorded", 12],
            ["misreported", 13],
          ] as const
        ).map(([what, line]) => [
          what,
          { cite: recorded(line), date: "2026-05-14", dateKind: "recorded" },
          false,
        ]),
      );
    });
  });

  describe("given a citation with nothing to find", () => {
    it("returns `nothing to check` for a citation that gives no field, or a unit with no value", async () => {
      const nothing = { ok: false, reason: "nothing to check", missing: [] };
      await assertVerdicts(downloads, [
        ["no field", { cite: ldl }, nothing],
        ["a unit alone", { cite: ldl, unit: "mg/dL" }, nothing],
      ]);
    });

    it("returns `no such record` for a resource the file does not hold, or a line past its end", async () => {
      const missing = { ok: false, reason: "no such record", missing: [] };
      await assertVerdicts(downloads, [
        [
          "a resource there is not",
          {
            cite: { file: "bundle.json", resource: "Procedure/colonoscopy-1" },
            value: "normal",
          },
          missing,
        ],
        ["a line past the end", { cite: summary(400), value: "7.9" }, missing],
      ]);
    });
  });

  describe("isoDate(written)", () => {
    it("returns the day, as YYYY-MM-DD, of a time written in digits, as a C-CDA document writes one", () => {
      assert.equal(isoDate("20250219120000"), "2025-02-19");
    });

    it("returns undefined for digits or a date that is no calendar day", () => {
      for (const written of ["44054006", "20250230", "2025-13-01"])
        assert.equal(isoDate(written), undefined, written);
    });
  });
});

/**
 * A reply recorded before facts named a field cites a view entry and copies what it says. `podRowsSource` reads the
 * cited view entry, or the person by the subject's IRI, from the pod's rows, so `checkCitation` holds such a reply to
 * the pod as it holds one to a download.
 * @rule runtime/currency.feature C9
 */
describe("Checking a citation of a view entry · checkCitation(), podRowsSource()", () => {
  const rowsOf = (rows: Record<string, readonly Record<string, string>[]>) =>
    podRowsSource(async (entry) => rows[entry]);
  const results = rowsOf({
    [LDL]: [
      { field: "cascade:testName", value: "LDL cholesterol" },
      { field: "cascade:testCode", value: "http://loinc.org/rdf/13457-7" },
      { field: "cascade:resultValueText", value: "131" },
      { field: "cascade:resultUnitText", value: "mg/dL" },
      { field: "cascade:referenceRangeText", value: "<=99 mg/dL" },
      {
        field: "cascade:resultClinicallyRelevantTime",
        value: "2025-02-18T16:00:00Z",
      },
    ],
  });
  const lisinopril = "pod://p/clinical/medications.ttl#lisinopril";
  const colonoscopy = "pod://p/clinical/procedures.ttl#colonoscopy";
  const tsh = "pod://p/clinical/lab-results.ttl#tsh";
  const variant = "pod://p/genetics.ttl#v1";
  const refuted = "pod://p/clinical/conditions.ttl#pe";
  const texts = rowsOf({
    [lisinopril]: [
      { field: `${NS}drugName`, value: "lisinopril 10 MG Oral Tablet" },
      {
        field: `${NS}dosageText`,
        part: "structuredDosage",
        value: "1 tablet by mouth every morning",
      },
    ],
    [colonoscopy]: [
      { field: `${NS}procedureName`, value: "Colonoscopy" },
      { field: `${NS}narrativeText`, value: "Normal; repeat in 10 years." },
    ],
    [tsh]: [
      { field: `${NS}testName`, value: "TSH" },
      {
        field: `${NS}narrativeText`,
        value: "TSH\n2.1 mIU/L\nhistorical result",
      },
    ],
    [variant]: [
      {
        field: `${NS}hgvsCodingDnaExpression`,
        value: "NM_000249.3:c.2042C>T",
      },
    ],
    [refuted]: [
      { field: `${NS}conditionName`, value: "Pulmonary embolism" },
      { field: `${NS}clinicalStatus`, value: "resolved" },
      { field: `${NS}verificationStatus`, value: "refuted" },
    ],
  });
  const person = podRowsSource(
    async (entry) =>
      entry === REPORT
        ? [
            {
              field: `${NS}reportName`,
              value: "CT angiography chest (pulmonary embolism protocol)",
            },
            { field: `${NS}reportCode`, value: "http://loinc.org/rdf/24627-2" },
            {
              field: `${NS}reportEffectiveTime`,
              value: "2025-07-08T22:30:00Z",
            },
            { field: `${DCT}issued`, value: "2025-07-08T23:05:00Z" },
            { field: `${NS}workflowStatus`, value: "final" },
            {
              field: `${NS}reportConclusion`,
              value:
                "No pulmonary embolism. Lungs are clear. Mild degenerative changes of the thoracic spine.",
            },
          ]
        : undefined,
    async () => [
      {
        subject: PERSON,
        subjectLabel: "The person this pod is about",
        dateOfBirth: [
          "urn:uuid:04cd6e3f-922b-8f2d-ad65-81a0a7842efc 1957-09-30",
        ],
        dateOfDeath: [
          "urn:uuid:04cd6e3f-922b-8f2d-ad65-81a0a7842efc 2024-03-04",
        ],
        administrativeGender: [
          "urn:uuid:04cd6e3f-922b-8f2d-ad65-81a0a7842efc female",
        ],
      },
    ],
  );
  const codes = podRowsSource(async () => [
    {
      field: "cascade:rxNormCode",
      value: "https://ns.cascadeprotocol.org/codes/rxnorm/199903",
    },
    { field: "cascade:conditionCode", value: "http://snomed.info/id/59282003" },
    { field: "cascade:testCode", value: "https://loinc.org/rdf/4548-4" },
  ]);
  const onReport = { entry: REPORT };

  it("returns `ok: true` for a view entry's own result and date", async () => {
    await assertVerdicts(results, [
      [
        "a lab result",
        { cite: { entry: LDL }, value: "131", date: "2025-02-18" },
        ok,
      ],
    ]);
  });

  it("returns `says otherwise` for a value that is its reference range's", async () => {
    await assertVerdicts(results, [
      [
        "the range's high end",
        { cite: { entry: LDL }, value: "99" },
        otherwise("value 99"),
      ],
    ]);
  });

  /** The citations of a code of each of the examples, which `held` says the source holds or does not. */
  const ofCodes = (
    held: boolean,
    ...examples: string[]
  ): [string, Citation, boolean][] =>
    examples.map((code) => [code, { cite: { entry: "e" }, code }, held]);

  it("returns `ok: true` for a code with the system its IRI belongs to, whichever of the vocabulary's namespaces writes it", async () => {
    await assertHolds(
      codes,
      ofCodes(true, "rxnorm:199903", "snomed:59282003", "loinc:4548-4"),
    );
    await assertHolds(results, [
      [
        "a system written in capitals",
        { cite: { entry: LDL }, code: "LOINC:13457-7" },
        true,
      ],
    ]);
  });

  it("returns `says otherwise` for a code with another system", async () => {
    await assertHolds(
      codes,
      ofCodes(false, "snomed:199903", "rxnorm:59282003", "loinc:59282003"),
    );
    await assertVerdicts(results, [
      [
        "a LOINC code with SNOMED as its system",
        { cite: { entry: LDL }, code: "snomed:13457-7" },
        otherwise("code snomed:13457-7"),
      ],
    ]);
  });

  it("holds no code of a reason as the code of the medication it was given for", async () => {
    const forAsthma = rowsOf({
      e: [
        {
          field: `${NS}rxNormCode`,
          value: "https://ns.cascadeprotocol.org/codes/rxnorm/745679",
        },
        { field: `${NS}reasonCode`, value: "http://snomed.info/id/195967001" },
        { field: `${NS}reasonCodeInOtherSystem`, value: "J45" },
      ],
    });
    await assertHolds(forAsthma, [
      [
        "the medication's own code",
        { cite: { entry: "e" }, code: "rxnorm:745679" },
        true,
      ],
      [
        "the reason's code",
        { cite: { entry: "e" }, code: "snomed:195967001" },
        false,
      ],
      [
        "the reason's code in another system",
        { cite: { entry: "e" }, code: "J45" },
        false,
      ],
    ]);
  });

  it("reads a gene variant's coding expression as a code, never as a name", async () => {
    await assertHolds(texts, [
      [
        "as a code",
        { cite: { entry: variant }, code: "NM_000249.3:c.2042C>T" },
        true,
      ],
      ["as a name", { cite: { entry: variant }, name: "c.2" }, false],
    ]);
  });

  it("returns `ok: true` for a report's name, code and date, and for its issue time as its issued date alone", async () => {
    await assertHolds(person, [
      [
        "name, code, date and words",
        {
          cite: onReport,
          name: "CT angiography chest",
          code: "24627-2",
          date: "2025-07-08",
          quote: "No pulmonary embolism. Lungs are clear.",
        },
        true,
      ],
      [
        "the issue time",
        { cite: onReport, date: "2025-07-08", dateKind: "issued" },
        true,
      ],
      [
        "the issue time as a recording",
        { cite: onReport, date: "2025-07-08", dateKind: "recorded" },
        false,
      ],
    ]);
  });

  it("returns `ok: true` for words quoted from a report's conclusion, a medication's dosage or the text a source wrote, across its line breaks", async () => {
    await assertHolds(person, [
      [
        "a report's conclusion",
        { cite: onReport, quote: "No pulmonary embolism. Lungs are clear." },
        true,
      ],
    ]);
    await assertHolds(texts, [
      [
        "a medication's dosage",
        {
          cite: { entry: lisinopril },
          quote: "1 tablet by mouth every morning",
        },
        true,
      ],
      [
        "the finding beside a procedure",
        { cite: { entry: colonoscopy }, quote: "repeat in 10 years" },
        true,
      ],
      [
        "a label across the lines of a lab result's text",
        { cite: { entry: tsh }, quote: "2.1 mIU/L historical result" },
        true,
      ],
    ]);
  });

  it("returns `ok: false` for a quote that is other words", async () => {
    await assertHolds(person, [
      [
        "a report's conclusion",
        { cite: onReport, quote: "A large pulmonary embolism" },
        false,
      ],
    ]);
    await assertHolds(texts, [
      [
        "a medication's dosage",
        {
          cite: { entry: lisinopril },
          quote: "2 tablets by mouth every night",
        },
        false,
      ],
      [
        "the finding beside a procedure",
        { cite: { entry: colonoscopy }, quote: "repeat in 5 years" },
        false,
      ],
    ]);
  });

  it("returns `ok: true` for a quote or a name only as whole words, in any case and spacing", async () => {
    await assertHolds(person, [
      [
        "a quote from mid-word to mid-word",
        { cite: onReport, quote: "m. Lungs are cl" },
        false,
      ],
      [
        "a quote that starts mid-word",
        { cite: onReport, quote: "ungs are clear" },
        false,
      ],
      [
        "a quote of whole words",
        { cite: onReport, quote: "lungs  ARE clear." },
        true,
      ],
      ["a name that is a fragment", { cite: onReport, name: "pulm" }, false],
      [
        "a name that starts mid-word",
        { cite: onReport, name: "ulmonary" },
        false,
      ],
      [
        "a name of whole words",
        { cite: onReport, name: "pulmonary embolism" },
        true,
      ],
    ]);
  });

  it("reads the person, cited by the subject's IRI: a birth date, a gender as a value, a death as an `end`", async () => {
    const onPerson = { entry: PERSON };
    await assertHolds(person, [
      ["a birth date", { cite: onPerson, date: "1957-09-30" }, true],
      ["a gender", { cite: onPerson, value: "female" }, true],
      [
        "a death",
        { cite: onPerson, date: "2024-03-04", dateKind: "end" },
        true,
      ],
    ]);
  });

  it("returns `ok: false` for another birth date, another gender, the death given as a birth date, or an IRI that is not the subject's", async () => {
    const onPerson = { entry: PERSON };
    await assertHolds(person, [
      ["another birth date", { cite: onPerson, date: "1957-09-29" }, false],
      ["another gender", { cite: onPerson, value: "male" }, false],
      [
        "the death as a birth date",
        { cite: onPerson, date: "2024-03-04" },
        false,
      ],
      [
        "an IRI that is not the subject's",
        { cite: { entry: "urn:uuid:other" }, date: "1957-09-30" },
        false,
      ],
    ]);
  });

  it("returns `ok: true` for `ruled out` or `refuted` of a condition its source refutes, and never for `resolved`", async () => {
    const onCondition = { entry: refuted };
    await assertHolds(
      texts,
      (
        [
          ["ruled out", true],
          ["ruled-out", true],
          ["refuted", true],
          ["resolved", false],
          ["active", false],
        ] as const
      ).map(([status, held]) => [status, { cite: onCondition, status }, held]),
    );
  });
});

/**
 * For a reply about downloads, an absence names the files that were looked through in place of a tool call.
 * `checkRecordsAbsence` backs it only when those are all the files that could hold it, each was read, and no record in
 * them matches.
 */
describe("Checking what a reply says downloads lack · checkRecordsAbsence()", () => {
  const text = (file: string) => readFile(`${FOLDER}${file}`, "utf8");
  const both = ["bundle.json", "summary.xml"];
  const colonoscopy: Absence = {
    what: "a colonoscopy",
    coverage: "both documents",
    match: { terms: ["colonoscopy"], codes: ["73761001"] },
    sources: both,
  };
  const stoolTest: Absence = {
    what: "no stool test",
    coverage: "every document",
    match: { terms: ["guaiac"] },
  };
  const holdsIt = (file: string) => ({
    backed: false,
    reason: `records hold it: ${file}`,
  });
  const inFolder = (absence: Absence, read: readonly string[] = both) =>
    checkRecordsAbsence(absence, { files: both, read, text });

  /** One document, `b`, read whole: the absence is of `terms` and `codes`, and after the day when one is given. */
  const inRecords = (
    after: string | undefined,
    terms: string[],
    doc: string,
    codes: string[] = [],
  ) =>
    checkRecordsAbsence(
      {
        what: "x",
        coverage: "every record",
        match: { codes, terms, ...(after === undefined ? {} : { after }) },
      },
      { files: ["b"], read: ["b"], text: async () => doc },
    );
  const observation = (fields: Record<string, unknown>) => ({
    resourceType: "Observation",
    id: "o",
    code: { coding: [{ code: "4548-4" }], text: "Hemoglobin A1c" },
    effectiveDateTime: "2026-02-16",
    ...fields,
  });
  /** A bundle of the resources and always a patient born 2026-03-01: a JSON document misread as XML has no records, so its latest date, that birth date, would be taken. */
  const bundle = (...resources: unknown[]) =>
    JSON.stringify({
      resourceType: "Bundle",
      entry: [
        ...resources.map((resource) => ({ resource })),
        {
          resource: {
            resourceType: "Patient",
            id: "pt",
            birthDate: "2026-03-01",
          },
        },
      ],
    });
  const ccda = (...inside: string[]) =>
    `<ClinicalDocument><component><structuredBody><component><section>${inside.join("")}</section></component></structuredBody></component></ClinicalDocument>`;
  const ccdaObservation = (attributes: string, ...parts: string[]) =>
    ccda(
      `<entry><observation classCode="OBS" moodCode="EVN"${attributes}>${parts.join("")}</observation></entry>`,
    );
  const narrativeRow = (cells: string) =>
    ccda(`<text><table><tbody><tr>${cells}</tr></tbody></table></text>`);
  const paragraph = (line: string) =>
    ccda(`<text><paragraph>${line}</paragraph></text>`);
  const pulmonaryEmbolism = (verification: string) =>
    bundle({
      resourceType: "Condition",
      id: "pe",
      verificationStatus: { coding: [{ code: verification }] },
      code: { coding: [{ code: "59282003" }], text: "Pulmonary embolism" },
      onsetDateTime: "2025-07-08",
    });
  const THE_DAYS: (string | undefined)[] = [undefined, "2025-01-01"];

  describe("checkRecordsAbsence(absence, { files, read, text })", () => {
    it("returns `backed: true` when the absence names every file, each was read and none holds a match", async () => {
      assert.deepEqual(await inFolder(colonoscopy), { backed: true });
    });

    it("returns `source not read`, naming the file, for a named file that was not read", async () => {
      assert.deepEqual(await inFolder(colonoscopy, ["bundle.json"]), {
        backed: false,
        reason: "source not read: summary.xml",
      });
    });

    it("returns `sources leave out`, naming the files, when the absence's `sources` miss a file", async () => {
      assert.deepEqual(await inFolder({ ...colonoscopy, sources: [] }), {
        backed: false,
        reason: "sources leave out: bundle.json, summary.xml",
      });
      assert.deepEqual(
        await inFolder({ ...stoolTest, sources: ["summary.xml"] }),
        { backed: false, reason: "sources leave out: bundle.json" },
      );
    });

    it("takes an absence that names no `sources` to name every file", async () => {
      assert.deepEqual(await inFolder(stoolTest), { backed: true });
    });

    it("returns `records hold it`, naming the file, when a record holds one of the absence's codes or words", async () => {
      assert.deepEqual(
        await inFolder({
          ...colonoscopy,
          match: { terms: ["pulmonary embolism"] },
        }),
        holdsIt("bundle.json"),
      );
    });
  });

  describe("with a tie (`tied`)", () => {
    it("returns `records hold it` when a record holds one of the tie's codes, though none of the absence's own", async () => {
      assert.deepEqual(
        await checkRecordsAbsence(
          stoolTest,
          { files: both, read: both, text },
          { codes: ["29771-3"] },
        ),
        holdsIt("bundle.json"),
      );
    });
  });

  describe("given an absence after a day (`match.after`)", () => {
    const a1cAfter = (after: string): Absence => ({
      ...colonoscopy,
      match: { codes: ["4548-4"], after },
    });

    it("returns `backed` for a matching record dated before that day, and `records hold it` for one dated after it", async () => {
      assert.deepEqual(
        await inFolder(a1cAfter("2025-08-19")),
        { backed: true },
        "before the day",
      );
      assert.deepEqual(
        await inFolder(a1cAfter("2025-08-01")),
        holdsIt("bundle.json"),
        "after the day",
      );
    });

    it("ignores when a record was written or updated: FHIR `meta.lastUpdated`, a C-CDA author's time", async () => {
      const written = '<author><time value="20261015"/></author>';
      const a1cOn = (author: string) =>
        ccdaObservation(
          "",
          '<code code="4548-4"/><effectiveTime value="20260216"/>',
          author,
        );
      assert.deepEqual(
        await inRecords(
          "2026-02-17",
          [],
          bundle(
            observation({ meta: { lastUpdated: "2026-10-15T16:00:00Z" } }),
          ),
          ["4548-4"],
        ),
        { backed: true },
        "FHIR lastUpdated",
      );
      assert.deepEqual(
        await inRecords("2026-02-17", [], a1cOn(written), ["4548-4"]),
        { backed: true },
        "a C-CDA author's time",
      );
      assert.deepEqual(
        await inRecords("2026-02-01", [], a1cOn(written), ["4548-4"]),
        holdsIt("b"),
        "the same record, found when its own day is after the day",
      );
    });

    it("returns `records hold it` for a narrative row dated in words on that day, and `backed` for one dated the day before", async () => {
      const row = narrativeRow(
        "<td>Hemoglobin A1c 4548-4</td><td>February 16, 2026</td>",
      );
      assert.deepEqual(
        await inRecords("2026-02-16", [], row, ["4548-4"]),
        holdsIt("b"),
        "the row's own day",
      );
      assert.deepEqual(
        await inRecords("2026-02-17", [], row, ["4548-4"]),
        { backed: true },
        "the day after the row's",
      );
    });

    it("takes a partial date, a year or a year and month, to be the whole period it names", async () => {
      const period = (value: string) =>
        ccdaObservation(
          "",
          `<code code="4548-4"/><effectiveTime value="${value}"/>`,
        );
      const fhirMonth = bundle(observation({ effectiveDateTime: "2025-07" }));
      for (const [what, doc, after, backed] of [
        ["2025", period("2025"), "2026-01-01", true],
        ["2025", period("2025"), "2025-12-31", false],
        ["202507", period("202507"), "2025-08-01", true],
        ["202507", period("202507"), "2025-07-31", false],
        ["FHIR 2025-07", fhirMonth, "2025-08-01", true],
        ["FHIR 2025-07", fhirMonth, "2025-07-15", false],
      ] as const)
        assert.deepEqual(
          await inRecords(after, [], doc, ["4548-4"]),
          backed ? { backed: true } : holdsIt("b"),
          `${what} after ${after}`,
        );
    });

    it("reads no partial date in a quantity's value or inside a longer number", async () => {
      assert.deepEqual(
        await inRecords(
          "2026-01-01",
          [],
          ccdaObservation(
            "",
            '<code code="4548-4"/><effectiveTime value="20200101"/><value xsi:type="PQ" value="2050" unit="mg"/>',
          ),
          ["4548-4"],
        ),
        { backed: true },
        "a quantity's value",
      );
      assert.deepEqual(
        await inRecords(
          "2026-01-01",
          [],
          narrativeRow(
            "<td>Hemoglobin A1c 4548-4 lot 1000-2050-12</td><td>January 5, 2025</td>",
          ),
          ["4548-4"],
        ),
        { backed: true },
        "a lot number",
      );
    });

    it("reads no date in a code that is a long number", async () => {
      const diabetes = (onset: string) =>
        bundle({
          resourceType: "Condition",
          id: "c",
          code: { coding: [{ code: "44054006" }], text: "Type 2 diabetes" },
          onsetDateTime: onset,
        });
      assert.deepEqual(
        await inRecords("2030-01-01", [], diabetes("2022-01-01"), ["44054006"]),
        { backed: true },
        "after 2030",
      );
      assert.deepEqual(
        await inRecords("2020-01-01", [], diabetes("2022-01-01"), ["44054006"]),
        holdsIt("b"),
        "after 2020",
      );
    });
  });

  describe("given a record its source withdrew", () => {
    const ofPulmonaryEmbolism = ["pulmonary embolism"];

    it("ignores a FHIR condition that is `refuted` or `entered-in-error`, with or without a day", async () => {
      for (const status of ["refuted", "entered-in-error"])
        for (const after of THE_DAYS)
          assert.deepEqual(
            await inRecords(
              after,
              ofPulmonaryEmbolism,
              pulmonaryEmbolism(status),
              ["59282003"],
            ),
            { backed: true },
            `${status}, after ${after}`,
          );
    });

    it("returns `records hold it` for a `confirmed` one", async () => {
      for (const after of THE_DAYS)
        assert.deepEqual(
          await inRecords(
            after,
            ofPulmonaryEmbolism,
            pulmonaryEmbolism("confirmed"),
            ["59282003"],
          ),
          holdsIt("b"),
          `after ${after}`,
        );
    });

    it("ignores a C-CDA record that is negated or nullified, with or without a day", async () => {
      const pe = (attributes: string, status: string) =>
        ccdaObservation(
          attributes,
          `<code code="59282003" displayName="Pulmonary embolism"/>${status}<effectiveTime value="20250708"/>`,
        );
      const completed = '<statusCode code="completed"/>';
      const live = pe("", completed);
      for (const after of THE_DAYS) {
        assert.deepEqual(
          await inRecords(after, ofPulmonaryEmbolism, live, ["59282003"]),
          holdsIt("b"),
          `a live record, after ${after}`,
        );
        for (const [what, doc] of [
          ["negated", pe(' negationInd="true"', completed)],
          ["nullified", pe("", '<statusCode code="nullified"/>')],
        ] as const)
          assert.deepEqual(
            await inRecords(after, ofPulmonaryEmbolism, doc, ["59282003"]),
            { backed: true },
            `${what}, after ${after}`,
          );
      }
    });

    it("ignores a narrative row that says it was entered in error, even after a cell or a clause that says no", async () => {
      const row = (status: string, cells = "") =>
        narrativeRow(
          `<td>Hives</td>${cells}<td>${status}</td><td>July 8, 2025</td>`,
        );
      for (const after of THE_DAYS) {
        assert.deepEqual(
          await inRecords(
            after,
            ofPulmonaryEmbolism,
            narrativeRow(
              "<td>Pulmonary embolism</td><td>active</td><td>July 8, 2025</td>",
            ),
          ),
          holdsIt("b"),
          `a live row, after ${after}`,
        );
        assert.deepEqual(
          await inRecords(
            after,
            ofPulmonaryEmbolism,
            narrativeRow(
              "<td>Pulmonary embolism</td><td>entered in error</td><td>July 8, 2025</td>",
            ),
          ),
          { backed: true },
          `entered in error, after ${after}`,
        );
      }
      for (const [what, doc] of [
        [
          "a cell that says no before it",
          row("Entered in error", "<td>No</td>"),
        ],
        ["a clause of not applicable", row("Not applicable; entered in error")],
        [
          "a clause of no known allergy",
          row("No known allergy. Entered in error"),
        ],
        ["a cell that says yes", row("Entered in error: Yes")],
      ] as const)
        assert.deepEqual(
          await inRecords(undefined, ["hives"], doc),
          { backed: true },
          what,
        );
    });

    it("returns `records hold it` for a narrative row that denies being entered in error, however it is worded", async () => {
      const row = (status: string, name = "Hives") =>
        narrativeRow(`<td>${name}</td><td>${status}</td><td>July 8, 2025</td>`);
      for (const status of [
        "Not entered in error",
        "Entered in error: none",
        "Entered in error: no",
      ])
        assert.deepEqual(
          await inRecords(
            undefined,
            ofPulmonaryEmbolism,
            row(status, "Pulmonary embolism"),
          ),
          holdsIt("b"),
          status,
        );
      for (const status of [
        "Has not been entered in error",
        "Not marked as entered in error",
        "No longer entered in error",
        "Entered in error? No",
        "Entered in error - no",
        "Entered in error (none)",
        "Entered in error: not",
      ])
        assert.deepEqual(
          await inRecords(undefined, ["hives"], row(status)),
          holdsIt("b"),
          status,
        );
    });

    it("ignores a narrative line that says a condition was ruled out", async () => {
      for (const line of [
        "Pulmonary embolism was ruled out by CT",
        "Pulmonary embolism ruled out",
        "Pulmonary embolism has been ruled out",
        "On May 3, 2025, PE was ruled out by CTA",
        "May 2025: pulmonary embolism ruled out",
        "CTA obtained to rule out PE, PE ruled out",
        "Chest pain thought to be musculoskeletal, PE ruled out",
        "Patient unable to walk far, PE ruled out by CTA",
        "No acute distress, PE ruled out",
      ])
        assert.deepEqual(
          await inRecords(
            undefined,
            ["pulmonary embolism", "PE"],
            paragraph(line),
          ),
          { backed: true },
          line,
        );
    });

    it("returns `records hold it` for a line that says it was not ruled out, or has yet to be", async () => {
      for (const line of [
        "Pulmonary embolism could not be ruled out",
        "Pulmonary embolism not yet ruled out",
        "Pulmonary embolism hasn't been ruled out",
        "Pulmonary embolism has not been ruled out",
        "Pulmonary embolism should be ruled out",
        "Pulmonary embolism must be ruled out",
        "Pulmonary embolism needs to be ruled out",
        "Pulmonary embolism: to rule out",
        "Pulmonary embolism not ruled out; to be ruled out",
      ])
        assert.deepEqual(
          await inRecords(
            undefined,
            ["pulmonary embolism", "PE"],
            paragraph(line),
          ),
          holdsIt("b"),
          line,
        );
    });
  });

  describe("given a JSON download that begins with a newline or a byte-order mark", () => {
    it("reads it as JSON", async () => {
      const doc = bundle(observation({}));
      for (const [what, written] of [
        ["a newline", `\n${doc}`],
        ["a byte-order mark", String.fromCharCode(0xfeff) + doc],
      ] as const)
        assert.deepEqual(
          await inRecords("2026-02-17", [], written, ["4548-4"]),
          { backed: true },
          what,
        );
    });
  });
});

/** Each date a record holds, as the one kind it is: cited as that kind it holds, and as another it does not. */
const KINDS = [
  "when",
  "start",
  "end",
  "recorded",
  "issued",
  "stated",
  "indexed",
  "planned",
  "expires",
] as const;

async function assertKinds(
  source: Source,
  cite: Citation["cite"],
  date: string,
  kinds: readonly (typeof KINDS)[number][],
  what: string,
): Promise<void> {
  const held: string[] = [];
  for (const dateKind of KINDS)
    if ((await checkCitation({ cite, date, dateKind }, source)).ok)
      held.push(dateKind);
  assert.deepEqual(held.sort(), [...kinds].sort(), `${what} ${date}`);
}

describe("A date is cited by what it is: written, indexed, stated, issued, planned · checkCitation()", () => {
  it("of a view entry's field", async () => {
    const fields: readonly (readonly [
      string,
      readonly (typeof KINDS)[number][],
    ])[] = [
      ["cascade:prescriptionWrittenDate", ["when"]],
      ["cascade:medicationUseTime", ["when"]],
      ["cascade:assertedDate", ["stated"]],
      ["cascade:recordedDate", ["recorded"]],
      ["cascade:noteOrDocumentIndexedDate", ["indexed"]],
      ["cascade:plannedTime", ["planned"]],
      ["cascade:encounterPeriodStart", ["when", "start"]],
      ["cascade:encounterPeriodEnd", ["end"]],
      ["cascade:procedureEndDate", ["end"]],
      ["cascade:resultClinicallyRelevantEndTime", ["end"]],
      ["cascade:reportEffectiveEndTime", ["end"]],
      ["cascade:documentServicePeriodEnd", ["end"]],
      [`${DCT}issued`, ["issued"]],
      ["cascade:vaccineExpirationDate", ["expires"]],
      ["cascade:vaccinationReactionDate", ["when"]],
      ["cascade:abatementDate", ["end"]],
    ];
    for (const [field, kinds] of fields)
      await assertKinds(
        podRowsSource(async () => [{ field, value: "2025-03-04" }]),
        { entry: "e" },
        "2025-03-04",
        kinds,
        field,
      );
  });

  it("of a description, which is the record's text and never its name", async () => {
    const described = podRowsSource(async () => [
      {
        field: "cascade:noteOrDocumentDescription",
        value: "Scanned referral letter",
      },
    ]);
    await assertHolds(described, [
      ["quoted", { cite: { entry: "e" }, quote: "referral letter" }, true],
      ["as a name", { cite: { entry: "e" }, name: "referral" }, false],
    ]);
  });

  it("of a FHIR resource, whose validity period is no start or end of anything taken", async () => {
    const folder = await mkdtemp(join(tmpdir(), "cited-dates-"));
    try {
      const resources = [
        {
          resourceType: "MedicationRequest",
          id: "order",
          authoredOn: "2025-01-01",
          dispenseRequest: {
            validityPeriod: { start: "2025-01-02", end: "2025-01-03" },
          },
        },
        {
          resourceType: "Condition",
          id: "condition",
          recordedDate: "2025-02-01",
          extension: [
            {
              url: "http://hl7.org/fhir/StructureDefinition/condition-assertedDate",
              valueDateTime: "2025-02-02",
            },
          ],
        },
        {
          resourceType: "MedicationStatement",
          id: "statement",
          dateAsserted: "2025-03-01",
        },
        {
          resourceType: "DiagnosticReport",
          id: "report",
          issued: "2025-04-01",
        },
        { resourceType: "DocumentReference", id: "note", date: "2025-05-01" },
      ];
      await writeFile(
        join(folder, "dates.json"),
        JSON.stringify({
          resourceType: "Bundle",
          entry: resources.map((resource) => ({ resource })),
        }),
      );
      const source = downloadsSource(`${folder}/`);
      for (const [resource, date, kinds] of [
        ["MedicationRequest/order", "2025-01-01", ["when"]],
        ["MedicationRequest/order", "2025-01-02", []],
        ["MedicationRequest/order", "2025-01-03", []],
        ["Condition/condition", "2025-02-01", ["recorded"]],
        ["Condition/condition", "2025-02-02", ["stated"]],
        ["MedicationStatement/statement", "2025-03-01", ["stated"]],
        ["DiagnosticReport/report", "2025-04-01", ["issued"]],
        ["DocumentReference/note", "2025-05-01", ["indexed"]],
      ] as const)
        await assertKinds(
          source,
          { file: "dates.json", resource },
          date,
          kinds,
          resource,
        );
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});

describe("A record that says no holds nothing, and a planned act's time is only planned", () => {
  const input = { pod: "p", kind: "immunization" };
  const absence: Absence = {
    what: "no tetanus vaccine",
    coverage: "every immunization",
    match: { terms: ["tetanus"] },
    query: { tool: "list_entries", input },
  };

  it("a row with negative: true refuses an absence of what it names, to be cited as a fact", () => {
    const answered = (row: Record<string, unknown>) =>
      checkAbsence(absence, [asked(input, { total: 1, rows: [row] })], {
        kind: "immunization",
      });
    const row = { name: "Tetanus vaccine", status: "not-done" };
    assert.equal(answered(row).backed, false);
    assert.deepEqual(answered({ ...row, negative: true }), cited);
    assert.deepEqual(
      answered({ ...row, name: "Influenza vaccine", negative: true }),
      stillBacked,
    );
  });

  it("a record stated absent is cited as that or as refuted, never as active or confirmed", async () => {
    const absent = podRowsSource(async () =>
      [
        ["clinicalStatus", "active"],
        ["verificationStatus", "confirmed"],
        ["statedAbsent", "true"],
      ].map(([field, value]) => ({ field: NS + field, value: value! })),
    );
    const cite = { entry: "e" };
    await assertHolds(
      absent,
      (
        [
          ["stated-absent", true],
          ["refuted", true],
          ["active", false],
          ["confirmed", false],
        ] as const
      ).map(([status, held]) => [status, { cite, status }, held]),
    );
  });

  it("a request not to take a medicine is cited as that and a proposal as unknown, never as active", async () => {
    const stating = (field: string, value: string) =>
      podRowsSource(async () => [
        { field: `${NS}workflowStatus`, value: "active" },
        { field: NS + field, value },
      ]);
    const cite = { entry: "e" };
    for (const [source, own] of [
      [stating("doNotPerform", "true"), "do-not-take"],
      [stating("medicationRequestIntent", "proposal"), "unknown"],
    ] as const)
      await assertHolds(source, [
        [own, { cite, status: own }, true],
        [`${own}, as active`, { cite, status: "active" }, false],
      ]);
    // One its source withdrew is cited as its entry reads: that says nothing of whether the medicine was taken.
    for (const word of ["stopped", "cancelled"])
      for (const [field, value] of [
        ["doNotPerform", "true"],
        ["medicationRequestIntent", "proposal"],
      ] as const)
        await assertHolds(
          podRowsSource(async () => [
            { field: `${NS}workflowStatus`, value: word },
            { field: NS + field, value },
          ]),
          [
            [`${word}, as unknown`, { cite, status: "unknown" }, true],
            [`${word}, as not taken`, { cite, status: "not-taken" }, false],
            [`${word}, in force`, { cite, status: "do-not-take" }, false],
          ],
        );
    await assertHolds(stating("doNotPerform", "false"), [
      ["a request to take it", { cite, status: "active" }, true],
    ]);
  });

  it("a cancelled visit's period backs no date of anything that took place", async () => {
    const rows = (status: string) => [
      { field: "cascade:workflowStatus", value: status, from: "urn:x:v" },
      {
        field: "cascade:encounterPeriodStart",
        value: "2026-05-01",
        from: "urn:x:v",
      },
    ];
    for (const [status, kinds] of [
      ["cancelled", []],
      ["finished", ["when", "start"]],
    ] as const)
      await assertKinds(
        podRowsSource(async () => rows(status)),
        { entry: "e" },
        "2026-05-01",
        kinds,
        status,
      );
  });

  it("a fact that names the property backs no date of a visit that did not take place", async () => {
    const row = (
      field: string,
      value: string,
      from = "urn:x:v",
      more = {},
    ) => ({
      entry: "urn:x:e",
      field: `cascade:${field}`,
      value,
      from,
      ...more,
    });
    const padded = {
      part: "paddedDateTime",
      node: "urn:x:v#padded-date-time-a",
    };
    const verdicts = async (
      rows: Record<string, string>[],
      ...asked: [field: string, property: string][]
    ) => {
      const checked = await checkReply(
        {
          answer: "a",
          short: "s",
          items: [
            {
              says: "p",
              why: "w",
              confidence: "high",
              facts: asked.map(([field, property]) => ({
                says: "a",
                cite: { entry: "urn:x:e" },
                field,
                property,
              })),
            },
          ],
        },
        {
          pod: {
            facts: async () =>
              rows as unknown as Awaited<ReturnType<PodFacts["facts"]>>,
            person: async () => [],
          },
          ran: [],
        },
      );
      assert.deepEqual(checked.errors, []);
      return checked.items[0]!.facts.map(({ verdict }) => verdict.ok);
    };
    assert.deepEqual(
      await verdicts(
        [
          row("workflowStatus", "cancelled"),
          row("encounterPeriodStart", "2026-06-06"),
          row("encounterPeriodEnd", "2026-06-07"),
          row(
            "paddedDateTimeProperty",
            "cascade:encounterPeriodStart",
            "urn:x:v",
            padded,
          ),
          row("timeAsWritten", "2026-06-06T09:00", "urn:x:v", padded),
        ],
        ["start", "encounterPeriodStart"],
        ["value", "encounterPeriodStart"],
        ["end", "encounterPeriodEnd"],
        ["value", "timeAsWritten"],
        ["value", "paddedDateTimeProperty"],
      ),
      [false, false, false, false, false],
    );
    assert.deepEqual(
      await verdicts(
        [row("plannedTime", "2027-05-05")],
        ["start", "plannedTime"],
        ["date", "plannedTime"],
        ["planned", "plannedTime"],
      ),
      [false, false, true],
    );
  });

  it("a planned procedure's, visit's and immunization's time, and a held visit's, is cited as planned alone", async () => {
    const folder = await mkdtemp(join(tmpdir(), "cited-planned-"));
    try {
      await writeFile(
        join(folder, "plan.xml"),
        [
          "<ClinicalDocument><component><structuredBody><component><section>",
          '<entry><procedure classCode="PROC" moodCode="RQO"><effectiveTime value="20270301"/></procedure></entry>',
          '<entry><substanceAdministration classCode="SBADM" moodCode="INT"><templateId root="2.16.840.1.113883.10.20.22.4.52"/><effectiveTime value="20270402"/></substanceAdministration></entry>',
          '<entry><encounter classCode="ENC" moodCode="APT"><effectiveTime value="20270503"/></encounter></entry>',
          '<entry><encounter classCode="ENC" moodCode="EVN"><statusCode code="held"/><effectiveTime value="20270604"/></encounter></entry>',
          "</section></component></structuredBody></component></ClinicalDocument>",
        ].join("\n"),
      );
      const source = downloadsSource(`${folder}/`);
      await assertKinds(
        source,
        { file: "plan.xml", line: 2 },
        "2027-03-01",
        ["planned"],
        "procedure",
      );
      await assertKinds(
        source,
        { file: "plan.xml", line: 3 },
        "2027-04-02",
        ["planned"],
        "immunization",
      );
      await assertKinds(
        source,
        { file: "plan.xml", line: 4 },
        "2027-05-03",
        ["planned"],
        "visit",
      );
      await assertKinds(
        source,
        { file: "plan.xml", line: 5 },
        "2027-06-04",
        ["planned"],
        "visit put aside before it began",
      );
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});

describe("Checking what a reply says of a family · checkAbsence(), checkCitation()", () => {
  /** An absence of `terms` over one call of `tool` with `input` that answered `answer`. */
  const absent = (
    terms: readonly string[],
    tool: string,
    input: Record<string, unknown>,
    answer: unknown,
    tied?: Parameters<typeof checkAbsence>[2],
  ) =>
    checkAbsence(
      {
        what: "none",
        coverage: "the pod",
        match: { terms },
        query: { tool, input },
      },
      [{ tool, input, ok: true, answer: JSON.stringify(answer) }],
      tied,
    );

  it("backs no absence by a list of family histories, which gives no conditions", () => {
    const mothers = { items: [{ name: "Mother", kind: "family-history" }] };
    const input = { kind: "family-history" };
    assert.deepEqual(
      absent(["huntington"], "list_entries", input, mothers),
      notShown(),
    );
  });

  it("backs no absence tied to a kind by a list of another kind, one that is no absence's included", () => {
    for (const kind of ["allergy", "report", "immunization"])
      assert.deepEqual(
        absent(
          ["diabetes"],
          "list_entries",
          { kind },
          { items: [] },
          {
            kind: "condition",
          },
        ),
        notShown("condition"),
        kind,
      );
  });

  it("backs no absence tied to a kind by one family history, and finds nothing of the person's in it", () => {
    const mother = {
      kind: "family-history",
      name: "Mother",
      conditions: [{ condition: "Huntington disease" }],
    };
    assert.deepEqual(
      absent(["huntington"], "get_entry", { entry: "m" }, mother, {
        kind: "condition",
      }),
      notShown("condition"),
    );
  });

  const history = (...fields: (readonly [string, string, string?])[]) =>
    podRowsSource(async () =>
      fields.map(([field, value, valueLabel]) => ({
        field: `${NS}${field}`,
        value,
        ...(valueLabel === undefined ? {} : { valueLabel }),
      })),
    );
  const died = { cite: { entry: "m" }, date: "2001-03-04", dateKind: "end" };

  it("shows a relative's death with whose it is, by the relationship in words or the label of its code", async () => {
    for (const relationship of [
      ["relationshipToSubjectText", "Mother"],
      ["relationshipToSubject", "http://snomed.info/id/72705000", "Mother"],
    ] as const) {
      const source = history(relationship, ["dateOfDeath", "2001-03-04"]);
      for (const cited of [died, { cite: { entry: "m" }, name: "Mother" }])
        assert.deepEqual(
          await checkCitation(cited as Citation, source),
          { ok: true, shows: "Mother · ended 2001-03-04" },
          relationship[0],
        );
    }
    const unnamed = await checkCitation(
      died as Citation,
      history(["dateOfDeath", "2001-03-04"]),
    );
    assert.deepEqual(unnamed, {
      ok: true,
      shows: "A relative · ended 2001-03-04",
    });
  });

  it("finds a batch's expiry on its node", async () => {
    const source = podRowsSource(async () => [
      {
        field: `${NS}batchExpirationDate`,
        part: "batch",
        value: "2027-05-01",
      },
    ]);
    const verdict = await checkCitation(
      { cite: { entry: "d" }, date: "2027-05-01", dateKind: "expires" },
      source,
    );
    assert.equal(verdict.ok, true);
  });
});

/**
 * An absence is backed only by a read that would have listed the thing had the pod held it: a whole list of entries, of
 * the kind the absence is about or of every kind, that nothing narrows.
 */
describe("Backing an absence only by a list that would have shown the thing · checkAbsence()", () => {
  const penicillin = {
    kind: "allergy",
    name: "Penicillin V",
    status: "active",
    codes: ["https://ns.cascadeprotocol.org/codes/rxnorm/7984"],
  };
  const atenolol = {
    kind: "medication",
    name: "Atenolol 50 mg",
    status: "active",
  };
  const backing = (
    match: Absence["match"],
    input: Record<string, unknown>,
    answer: unknown = { items: [] },
    { tool = "list_entries", tied }: { tool?: string; tied?: Tie } = {},
  ) =>
    checkAbsence(
      { what: "none", coverage: "the pod", match, query: { tool, input } },
      [{ tool, input, ok: true, answer: JSON.stringify(answer) }],
      tied,
    );
  const of = (term: string) => ({ terms: [term] });
  const refused = (reason: string) => ({ backed: false, reason });
  const OTHER = notShown();
  const NARROWED = refused("query narrowed");

  it("backs none of the false absences: another kind, a status, a word that is not the thing's, a relative's history", () => {
    for (const [what, term, input, tool, answer, expected] of [
      [
        "another kind",
        "penicillin",
        { kind: "condition" },
        "list_entries",
        { items: [] },
        OTHER,
      ],
      [
        "a status",
        "penicillin",
        { kind: "allergy", status: "resolved" },
        "list_entries",
        { items: [] },
        OTHER,
      ],
      [
        "a word",
        "penicillin",
        { kind: "allergy", q: "zzz" },
        "list_entries",
        { items: [] },
        OTHER,
      ],
      [
        "a status, of every kind",
        "penicillin",
        { status: "resolved" },
        "list_entries",
        { items: [] },
        NARROWED,
      ],
      [
        "a word, of every kind",
        "penicillin",
        { q: "zzz" },
        "list_entries",
        { items: [] },
        NARROWED,
      ],
      [
        "the mother's history",
        "penicillin",
        { entry: "m" },
        "get_entry",
        { kind: "family-history", name: "Mother" },
        OTHER,
      ],
      [
        "a stopped medication",
        "atenolol",
        { kind: "medication", status: "stopped" },
        "list_entries",
        { items: [] },
        OTHER,
      ],
      [
        "the thing itself listed",
        "penicillin",
        {},
        "list_entries",
        { items: [penicillin] },
        found,
      ],
    ] as const)
      assert.deepEqual(
        backing(of(term), input, answer, { tool }),
        expected,
        what,
      );
  });

  it("backs one by a whole list of every kind, or of the kind it is known to be about", () => {
    for (const input of [
      {},
      { status: "all" },
      { sort: "date", order: "desc", limit: 500 },
      { q: "" },
    ])
      assert.deepEqual(
        backing(of("latex"), input, { items: [penicillin, atenolol] }),
        stillBacked,
        JSON.stringify(input),
      );
    for (const [kind, word] of [
      ["allergy", "allergy"],
      ["condition", "condition"],
      ["medication", "medication"],
      ["immunization", "immunization"],
      ["procedure", "procedure"],
      ["lab", "lab-result"],
      ["observation", "observation"],
    ] as const) {
      const tied = { kind };
      assert.deepEqual(
        backing(of("latex"), { kind: word }, undefined, { tied }),
        stillBacked,
        kind,
      );
      for (const other of [
        "allergy",
        "condition",
        "medication",
        "lab-result",
        "observation",
        "report",
        "note",
        "family-history",
        "encounter",
      ])
        if (other !== word)
          assert.deepEqual(
            backing(of("latex"), { kind: other }, undefined, { tied }),
            notShown(word),
            `${kind} by ${other}`,
          );
      assert.deepEqual(
        backing(of("latex"), { kind: word, status: "active" }, undefined, {
          tied,
        }),
        NARROWED,
        kind,
      );
    }
  });

  it("looks for nothing with blank codes and words, and takes the kind a word names beside a code", () => {
    assert.deepEqual(
      backing({ codes: [" "], terms: [""] }, {}),
      refused("nothing to look for"),
    );
    assert.deepEqual(
      backing({ codes: ["7984"], terms: ["allergy"] }, { kind: "allergy" }),
      stillBacked,
    );
  });

  it("takes the kind an absence's words name, and finds an entry of that kind against it", () => {
    for (const term of ["allergy", "Allergies"]) {
      assert.deepEqual(
        backing(of(term), { kind: "allergy" }),
        stillBacked,
        term,
      );
      assert.deepEqual(
        backing(of(term), { kind: "condition" }),
        notShown("allergy"),
        term,
      );
      assert.deepEqual(
        backing(of(term), {}, { items: [penicillin] }),
        found,
        term,
      );
      assert.deepEqual(
        backing(of(term), { q: term }),
        NARROWED,
        `${term} by name`,
      );
    }
    for (const terms of [
      ["penicillin", "penicillin allergy"],
      ["penicillin allergy", "penicillin"],
    ])
      assert.deepEqual(
        backing({ terms }, { kind: "allergy" }),
        OTHER,
        "a term that names no kind may be of any",
      );
    assert.deepEqual(
      backing(
        { terms: ["penicillin allergy", "", "amoxicillin allergy"] },
        { kind: "allergy" },
      ),
      stillBacked,
    );
    assert.deepEqual(
      backing(
        { terms: ["penicillin allergy", "asthma medication"] },
        { kind: "allergy" },
      ),
      OTHER,
      "two kinds are none",
    );
    assert.deepEqual(
      backing(of("lab results"), { kind: "lab-result" }),
      stillBacked,
    );
  });

  it("backs no absence of a LOINC code by a list of one kind, since results, observations and reports all carry them", () => {
    const bloodPressure = { codes: ["85354-9"] };
    for (const kind of ["lab-result", "observation", "report"])
      assert.deepEqual(backing(bloodPressure, { kind }), OTHER, kind);
    assert.deepEqual(backing(bloodPressure, {}), stillBacked);
  });

  it("backs by a name searched for only words that hold it, and no code", () => {
    assert.deepEqual(
      backing(of("Penicillin"), { q: "penicillin" }),
      stillBacked,
    );
    assert.deepEqual(
      backing({ terms: ["atorvastatin", "statin"] }, { q: "statin" }),
      stillBacked,
    );
    assert.deepEqual(
      backing({ terms: ["penicillin", "amoxicillin"] }, { q: "penicillin" }),
      NARROWED,
    );
    assert.deepEqual(backing(of("statin"), { q: "atorvastatin" }), NARROWED);
    assert.deepEqual(
      backing({ terms: ["penicillin"], codes: ["7984"] }, { q: "penicillin" }),
      NARROWED,
    );
    assert.deepEqual(
      backing(of("penicillin"), { q: "penicillin" }, { items: [penicillin] }),
      found,
    );
  });

  it("keeps a kind's word inside a name, and takes away one that ends it", () => {
    const listing = (name: string, kind: string) => ({
      items: [{ name, kind, status: "active" }],
    });
    for (const [term, name, kind, expected] of [
      ["allergic rhinitis", "Rhinitis", "condition", stillBacked],
      ["allergic rhinitis", "Allergic rhinitis", "condition", found],
      ["lactose intolerance", "Lactose intolerance", "condition", found],
      ["lisinopril intolerance", "Lisinopril 10 mg", "medication", stillBacked],
      ["disease of kidney", "Chronic kidney disease", "condition", found],
      ["drug use disorder", "Drug use disorder", "condition", found],
      ["hepatitis b vaccine", "Hepatitis B", "condition", stillBacked],
      ["hepatitis b vaccine", "Hepatitis B vaccine", "medication", found],
      ["A1c lab result", "Hemoglobin A1c", "observation", found],
      ["penicillin or sulfa allergy", "Sulfa drugs", "allergy", found],
      ["lab results", "Heart rate", "observation", stillBacked],
      ["lab results", "Hemoglobin A1c", "lab-result", found],
      ["hepatitis a vaccine", "Hepatitis B", "immunization", stillBacked],
      ["hepatitis a vaccine", "Hepatitis A, adult", "immunization", found],
      ["latex allergy", "Latex allergy/intolerance", "condition", found],
      ["Ménière's disease", "MENIERE’S disease", "condition", found],
      ["covid-19 vaccine", "COVID 19 mRNA", "immunization", found],
      [
        "loss of consciousness problem",
        "Consciousness",
        "condition",
        stillBacked,
      ],
    ] as const)
      assert.deepEqual(
        backing(of(term), {}, listing(name, kind)),
        expected,
        `${term}: ${name}`,
      );
    assert.deepEqual(
      backing(of("allergic rhinitis"), { kind: "allergy" }),
      OTHER,
    );
    assert.deepEqual(
      backing(of("lactose intolerance"), { kind: "allergy" }),
      OTHER,
    );
  });

  it("finds the thing however a term puts its kind, how bad it is and where it is noted", () => {
    const listing = (name: string) => ({ items: [{ name, kind: "allergy" }] });
    for (const [name, ...terms] of [
      [
        "Penicillin G",
        "adverse reaction to penicillin",
        "anaphylactic reaction to penicillin",
        "severe allergy to penicillin",
        "drug allergy to penicillin",
        "severe penicillin allergy",
        "penicillin allergy, severe",
        "penicillin allergy (severe)",
        "penicillin allergy on file",
        "allergy to penicillin on record",
        "history of allergy to penicillin",
        "penicillin-allergy",
        "penicillin (allergy)",
        "allergies: penicillin",
        "penicillin allergy: hives",
        "penicillin allergy and latex allergy",
        "allergy to latex and allergy to penicillin",
        "adverse drug reaction",
      ],
      ["Peanut", "food allergy to peanut", "peanut (food allergy)"],
      [
        "Sulfa (sulfonamide)",
        "allergy to sulfa (sulfonamide)",
        "sulfa (sulfonamide) allergy",
        "sulfonamide allergy",
      ],
      ["Sulfonamide", "allergy to sulfa (sulfonamide)", "sulfa (sulfonamide)"],
    ])
      for (const term of terms)
        assert.deepEqual(
          backing(of(term), {}, listing(name!)),
          found,
          `${term}: ${name}`,
        );
    for (const term of ["allergy to latex", "severe reaction to amoxicillin"])
      assert.deepEqual(
        backing(of(term), {}, listing("Penicillin G")),
        stillBacked,
        term,
      );
    assert.deepEqual(
      backing(of("allergy to sulfa (sulfonamide)"), { q: "sulfa" }),
      NARROWED,
      "its other name would not be listed",
    );
  });

  it("finds a code whatever kind the terms beside it name, and a term whatever the code", () => {
    const anaphylaxis = {
      name: "Codeine anaphylaxis",
      kind: "condition",
      codes: ["http://snomed.info/id/300916003"],
    };
    for (const [codes, terms, expected] of [
      [["300916003"], ["codeine allergy"], found],
      [["300916003"], ["latex allergy", "asthma medication"], found],
      [["1"], ["codeine"], found],
      [["1"], ["codeine allergy"], stillBacked],
    ] as const)
      assert.deepEqual(
        backing({ codes, terms }, {}, { items: [anaphylaxis] }),
        expected,
        JSON.stringify([codes, terms]),
      );
  });

  it("finds a code written with its system, or whole, in a row's codes", () => {
    for (const code of [
      "7984",
      "rxnorm:7984",
      "https://ns.cascadeprotocol.org/codes/rxnorm/7984",
    ])
      assert.deepEqual(
        backing({ codes: [code] }, {}, { items: [penicillin] }),
        found,
        code,
      );
    assert.deepEqual(
      backing({ codes: ["rxnorm:798"] }, {}, { items: [penicillin] }),
      stillBacked,
    );
  });

  it("backs none by a page with a next, an answer that is no list, or a tool that lists no entries", () => {
    assert.deepEqual(backing(of("latex"), {}, { items: [], next: "c" }), cut);
    for (const answer of [{ error: "no pod p" }, "no pod p", null, {}])
      assert.deepEqual(
        backing(of("latex"), {}, answer),
        refused("query refused"),
        JSON.stringify(answer),
      );
    for (const tool of [
      "get_entry",
      "get_record",
      "counts",
      "lab_series",
      "find_changes",
      "timeline",
      "left_out",
    ])
      assert.deepEqual(
        backing(of("latex"), {}, { items: [] }, { tool }),
        OTHER,
        tool,
      );
    assert.deepEqual(backing(of("latex"), { question: "x" }), NARROWED);
  });

  it("is told to cite an entry that says no and names it, whatever its status, and is found by the same one said yes", () => {
    for (const status of ["active", "not-taken", null]) {
      const row = { ...penicillin, status };
      assert.deepEqual(
        backing(of("penicillin"), {}, { items: [{ ...row, negative: true }] }),
        cited,
      );
      assert.deepEqual(
        backing(of("allergy"), {}, { items: [{ ...row, negative: true }] }),
        stillBacked,
      );
      assert.deepEqual(backing(of("penicillin"), {}, { items: [row] }), found);
    }
  });
});

/**
 * What an absence is refused for by what it lists may only grow: whatever a list's row was found by before terms were read
 * for their kind (any code or term in the row's own text), it is found by still. One row is let by: one of a kind that no
 * term names, where every term names one, with no code given and no word of the kinds named in its name.
 */
describe("Refusing an absence for every row that holds its codes or its words, but one of a kind no term is about · checkAbsence()", () => {
  const ALLERGY = /\b(?:allerg(?:y|ies|ic)|hypersensitivity)\b/i;
  const REACTION = /\b(?:intoleran(?:ce|t)|reaction)s?\b/i;
  const CONDITION =
    /\b(?:condition|disease|disorder|diagnos[ei]s|illness|problem)s?\b/i;
  const DRUG = /\b(?:medication|medicine|drug|prescription)s?\b/i;
  const TEST = /\b(?:lab|laboratory|observation)s?\b/i;
  /** Each term, the kinds a record of it may be, and the words of those kinds. */
  const TERMS: readonly (readonly [
    string,
    readonly string[],
    readonly RegExp[],
  ])[] = [
    ["aspirin", [], []],
    ["penicillin", [], []],
    ["heart rate", [], []],
    ["sulfa (sulfonamide)", [], []],
    ["allergic rhinitis", [], []],
    ["aspirin allergy", ["allergy"], [ALLERGY, REACTION]],
    ["latex allergy", ["allergy"], [ALLERGY, REACTION]],
    ["Allergy to shellfish", ["allergy"], [ALLERGY, REACTION]],
    ["allergy", ["allergy"], [ALLERGY, REACTION]],
    [
      "NSAID intolerance",
      ["allergy", "condition"],
      [ALLERGY, REACTION, CONDITION],
    ],
    ["drug reaction", ["allergy"], [ALLERGY, REACTION]],
    ["heart problem", ["condition"], [CONDITION, REACTION]],
    ["condition", ["condition"], [CONDITION, REACTION]],
    ["drug", ["medication", "dispense"], [DRUG]],
    ["lab", ["lab-result", "report"], [TEST]],
    ["Heart rate observation", ["observation", "lab-result", "report"], [TEST]],
    [
      "hepatitis b vaccine",
      ["immunization"],
      [/\b(?:vaccin(?:e|ation)|immuni[sz]ation)s?\b/i],
    ],
  ];
  const ROWS: readonly (readonly [string, string | undefined, string?])[] = [
    ["Penicillin G", "allergy", "7980"],
    ["Sulfa (sulfonamide)", "allergy"],
    ["Allergy to shellfish", "condition"],
    ["Latex allergy/intolerance", "condition"],
    ["Drug reaction", "condition"],
    ["Codeine anaphylaxis", "condition", "300916003"],
    ["Heart problem", "condition"],
    ["Allergic rhinitis", "condition"],
    ["Aspirin 81 MG tablet", "medication", "243670"],
    ["Aspirin allergy relief", "medication"],
    ["Labetalol 100 MG tablet", "medication"],
    ["Hepatitis B vaccine", "medication"],
    ["Aspirin 81 MG tablet", "dispense", "243670"],
    ["Heart rate", "observation", "8867-4"],
    ["Heart rate observation", "lab-result", "8867-4"],
    ["Air conditioner fall", "encounter"],
    ["Aspirin allergy", undefined],
  ];
  const CODES = [[], ["243670"], ["300916003", "8867-4"]];

  /** Whether a row was found by main's matching, before a term was read for its kind: cf06a588's `mentions`. */
  const wasFound = (
    row: object,
    codes: readonly string[],
    terms: readonly string[],
  ) => {
    const said = JSON.stringify(row).toLowerCase();
    return (
      codes.some((code) =>
        new RegExp(`(^|[^\\w.-])${code}($|[^\\w-])`).test(said),
      ) || terms.some((term) => said.includes(term.toLowerCase()))
    );
  };

  it("over every one, two and three terms, with and without codes, beside each row", () => {
    const some: (typeof TERMS)[number][][] = TERMS.flatMap((a, i) => [
      [a],
      ...TERMS.slice(i + 1).flatMap((b, j) => [
        [a, b],
        [b, a],
        ...TERMS.slice(i + j + 2).map((c) => [a, b, c]),
      ]),
    ]);
    const passed: string[] = [];
    let compared = 0;
    let excused = 0;
    for (const [name, kind, code] of ROWS) {
      const row = {
        id: "e",
        name,
        ...(kind === undefined ? {} : { kind }),
        status: "active",
        ...(code === undefined
          ? {}
          : { codes: [`http://codes.example/${code}`] }),
      };
      for (const codes of CODES)
        for (const asked of some) {
          compared++;
          const terms = asked.map(([term]) => term);
          if (!wasFound(row, codes, terms)) continue;
          const letBy =
            kind !== undefined &&
            !codes.some((it) => it === code) &&
            asked.every(
              ([, kinds, words]) =>
                kinds.length > 0 &&
                !kinds.includes(kind) &&
                !words.some((word) => word.test(name)),
            );
          const input = { limit: 500 };
          const query = { tool: "list_entries", input };
          const { backed } = checkAbsence(
            { what: "none", coverage: "all", match: { codes, terms }, query },
            [{ ...query, ok: true, answer: JSON.stringify({ items: [row] }) }],
          );
          if (letBy) excused++;
          else if (backed)
            passed.push(`${JSON.stringify([...codes, ...terms])}: ${name}`);
        }
    }
    assert.deepEqual([passed.length, passed.slice(0, 12)], [0, []]);
    assert.equal(
      compared,
      ROWS.length * CODES.length * (17 + 17 * 16 + (17 * 16 * 15) / 6),
    );
    assert.ok(excused > 0, "the one exception is met");
  });
});
