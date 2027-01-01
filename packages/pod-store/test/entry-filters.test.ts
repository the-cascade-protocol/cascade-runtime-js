import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import {
  CurrentRevisions,
  type EntrySummary,
  type PodStore,
} from "../src/index.js";
import { Entries, EntryCalls, EntryRows, newPodStore } from "../src/node.js";
import { keepNegatives } from "../src/negatives.js";
import { loadTurtle, workOutAll } from "./derived.js";
import { meanings } from "./meanings.js";

const LINK = "<http://purl.obolibrary.org/obo/RO_0002351>";
/** A revision written by the session named, or read from a document when none is. */
const REVISION = (name: string, session: string | false) =>
  `:${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
     ${session === false ? "prov:wasDerivedFrom :summary ; " : `prov:wasGeneratedBy :${session} ; `}cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`;

const record = (
  name: string,
  cls: string,
  said: string,
  { session = false }: { session?: boolean | "modelSession" } = {},
) =>
  `:${name} a cascade:${cls} .
   :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; ${said} .
   ${REVISION(name, session === true ? "session" : session)}`;

const allergy = (name: string, status?: string, more = "") =>
  record(
    `a${name.length}${name.replace(/\W/g, "")}`,
    "AllergyOrIntolerance",
    `cascade:allergenName "${name}"${status === undefined ? "" : ` ; cascade:clinicalStatus "${status}"`}${more}`,
  );
const NONE = " ; cascade:noneKnownCode <http://snomed.info/id/716186003>";

const condition = (
  name: string,
  said: string,
  options: { session?: boolean | "modelSession" } = {},
) =>
  record(
    `c${name}`,
    "ProblemOrDiagnosis",
    `cascade:conditionName "${name}" ; ${said}`,
    options,
  );

/** The statement of each LOINC code of `codes` by `property`, or none. */
const loinc = (property: string, codes?: string | readonly string[]) =>
  codes === undefined
    ? ""
    : ` ; cascade:${property} ${[codes]
        .flat()
        .map((code) => `<http://loinc.org/rdf#${code}>`)
        .join(" , ")}`;

const report = (
  name: string,
  code?: string | readonly string[],
  text?: string,
  links = "",
) =>
  record(
    `p${name.replace(/\W/g, "")}`,
    "DiagnosticReport",
    `cascade:reportName "${name}"${loinc("reportCode", code)}${text === undefined ? "" : ` ; cascade:narrativeText "${text}"`}${links}`,
  );

const lab = (
  name: string,
  code: string | undefined,
  value: string,
  id = name.replace(/\W/g, ""),
) =>
  `:l${id} a cascade:LaboratoryTestResult .
   :l${id}V prov:specializationOf :l${id} ; cascade:patient :subject ; cascade:testName "${name}" ;
     ${code === undefined ? "" : `cascade:testCode <http://loinc.org/rdf#${code}> ;`}
     ${/^\d+$/.test(value) ? `cascade:resultQuantity :l${id}Q` : `cascade:resultValueText "${value}"`} .
   :l${id}Q cascade:writtenValue "${value}" .
   ${REVISION(`l${id}`, false)}`;

/** A result that states each of `codes`, IRIs, as its test's code. */
const labCoded = (
  name: string,
  codes: readonly string[],
  value: string,
  id = name.replace(/\W/g, ""),
) =>
  `:l${id} a cascade:LaboratoryTestResult .
   :l${id}V prov:specializationOf :l${id} ; cascade:patient :subject ; cascade:testName "${name}" ;
     cascade:testCode ${codes.map((code) => `<${code}>`).join(" , ")} ; cascade:resultQuantity :l${id}Q .
   :l${id}Q cascade:writtenValue "${value}" .
   ${REVISION(`l${id}`, false)}`;

const medication = (name: string, said = "") =>
  record(
    `m${name.replace(/\W/g, "")}`,
    "PrescribedOrReportedMedication",
    `cascade:drugName "${name}" ; cascade:prescribedOrReported "reportedUse"${said === "" ? "" : ` ; ${said}`}`,
  );

const note = (name: string, text?: string, code?: string) =>
  record(
    `n${name.replace(/\W/g, "")}`,
    "ClinicalNoteOrDocument",
    `cascade:noteOrDocumentTypeName "${name}"${text === undefined ? "" : ` ; cascade:narrativeText "${text}"`}${loinc("noteOrDocumentTypeCode", code)}`,
  );

let store: PodStore;
let calls: EntryCalls;

before(async () => {
  store = newPodStore();
  // Of what says no, only that none are known: these filters read what a row says, negative or not (negatives.test.ts has the rest).
  keepNegatives(
    store.db,
    meanings.negatives.filter(({ property }) =>
      property.endsWith("noneKnownCode"),
    ),
  );
  await loadTurtle(
    store,
    "filters.ttl",
    `:subject a cascade:Subject .
     :person a prov:Person .
     :bot a prov:SoftwareAgent .
     :session a prov:Activity , cascade:HandEntrySession ;
       prov:qualifiedAssociation [ prov:agent :person ; prov:hadRole cascade:AuthorRole ] ,
         [ prov:agent :person ; prov:hadRole cascade:EntererRole ] .
     :modelSession a prov:Activity , cascade:HandEntrySession ;
       prov:qualifiedAssociation [ prov:agent :bot ; prov:hadRole cascade:AuthorRole ] ,
         [ prov:agent :bot ; prov:hadRole cascade:EntererRole ] .
     :summary a prov:Entity .
     ${allergy("Peanut", "active")} ${allergy("Latex", "inactive")} ${allergy("Cat dander")}
     ${allergy("No known allergies", "active", NONE)} ${allergy("NKDA", undefined, NONE)} ${allergy("Shellfish", "resolved")}
     ${allergy("No known drug allergies (situation)", undefined, NONE)}
     ${condition("Asthma", 'cascade:clinicalStatus "active"')}
     ${condition("Pox", 'cascade:clinicalStatus "resolved"')}
     ${condition("Measles", 'cascade:verificationStatus "refuted"')}
     ${condition("Mono", 'cascade:clinicalStatus "ruled out"')}
     ${condition("Gout", 'cascade:clinicalStatus "unknown"')}
     ${condition("Sprain", 'cascade:clinicalStatus "active"', { session: true })}
     ${condition("Fever", 'cascade:clinicalStatus "entered-in-error"', { session: true })}
     ${condition("Rash", 'cascade:clinicalStatus "active"', { session: "modelSession" })}
     ${record("coughByHand", "ProblemOrDiagnosis", 'cascade:conditionName "Cough"', { session: true })}
     ${record("coughImported", "ProblemOrDiagnosis", 'cascade:conditionName "Cough"')}
     :same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :coughByHand , :coughImported ;
       prov:wasAttributedTo :person ; prov:generatedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime .
     ${lab("Glucose", "2345-7", "5")}
     ${lab("PHQ-9 total score", "44261-6", "7")}
     ${lab("Teen PHQ-A total", undefined, "3")}
     ${lab("PHQ-9 total score", undefined, "mild", "Mild")}
     ${lab("PHQ-9 total score", "99999-9", "4", "Other")}
     ${lab("QT interval", "8625-6", "400")}
     ${lab("Axis", undefined, "60")}
     ${lab("QRS duration", "8633-0", "90")}
     ${lab("Patient fasting?", "49541-6", "No")}
     ${lab("Fasting?", undefined, "Yes")}
     ${lab("Impression", undefined, "Mild degenerative change, no fracture or dislocation.")}
     ${lab("Narrative", undefined, "Line one\\nLine two")}
     ${lab("Comment", undefined, "Negative")}
     ${lab("Glucose note", undefined, "120 mg/dL, drawn after a fast of twelve hours overnight")}
     ${lab("Interpretation", "19765-7", "NILM")}
     ${lab("Comment", "22638-1", "See note", "PathComment")}
     ${lab("Final diagnosis", "22637-3", "Benign breast tissue with fibrocystic change, no atypia.")}
     ${labCoded("Weekly total", ["http://a.example/code", "http://loinc.org/rdf#44261-6"], "9")}
     ${labCoded("Weekly glucose", ["http://a.example/code", "http://loinc.org/rdf#2345-7"], "5")}
     ${report("12 lead ECG", "11524-6", "Sinus rhythm.", `; ${LINK} :lQTinterval , :lAxis`)}
     ${report("Electrocardiogram", undefined, "Normal.")}
     ${report("Chest X-ray", undefined, "Clear.")}
     ${report("Spine film", "18748-4", undefined, `; ${LINK} :lPathComment`)}
     ${report("Pap test", undefined, undefined, `; ${LINK} :lInterpretation , :lGlucose`)}
     ${report("Basic panel", undefined, undefined, `; ${LINK} :lGlucose`)}
     ${report("CT chest", "24627-2")}
     ${report("Surgical pathology", "11529-5")}
     ${report("Bone film with biopsy", ["18748-4", "11526-1"])}
     ${report("Discharge summary", undefined, "Went home.")}
     ${report("Empty summary")}
     ${report("Blank summary", undefined, "   ")}
     ${note("Visit note", "Seen today.")}
     ${note("Scanned form")}
     ${note("PHQ-9 form", undefined, "44249-1")}
     ${note("Diagnostic imaging", "Chest film: clear.", "18726-0")}
     ${note("ECG tracing", undefined, "11524-6")}
     ${medication("Melatonin", "cascade:supplement true")}
     ${medication("Zinc", "cascade:supplement true")}
     ${medication("Vitamin C", "cascade:supplement false")}
     ${medication("Lisinopril")}`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  calls = new EntryCalls(store.db, meanings);
});

type Asked = Parameters<EntryCalls["entries"]>[0];
/** An ask of one kind, as `counts` takes it. */
type Counted = Parameters<EntryCalls["counts"]>[0];

/** The names of the entries `asked` lists, in order, and whether `counts` counts as many. */
const names = (asked: Asked): string[] => {
  const listed = (
    calls.entries({ sort: "name", limit: 500, ...asked }).items as unknown as {
      name: string;
    }[]
  ).map(({ name }) => name);
  const counted = calls
    .counts(asked as Counted)
    .reduce((all, one) => all + one.entries, 0);
  assert.equal(
    counted,
    listed.length,
    `counts counts what entries lists: ${JSON.stringify(asked)}`,
  );
  return listed;
};

describe("entries and counts filter by what the entry's rows say, from columns of the entry", () => {
  it("status takes a word or a list, with null for none stated, and notStatus takes the same away, null-safely, in any case", () => {
    // The allergies that say none were known are negative: a status filter lists none, since none is a status one names.
    assert.deepEqual(names({ kind: "allergy", status: ["active", null] }), [
      "Cat dander",
      "Peanut",
    ]);
    assert.deepEqual(names({ kind: "allergy", status: "ACTIVE" }), ["Peanut"]);
    assert.deepEqual(names({ kind: "allergy", status: [null] }), [
      "Cat dander",
    ]);
    assert.deepEqual(
      names({ kind: "allergy", notStatus: ["inactive", "Resolved"] }),
      names({ kind: "allergy", status: ["active", null] }),
      "a status none states is not one of those left out",
    );
    assert.deepEqual(names({ kind: "allergy", notStatus: [null] }), [
      "Latex",
      "Peanut",
      "Shellfish",
    ]);
    assert.deepEqual(
      names({
        kind: "allergy",
        status: ["active", "inactive"],
        notStatus: "inactive",
      }),
      ["Peanut"],
    );
  });

  it("noneKnown keeps the entries that state none were known, and the rest of the allergies are the others", () => {
    const statements = [
      "NKDA",
      "No known allergies",
      "No known drug allergies (situation)",
    ];
    assert.deepEqual(names({ kind: "allergy", noneKnown: true }), statements);
    assert.deepEqual(names({ kind: "allergy", noneKnown: false }), [
      "Cat dander",
      "Latex",
      "Peanut",
      "Shellfish",
    ]);
    assert.deepEqual(
      names({ kind: "allergy", status: ["active", null], noneKnown: false }),
      ["Cat dander", "Peanut"],
    );
  });

  it("notSupplement keeps the medications no version says is a supplement, and false keeps the ones that say so; a row says supplement: true only then", () => {
    assert.deepEqual(names({ kind: "medication", notSupplement: true }), [
      "Lisinopril",
      "Vitamin C",
    ]);
    assert.deepEqual(names({ kind: "medication", notSupplement: false }), [
      "Melatonin",
      "Zinc",
    ]);
    const rows = calls.entries({ kind: "medication", sort: "name" })
      .items as unknown as {
      name: string;
      supplement?: true;
    }[];
    assert.deepEqual(
      rows.map(({ name, supplement }) => [name, supplement]),
      [
        ["Lisinopril", undefined],
        ["Melatonin", true],
        ["Vitamin C", undefined],
        ["Zinc", true],
      ],
    );
  });

  it("entered keeps the entries every record of which a person's entry session wrote: one that holds a record from elsewhere is not, and neither is one a model entered in its own name", () => {
    assert.deepEqual(names({ kind: "condition", entered: true }), [
      "Fever",
      "Sprain",
    ]);
    assert.deepEqual(names({ kind: "condition", entered: false }), [
      "Asthma",
      "Cough",
      "Gout",
      "Measles",
      "Mono",
      "Pox",
      "Rash",
    ]);
    assert.deepEqual(
      names({
        kind: "condition",
        entered: false,
        notStatus: ["ruled out", "refuted", "entered-in-error"],
      }),
      ["Asthma", "Cough", "Gout", "Pox", "Rash"],
      "refuted is the status a refuted verification gives",
    );
  });

  it("class tells a lab result a questionnaire's total by any LOINC code it states, whichever of its codes sorts first", () => {
    assert.deepEqual(
      names({ kind: "lab-result", class: "questionnaire" }).filter((name) =>
        name.startsWith("Weekly"),
      ),
      ["Weekly total"],
      "a local code beside the screen's LOINC code does not hide it",
    );
    assert.deepEqual(
      names({ kind: "lab-result", class: "other" }).filter((name) =>
        name.startsWith("Weekly"),
      ),
      ["Weekly glucose"],
    );
  });

  it("hasText keeps the reports and notes whose lead states some text, and a text of spaces alone is none", () => {
    assert.deepEqual(names({ kind: "report", hasText: true }), [
      "12 lead ECG",
      "Chest X-ray",
      "Discharge summary",
      "Electrocardiogram",
    ]);
    assert.deepEqual(names({ kind: "report", hasText: false }), [
      "Basic panel",
      "Blank summary",
      "Bone film with biopsy",
      "CT chest",
      "Empty summary",
      "Pap test",
      "Spine film",
      "Surgical pathology",
    ]);
    assert.deepEqual(names({ kind: "note", hasText: true }), [
      "Diagnostic imaging",
      "Visit note",
    ]);
    assert.deepEqual(names({ kind: "note", hasText: false }), [
      "ECG tracing",
      "PHQ-9 form",
      "Scanned form",
    ]);
  });

  it("class tells a report, a note and a result what it is by its codes and a result's value, never by a name", () => {
    assert.deepEqual(names({ kind: "report", class: "ecg" }), ["12 lead ECG"]);
    assert.deepEqual(
      names({ kind: "report", class: "imaging" }),
      ["Bone film with biopsy", "CT chest", "Spine film"],
      "an imaging code is before a pathology code",
    );
    assert.deepEqual(
      names({ kind: "report", class: "pathology" }),
      ["Pap test", "Surgical pathology"],
      "a pathology code, or a result it names that is a pathology report's section, after an ECG's or imaging code",
    );
    assert.deepEqual(
      names({ kind: "report", class: "other" }),
      [
        "Basic panel",
        "Blank summary",
        "Chest X-ray",
        "Discharge summary",
        "Electrocardiogram",
        "Empty summary",
      ],
      "a name that says ECG or X-ray, with no code, says nothing, nor a result named that is no section",
    );
    assert.deepEqual(
      names({ kind: "report", class: ["ecg", "imaging"], hasText: true }),
      ["12 lead ECG"],
    );
    assert.deepEqual(names({ kind: "note", class: "questionnaire" }), [
      "PHQ-9 form",
    ]);
    assert.deepEqual(
      names({ kind: "note", class: "imaging" }),
      ["Diagnostic imaging"],
      "a C-CDA imaging section, landed as a note",
    );
    assert.deepEqual(names({ kind: "note", class: "ecg" }), ["ECG tracing"]);
    assert.deepEqual(names({ kind: "note", class: "other" }), [
      "Scanned form",
      "Visit note",
    ]);
    assert.deepEqual(
      names({ kind: "lab-result", class: "ecg" }),
      ["Axis", "QRS duration", "QT interval"],
      "an ECG measurement's own code, or the ECG report that names it",
    );
    assert.deepEqual(names({ kind: "lab-result", class: "questionnaire" }), [
      "PHQ-9 total score",
      "Weekly total",
    ]);
    assert.deepEqual(
      names({ kind: "lab-result", class: "pathology-section" }),
      ["Comment", "Final diagnosis", "Interpretation"],
      "a pathology report's section by its own code, whatever its value and whichever report names it",
    );
    assert.deepEqual(names({ kind: "lab-result", class: "question" }), [
      "Patient fasting?",
    ]);
    assert.deepEqual(
      names({ kind: "lab-result", class: "text" }),
      ["Impression", "Narrative"],
      "a value that is no number and runs over a line or 40 characters",
    );
    assert.deepEqual(
      names({ kind: "lab-result", class: "other" }),
      [
        "Comment",
        "Fasting?",
        "Glucose",
        "Glucose note",
        "PHQ-9 total score",
        "PHQ-9 total score",
        "Teen PHQ-A total",
        "Weekly glucose",
      ],
      "a section's name, a question mark or a screen's name with no code says nothing",
    );
  });

  it("gives each row its class when fields asks for it, the word the class filter keeps it by, and none to a kind that has no class", () => {
    const classes: Record<string, readonly string[]> = {
      report: ["ecg", "imaging", "pathology", "other"],
      note: ["ecg", "imaging", "questionnaire", "other"],
      "lab-result": [
        "ecg",
        "pathology-section",
        "questionnaire",
        "question",
        "text",
        "other",
      ],
    };
    for (const [kind, words] of Object.entries(classes)) {
      const rows = calls.entries({ kind, fields: ["class"], limit: 500 })
        .items as unknown as { name: string; class?: string }[];
      for (const word of words)
        assert.deepEqual(
          rows
            .filter((row) => row.class === word)
            .map(({ name }) => name)
            .sort(),
          names({ kind, class: word }).sort(),
          `${kind} ${word}`,
        );
      assert.ok(
        rows.every((row) => row.class !== undefined),
        kind,
      );
    }
    assert.ok(
      calls
        .entries({ kind: "allergy", fields: ["class"] })
        .items.every((row) => !("class" in row)),
    );
  });

  it("lists entries of a list of kinds as one list, in one order, with one cursor", () => {
    const asked = {
      kind: ["report", "note"],
      fields: ["class"],
      sort: "name",
    } as const;
    const whole = calls.entries({ ...asked, limit: 500 }).items;
    assert.equal(whole.length, 17);
    assert.deepEqual(
      whole.map(({ name }) => name),
      whole.map(({ name }) => name).sort(),
    );
    const seen: unknown[] = [];
    let page = calls.entries({ ...asked, limit: 4 });
    for (;;) {
      seen.push(...page.items);
      if (page.next === undefined) break;
      page = calls.entries({ ...asked, limit: 4, cursor: page.next });
    }
    assert.deepEqual(seen, whole);
    assert.deepEqual(
      calls.entries({ kind: ["note"], fields: ["class"] }),
      calls.entries({ kind: "note", fields: ["class"] }),
      "a list of one kind is that kind, its cursor too",
    );
  });

  it("pages through a filtered list as the whole list, and the counts of every kind keep the filters", () => {
    const seen: (string | null)[] = [];
    for (
      let page = calls.entries({
        kind: "report",
        hasText: true,
        class: "other",
        sort: "name",
        limit: 1,
      });
      ;
      page = calls.entries({
        kind: "report",
        hasText: true,
        class: "other",
        sort: "name",
        limit: 1,
        cursor: page.next!,
      })
    ) {
      seen.push(...page.items.map(({ name }) => name));
      if (page.next === undefined) break;
    }
    assert.deepEqual(seen, [
      "Chest X-ray",
      "Discharge summary",
      "Electrocardiogram",
    ]);
    const kinds = calls
      .counts({ entered: true })
      .filter(({ entries }) => entries > 0);
    assert.deepEqual(
      kinds.map(({ kind, entries }) => `${kind} ${entries}`),
      ["condition 2"],
    );
  });

  it("counts by class, condition group and flags gives each split row what the filter of its value counts, in one query", () => {
    const filterOf = (row: Record<string, unknown>) => ({
      kind: row["kind"] as string,
      ...Object.fromEntries(
        ["entered", "noneKnown"].flatMap((word) =>
          row[word] === undefined ? [] : [[word, row[word]]],
        ),
      ),
      ...(row["class"] === undefined ? {} : { class: row["class"] }),
      ...(row["conditionStatus"] === undefined
        ? {}
        : { conditionStatus: row["conditionStatus"] }),
    });
    const count = (asked: Counted): number =>
      calls.counts(asked).reduce((all, row) => all + row.entries, 0);
    const asks: Counted[] = [
      { by: ["class"] },
      { by: ["class", "entered", "noneKnown", "conditionStatus"] },
      { kind: "allergy", status: ["active", null], by: ["noneKnown"] },
      { kind: "condition", entered: false, by: ["conditionStatus"] },
      { kind: "report", by: ["class"] },
    ] as Counted[];
    for (const asked of asks) {
      const split = calls.counts(asked);
      const filters = { ...asked, by: undefined } as Counted & {
        status?: unknown;
      };
      // Of every kind, the split rows add up to the kind's count with the same filters, and none splits a kind it is not of.
      const whole = calls.counts({
        ...filters,
        status: filters.status ?? "all",
      } as Counted);
      // A split keeps a negative entry in the bucket whose own value names it, and the whole count leaves every negative one
      // out: the allergies that say none were known, the only negative entries this store holds (it keeps no scheme).
      const kept = (kind: string): number =>
        kind === "allergy" && asked?.by?.includes("noneKnown")
          ? count({ ...filters, kind, noneKnown: true })
          : 0;
      for (const { kind, entries } of whole)
        assert.equal(
          split
            .filter((row) => row.kind === kind)
            .reduce((all, row) => all + row.entries, 0),
          entries + kept(kind),
          `${JSON.stringify(asked)} ${kind}`,
        );
      for (const row of split.filter(({ entries }) => entries > 0)) {
        const [alone] = calls.counts({
          ...filters,
          ...filterOf(row as unknown as Record<string, unknown>),
        } as Counted);
        assert.deepEqual(
          [row.records, row.current, row.entries],
          [alone?.records, alone?.current, alone?.entries],
          `${JSON.stringify(asked)} ${JSON.stringify(row)}`,
        );
      }
    }
    const every = calls.counts({
      by: ["class", "entered", "noneKnown", "conditionStatus"],
    } as Counted);
    const of = (kind: string) =>
      every
        .filter((row) => row.kind === kind)
        .map((row) =>
          Object.keys(row)
            .filter(
              (key) => !["kind", "records", "current", "entries"].includes(key),
            )
            .sort()
            .join(" "),
        );
    assert.deepEqual(new Set(of("medication")), new Set(["entered"]));
    assert.deepEqual(new Set(of("report")), new Set(["class entered"]));
    assert.deepEqual(new Set(of("allergy")), new Set(["entered noneKnown"]));
    assert.deepEqual(
      new Set(of("condition")),
      new Set(["conditionStatus entered"]),
    );
    assert.deepEqual(
      calls
        .counts({ kind: "condition", by: ["conditionStatus"] } as Counted)
        .map(({ conditionStatus, entries }) => `${conditionStatus} ${entries}`),
      ["current 3", "past 1", "says-no 2", "unstated 3"],
    );
    assert.deepEqual(
      calls
        .counts({ kind: "report", by: ["class"] } as Counted)
        .map((row) => `${row.class} ${row.entries}`),
      ["ecg 1", "imaging 3", "other 6", "pathology 2"],
    );
  });

  it("refuses a filter asked of a kind that does not carry it, and a word it does not take, saying what it takes", () => {
    const refusal = (run: () => unknown): string => {
      try {
        run();
      } catch (error) {
        return (error as Error).message;
      }
      return "";
    };
    const table: [Asked, RegExp][] = [
      [
        { kind: "allergy", class: "ecg" },
        /class is for one kind that has one: lab-result, note, report/,
      ],
      [
        { class: "ecg" },
        /class is for one kind that has one: lab-result, note, report/,
      ],
      [
        { kind: "report", class: "bogus" },
        /class of a report is one of ecg, imaging, pathology, other/,
      ],
      [
        { kind: "report", class: "questionnaire" },
        /class of a report is one of ecg, imaging, pathology, other/,
      ],
      [
        { kind: "note", class: "pathology" },
        /class of a note is one of ecg, imaging, questionnaire, other/,
      ],
      [
        { kind: "lab-result", class: "imaging" },
        /class of a lab-result is one of ecg, pathology-section, questionnaire, question, text, other/,
      ],
      [{ kind: "report", class: [] }, /class is a word or a list of them/],
      [
        { kind: "condition", noneKnown: true },
        /noneKnown is for the kinds that state none were known: allergy/,
      ],
      [
        { kind: "allergy", hasText: true },
        /hasText is for the kinds that carry text: note, report/,
      ],
      [
        { kind: "allergy", entered: "yes" as never },
        /entered is true or false/,
      ],
      [
        { kind: "allergy", noneKnown: 1 as never },
        /noneKnown is true or false/,
      ],
      [
        { kind: "allergy", notSupplement: true },
        /notSupplement is for the kinds that can be supplements: medication/,
      ],
      [
        { kind: "medication", notSupplement: "no" as never },
        /notSupplement is true or false/,
      ],
      [{ kind: "report", hasText: null as never }, /hasText is true or false/],
      [
        { kind: "allergy", status: [1] as never },
        /status is a word, null for none stated, or a list of them/,
      ],
      [
        { kind: "allergy", status: ["all"] },
        /status "all" is no status in a list/,
      ],
      [{ kind: "allergy", notStatus: "all" }, /notStatus is no "all"/],
      [
        { kind: "allergy", notStatus: {} as never },
        /notStatus is a word, null for none stated, or a list of them/,
      ],
    ];
    for (const [asked, expected] of table) {
      assert.match(
        refusal(() => calls.entries(asked)),
        expected,
        JSON.stringify(asked),
      );
      assert.match(
        refusal(() => calls.counts(asked as Counted)),
        expected,
        JSON.stringify(asked),
      );
    }
    const listing: [Asked, RegExp][] = [
      [{ kind: [] }, /kind is a kind's word or a list of them, each once/],
      [
        { kind: ["note", "note"] },
        /kind is a kind's word or a list of them, each once/,
      ],
      [{ kind: ["note", 5] as never }, /kind is a kind's word or a list/],
      [{ kind: ["note", "organization"] }, /no kind organization: one of/],
      [
        { kind: ["report", "note"], class: "other" },
        /class is for one kind that has one: lab-result, note, report/,
      ],
      [
        { kind: ["report", "allergy"], hasText: true },
        /hasText is for the kinds that carry text: note, report/,
      ],
      [{ sort: [] }, /sort is a word or a list of them, each once/],
      [
        { kind: "medication", sort: ["date", "date"] },
        /sort is a word or a list of them, each once/,
      ],
      [
        { kind: "medication", sort: ["unanswered", "size"] as never },
        /sort is one of name, date, unanswered, records, not size/,
      ],
      [
        { sort: "unanswered" },
        /unanswered is for the kinds whose rows carry an answer: medication/,
      ],
      [
        { kind: ["medication", "allergy"], sort: ["unanswered", "date"] },
        /unanswered is for the kinds whose rows carry an answer: medication/,
      ],
    ];
    for (const [asked, expected] of listing)
      assert.match(
        refusal(() => calls.entries(asked)),
        expected,
        JSON.stringify(asked),
      );
    assert.match(
      refusal(() => calls.counts({ kind: ["note"] } as never)),
      /counts takes one kind's word, not a list/,
    );
    const splitting: [unknown, RegExp][] = [
      [{ by: "class" }, /by is a list of words, each once/],
      [{ by: [] }, /by is a list of words, each once/],
      [{ by: ["class", "class"] }, /by is a list of words, each once/],
      [
        { by: ["status"] },
        /by is of class, conditionStatus, entered, noneKnown, not "status"/,
      ],
      [
        { kind: "medication", by: ["class"] },
        /by class is for the kinds lab-result, note, observation, report/,
      ],
      [
        { kind: "note", by: ["noneKnown"] },
        /by noneKnown is for the kinds allergy/,
      ],
      [
        { kind: "allergy", by: ["conditionStatus"] },
        /by conditionStatus is for the kinds condition/,
      ],
    ];
    for (const [asked, expected] of splitting)
      assert.match(
        refusal(() => calls.counts(asked as never)),
        expected,
        JSON.stringify(asked),
      );
  });
});

/** A store of 120 medications, 40 of them (every third) answered "taking", worked out. */
async function medications120(): Promise<PodStore> {
  const own = newPodStore();
  const at = (n: number) =>
    `2025-${String((n % 12) + 1).padStart(2, "0")}-${String((n % 28) + 1).padStart(2, "0")}`;
  const medications = Array.from({ length: 120 }, (_, n) =>
    medication(
      `Drug ${String(n).padStart(3, "0")}`,
      `cascade:medicationUseStartDate "${at(n)}"^^xsd:date`,
    ),
  ).join("\n");
  const answered = Array.from(
    { length: 40 },
    (_, n) => `:mDrug${String(n * 3).padStart(3, "0")}`,
  );
  await loadTurtle(
    own,
    "records.ttl",
    `:subject a cascade:Subject .
       :summary a prov:Entity .
       :person a prov:Person , cascade:RelatedPerson .
       ${medications}`,
  );
  await loadTurtle(
    own,
    "judgments/taking.ttl",
    `<urn:uuid:3e2d1c0b-9a87-4654-8321-0fedcba98765> a cascade:Judgment ; cascade:verdict cascade:Taking ;
         prov:hadMember ${answered.join(" , ")} ;
         prov:wasAttributedTo :person ;
         prov:wasGeneratedBy [ prov:qualifiedAssociation [ prov:agent :person ; prov:hadRole cascade:PatientRole ] ] ;
         prov:generatedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime .`,
  );
  workOutAll(own);
  new EntryRows(own.db).workOutAll();
  return own;
}

describe("entries sorted by whether a person has answered, then by date", () => {
  it("pages 120 medications, those no answer stands over first and the newest first within each, in three pages with no row twice, and refuses a cursor from another sort", async () => {
    const own = await medications120();
    const listing = new EntryCalls(own.db);
    const asked = {
      kind: "medication",
      sort: ["unanswered", "date"],
      order: "desc",
      fields: ["date"],
    } as const;
    const pages = [listing.entries({ ...asked })];
    while (pages.at(-1)!.next !== undefined)
      pages.push(listing.entries({ ...asked, cursor: pages.at(-1)!.next! }));
    assert.deepEqual(
      pages.map(({ items }) => items.length),
      [50, 50, 20],
    );
    const rows = pages.flatMap(({ items }) => items);
    assert.equal(new Set(rows.map(({ name }) => name)).size, 120);
    const answeredNames = new Set(
      listing
        .entries({ kind: "medication", answered: true, limit: 500 })
        .items.map(({ name }) => name),
    );
    assert.equal(answeredNames.size, 40);
    assert.deepEqual(
      rows.map(({ name }) => answeredNames.has(name)),
      Array.from({ length: 120 }, (_, n) => n >= 80),
    );
    for (const part of [rows.slice(0, 80), rows.slice(80)]) {
      const dates = part.map(({ date }) => String(date));
      assert.deepEqual(dates, [...dates].sort().reverse());
    }
    assert.throws(
      () =>
        listing.entries({
          kind: "medication",
          sort: "date",
          order: "desc",
          cursor: pages[0]!.next!,
        }),
      /this cursor was given for another query/,
    );
  });

  it("refuses a cursor read after the pod changed, so a row answered between pages is never listed twice nor lost", async () => {
    const own = await medications120();
    const listing = new EntryCalls(own.db);
    const asked = {
      kind: "medication",
      sort: ["unanswered", "date"],
      order: "desc",
      fields: ["date"],
    } as const;
    const first = listing.entries({ ...asked });
    const again = listing.entries({ ...asked, cursor: first.next! });
    assert.equal(again.items.length, 50, "the pod unchanged: the cursor holds");
    await loadTurtle(
      own,
      "judgments/later.ttl",
      `<urn:uuid:4f3e2d1c-0b9a-4876-9432-1fedcba98766> a cascade:Judgment ; cascade:verdict cascade:Taking ;
         prov:hadMember :mDrug083 ;
         prov:wasAttributedTo :person ;
         prov:wasGeneratedBy [ prov:qualifiedAssociation [ prov:agent :person ; prov:hadRole cascade:PatientRole ] ] ;
         prov:generatedAtTime "2026-02-02T00:00:00Z"^^xsd:dateTime .`,
    );
    workOutAll(own);
    new EntryRows(own.db).workOutAll();
    assert.throws(
      () => listing.entries({ ...asked, cursor: first.next! }),
      /cursor is stale/,
    );
    const all: (string | null)[] = [];
    let page = listing.entries({ ...asked });
    for (;;) {
      all.push(...page.items.map(({ name }) => name));
      if (page.next === undefined) break;
      page = listing.entries({ ...asked, cursor: page.next });
    }
    assert.equal(all.length, 120);
    assert.equal(new Set(all).size, 120, "starting again lists every row once");
  });

  it("shares one cursor between kinds listed in either order", async () => {
    const own = await medications120();
    const listing = new EntryCalls(own.db);
    const first = listing.entries({
      kind: ["medication", "allergy"],
      limit: 5,
    });
    assert.notEqual(first.next, undefined);
    assert.deepEqual(
      listing.entries({
        kind: ["allergy", "medication"],
        limit: 5,
        cursor: first.next!,
      }),
      listing.entries({
        kind: ["medication", "allergy"],
        limit: 5,
        cursor: first.next!,
      }),
    );
  });
});

/** Each condition entry of `conditionsByRecords`: its name, how many records it holds and their date. */
const HELD: readonly (readonly [string, number, string])[] = [
  ...Array.from(
    { length: 30 },
    (_, n) =>
      [
        `Cond ${String(n).padStart(2, "0")}`,
        (n % 3) + 1,
        `2025-01-${String(n + 1).padStart(2, "0")}`,
      ] as const,
  ),
  ["Twin", 2, "2024-03-01"],
  ["Twin", 2, "2024-04-01"],
];

/** A store of the conditions `HELD` names, each entry's records joined by a person's Same, worked out. */
async function conditionsByRecords(): Promise<PodStore> {
  const own = newPodStore();
  const turtle = HELD.map(([name, held, date], entry) => {
    const records = Array.from({ length: held }, (_, n) => `e${entry}r${n}`);
    return [
      ...records.map((each) =>
        record(
          each,
          "ProblemOrDiagnosis",
          `cascade:conditionName "${name}" ; cascade:onsetDate "${date}"^^xsd:date`,
        ),
      ),
      held === 1
        ? ""
        : `:same${entry} a cascade:Judgment ; cascade:verdict cascade:Same ;
             prov:hadMember ${records.map((each) => `:${each}`).join(" , ")} ;
             prov:wasAttributedTo :person ; prov:generatedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime .`,
    ].join("\n");
  }).join("\n");
  await loadTurtle(
    own,
    "records.ttl",
    `:subject a cascade:Subject .
     :summary a prov:Entity .
     :person a prov:Person .
     ${turtle}`,
  );
  workOutAll(own);
  new EntryRows(own.db).workOutAll();
  return own;
}

describe("entries sorted by how many records each holds", () => {
  it("lists the entry holding the most records first, ties by name then date the same way round, pages it with no row twice, and refuses a cursor from another sort or with a count that is no number", async () => {
    const listing = new EntryCalls((await conditionsByRecords()).db);
    const asked = {
      kind: "condition",
      sort: "records",
      order: "desc",
      fields: ["date", "sources"],
    } as const;
    const shown = (items: readonly EntrySummary[]) =>
      items.map(({ name, sources, date }) => [name, sources, date]);
    const descending = [...HELD].sort(
      ([name, held, date], [otherName, otherHeld, otherDate]) =>
        otherHeld - held ||
        (otherName < name ? -1 : otherName > name ? 1 : 0) ||
        (otherDate < date ? -1 : otherDate > date ? 1 : 0),
    );
    assert.deepEqual(
      shown(listing.entries({ ...asked, limit: 500 }).items),
      descending,
    );
    assert.deepEqual(
      shown(listing.entries({ ...asked, order: "asc", limit: 500 }).items),
      [...descending].reverse(),
    );
    const pages = [listing.entries({ ...asked, limit: 7 })];
    while (pages.at(-1)!.next !== undefined)
      pages.push(
        listing.entries({ ...asked, limit: 7, cursor: pages.at(-1)!.next! }),
      );
    assert.deepEqual(
      pages.map(({ items }) => items.length),
      [7, 7, 7, 7, 4],
    );
    assert.deepEqual(shown(pages.flatMap(({ items }) => items)), descending);
    const cursor = pages[0]!.next!;
    assert.throws(
      () =>
        listing.entries({
          ...asked,
          sort: "name",
          limit: 7,
          cursor,
        }),
      /this cursor was given for another query/,
    );
    const read = JSON.parse(
      Buffer.from(cursor, "base64url").toString("utf8"),
    ) as { key: unknown[] };
    read.key[0] = String(read.key[0]);
    assert.throws(
      () =>
        listing.entries({
          ...asked,
          limit: 7,
          cursor: Buffer.from(JSON.stringify(read)).toString("base64url"),
        }),
      /not a cursor/,
    );
  });
});

describe("the supplement flag follows the lead's current version", () => {
  it("reads true as xsd:boolean writes it, true or 1, and a replacing version that drops it takes the flag away when only that entry is worked out again", async () => {
    const own = newPodStore();
    await loadTurtle(
      own,
      "records.ttl",
      `:subject a cascade:Subject .
       ${medication("Echinacea", 'cascade:supplement "1"^^xsd:boolean')}
       ${medication("Elderberry", 'cascade:supplement "true"^^xsd:boolean')}`,
    );
    workOutAll(own);
    const rows = new EntryRows(own.db);
    rows.workOutAll();
    const asked = new EntryCalls(own.db);
    const flagged = () =>
      (
        asked.entries({ kind: "medication", notSupplement: false })
          .items as unknown as {
          name: string;
        }[]
      )
        .map(({ name }) => name)
        .sort();
    assert.deepEqual(flagged(), ["Echinacea", "Elderberry"]);
    await loadTurtle(
      own,
      "replacing.ttl",
      `:mEchinaceaV2 prov:specializationOf :mEchinacea ; cascade:patient :subject ; cascade:drugName "Echinacea" ; cascade:prescribedOrReported "reportedUse" .
       :mEchinaceaR2 a cascade:Revision ; cascade:revisionOf :mEchinacea ; cascade:version :mEchinaceaV2 ;
         prov:wasDerivedFrom :summary ; cascade:observedAsOf "2026-02-01T00:00:00Z"^^xsd:dateTime .`,
    );
    new CurrentRevisions(own.db).workOut(["urn:x:mEchinacea"]);
    const moved = new Entries(own.db).workOut(["urn:x:mEchinacea"]);
    rows.workOut([...moved.entries, ...rows.entriesOf(["urn:x:mEchinacea"])]);
    assert.deepEqual(flagged(), ["Elderberry"]);
  });
});

describe("a lab result's test key (the vocabulary's C10) is a field of its row and a filter of entries", () => {
  /** A lab result `t<id>` read from its own document, stating `said`, with `revision` added to its revision. */
  const result = (id: string, said: string, revision = "") =>
    `:t${id} a cascade:LaboratoryTestResult .
     :t${id}V prov:specializationOf :t${id} ; cascade:patient :subject${said === "" ? "" : ` ; ${said}`} .
     :t${id}R a cascade:Revision ; cascade:revisionOf :t${id} ; cascade:version :t${id}V ;
       prov:wasDerivedFrom :doc${id} ; cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime ${revision} .`;
  const loinc = (code: string) => `<http://loinc.org/rdf/${code}>`;
  const local = (code: string) =>
    `cascade:testCodeInOtherSystem "${code}"^^<http://example.org/local>`;
  /** One result of a series of 40 of one code, a day apart. */
  const day = (n: number) =>
    result(
      `Day${n}`,
      `cascade:testName "Potassium" ; cascade:testCode ${loinc("2823-3")} ;
       cascade:resultClinicallyRelevantTime "${new Date(Date.UTC(2025, 0, 1 + n)).toISOString().slice(0, 19)}Z"^^xsd:dateTime`,
    );

  let keyed: EntryCalls;
  before(async () => {
    const own = newPodStore();
    await loadTurtle(
      own,
      "tests.ttl",
      `:subject a cascade:Subject .
       :person a prov:Person .
       ${result("TwoLoinc", `cascade:testName "Two LOINC" ; cascade:testCode ${loinc("2093-3")} , ${loinc("2085-9")}`)}
       ${result("LoincAndLocal", `cascade:testName "LOINC and local" ; cascade:testCode ${loinc("2093-3")} ; ${local("CHOL")}`)}
       ${result("TwoLocal", `cascade:testName "Two local" ; ${local("CHOL")} , "ALT"^^<http://example.org/local>`)}
       ${result("NameOnly", 'cascade:testName "  Total  Cholesterol: "')}
       ${result("Nothing", "")}
       ${result("Snomed", `cascade:testName "SNOMED" ; cascade:testCode <http://snomed.info/id/166842003>`)}
       ${result("Bracketed", 'cascade:testName "Glucose (mg/dL)."')}
       ${result("Accented", 'cascade:testName "A\\u0301CIDO   U\\u0301RICO."')}
       ${result("Punctuation", 'cascade:testName " ... ! "')}
       ${result("Quoted", 'cascade:testName "Glucose \\"fasting\\"."')}
       ${result("Percent", 'cascade:testName "Neutrophils %"')}
       ${result("Count", 'cascade:testName "Neutrophils #"')}
       ${result("Dash", 'cascade:testName "HbA1c -"')}
       ${result("BareStem", `cascade:testName "Bare stem" ; cascade:testCode <http://loinc.org/rdf/> , ${loinc("2093-3")}`)}
       ${result("OtherLab", `cascade:testName "Cholesterol, other lab" ; cascade:testCode ${loinc("2093-3")}`)}
       ${result("Hdl", `cascade:testName "HDL" ; cascade:testCode ${loinc("2085-9")}`)}
       ${result("Led", `cascade:testName "Led" ; cascade:testCode ${loinc("2093-3")}`, '; pav:lastUpdateOn "2025-06-01T00:00:00Z"^^xsd:dateTime')}
       ${result("Followed", `cascade:testName "Followed" ; cascade:testCode ${loinc("14647-2")}`, '; pav:lastUpdateOn "2024-01-01T00:00:00Z"^^xsd:dateTime')}
       :joined a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :tLed , :tFollowed ;
         prov:wasAttributedTo :person ; prov:generatedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime .
       ${Array.from({ length: 40 }, (_, n) => day(n)).join("\n")}`,
    );
    workOutAll(own);
    new EntryRows(own.db).workOutAll();
    keyed = new EntryCalls(own.db);
  });

  /** Each lab result's name and its row's `test`, absent when the row has none. */
  const keys = (): Map<string | null, unknown> =>
    new Map(
      (
        keyed.entries({
          kind: "lab-result",
          fields: ["test"],
          limit: 500,
        }).items as unknown as { name: string | null; test?: string }[]
      )
        .filter(({ name }) => name !== "Potassium")
        .map(({ name, test }) => [name, test]),
    );

  it("is the smallest LOINC code, else the smallest other code as its system and code, else the name made plain, read from the lead's current version", () => {
    assert.deepEqual(Object.fromEntries(keys()), {
      "Two LOINC": "2085-9",
      "LOINC and local": "2093-3",
      "Two local": "http://example.org/local|ALT",
      "  Total  Cholesterol: ": "name:total cholesterol",
      // No code and no name: the row has no `test`.
      null: undefined,
      SNOMED: "http://snomed.info/sct|166842003",
      // Only . , : ; ! ? are taken off the end, once: the closing bracket, quote, %, # and dash stay.
      "Glucose (mg/dL).": "name:glucose (mg/dl)",
      // NFC, then lower-cased in any script: the name as written is decomposed and in capitals.
      "A\u0301CIDO   U\u0301RICO.": "name:\u00e1cido \u00farico",
      // A name of spaces and Po punctuation alone leaves nothing: no key.
      " ... ! ": undefined,
      'Glucose "fasting".': 'name:glucose "fasting"',
      "Neutrophils %": "name:neutrophils %",
      "Neutrophils #": "name:neutrophils #",
      "HbA1c -": "name:hba1c -",
      // The bare stem IRI has no code: it does not hide a real one.
      "Bare stem": "2093-3",
      "Cholesterol, other lab": "2093-3",
      HDL: "2085-9",
      // The lead's code, not the smallest of every member's.
      Led: "2093-3",
    });
  });

  it("pages the results of one key as one series, whoever sent them, and two codes as two", () => {
    const series = (test: string) =>
      (
        keyed.entries({ kind: "lab-result", test, limit: 500 })
          .items as unknown as {
          name: string;
        }[]
      )
        .map(({ name }) => name)
        .sort();
    assert.deepEqual(series("2085-9"), ["HDL", "Two LOINC"]);
    assert.deepEqual(series("2093-3"), [
      "Bare stem",
      "Cholesterol, other lab",
      "LOINC and local",
      "Led",
    ]);
    assert.deepEqual(
      (
        keyed.entries({ kind: ["lab-result"], test: "2085-9", limit: 500 })
          .items as unknown as { name: string }[]
      )
        .map(({ name }) => name)
        .sort(),
      ["HDL", "Two LOINC"],
      "a list of one kind is that kind",
    );
    assert.deepEqual(series("name:total cholesterol"), [
      "  Total  Cholesterol: ",
    ]);
    assert.deepEqual(
      series("14647-2"),
      [],
      "a member that does not lead keys nothing",
    );
    assert.deepEqual(series("2093-3 "), [], "matched exactly, as a text");
  });

  it("follows the lead when a later write makes another source the lead", async () => {
    const own = newPodStore();
    await loadTurtle(
      own,
      "first.ttl",
      `:subject a cascade:Subject .
       :person a prov:Person .
       ${result("Old", `cascade:testName "Old" ; cascade:testCode ${loinc("2093-3")}`, '; pav:lastUpdateOn "2025-06-01T00:00:00Z"^^xsd:dateTime')}
       ${result("Other", `cascade:testName "Other" ; cascade:testCode ${loinc("14647-2")}`, '; pav:lastUpdateOn "2024-01-01T00:00:00Z"^^xsd:dateTime')}
       :joined a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :tOld , :tOther ;
         prov:wasAttributedTo :person ; prov:generatedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime .`,
    );
    workOutAll(own);
    new EntryRows(own.db).workOutAll();
    const asked = new EntryCalls(own.db);
    const names = (test: string) =>
      (
        asked.entries({ kind: "lab-result", test, limit: 50 })
          .items as unknown as {
          name: string;
        }[]
      ).map(({ name }) => name);
    assert.deepEqual(names("2093-3"), ["Old"]);
    assert.deepEqual(names("2085-9"), []);
    await loadTurtle(
      own,
      "second.ttl",
      `${result("New", `cascade:testName "New" ; cascade:testCode ${loinc("2085-9")}`, '; pav:lastUpdateOn "2026-01-01T00:00:00Z"^^xsd:dateTime')}
       :joinedMore a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :tOld , :tNew ;
         prov:wasAttributedTo :person ; prov:generatedAtTime "2026-03-01T00:00:00Z"^^xsd:dateTime .`,
    );
    workOutAll(own);
    new EntryRows(own.db).workOutAll();
    assert.deepEqual(names("2085-9"), ["New"]);
    assert.deepEqual(
      names("2093-3"),
      [],
      "the old lead's code no longer keys it",
    );
  });

  it("reads a history of 40 results in one ask, and pages it by date with no result twice", () => {
    const whole = keyed.entries({
      kind: "lab-result",
      test: "2823-3",
      sort: "date",
      order: "desc",
      limit: 50,
    });
    assert.equal(whole.items.length, 40);
    assert.equal(whole.next, undefined);
    const paged: string[] = [];
    let cursor: string | undefined;
    do {
      const page = keyed.entries({
        kind: "lab-result",
        test: "2823-3",
        sort: "date",
        order: "desc",
        limit: 15,
        fields: ["date"],
        ...(cursor === undefined ? {} : { cursor }),
      });
      paged.push(...page.items.map((item) => String(item["date"])));
      cursor = page.next;
    } while (cursor !== undefined);
    assert.equal(paged.length, 40);
    assert.equal(new Set(paged).size, 40);
    assert.deepEqual(paged, [...paged].sort().reverse());
    const listed = keyed.entries({
      kind: ["lab-result"],
      test: "2823-3",
      limit: 15,
    }).next;
    assert.ok(listed !== undefined);
    assert.throws(
      () =>
        keyed.entries({ kind: "lab-result", test: "2085-9", cursor: listed }),
      /another query/,
      "a cursor carries its test",
    );
    const other = keyed.entries({ kind: "lab-result", limit: 15 }).next;
    assert.ok(other !== undefined);
    assert.throws(
      () =>
        keyed.entries({ kind: "lab-result", test: "2823-3", cursor: other }),
      /another query/,
      "a cursor from a page of another ask is refused",
    );
  });

  it("refuses a test asked with no kind, another kind, or as anything but a text of something", () => {
    const table: [Asked, RegExp][] = [
      [{ test: "2093-3" }, /test is for kind lab-result/],
      [{ kind: "condition", test: "2093-3" }, /test is for kind lab-result/],
      [{ kind: "lab-result", test: "" }, /test is a test's key, a text/],
      [
        { kind: "lab-result", test: 5 as never },
        /test is a test's key, a text/,
      ],
    ];
    for (const [asked, expected] of table)
      assert.throws(
        () => keyed.entries(asked),
        expected,
        JSON.stringify(asked),
      );
  });
});

describe("conditionStatus keeps the conditions of a group of the vocabulary's, by the entry's status", () => {
  it("takes a group or a list of them; unstated takes the rest: no status, or one no group takes", () => {
    assert.deepEqual(names({ kind: "condition", conditionStatus: "current" }), [
      "Asthma",
      "Rash",
      "Sprain",
    ]);
    assert.deepEqual(names({ kind: "condition", conditionStatus: "past" }), [
      "Pox",
    ]);
    assert.deepEqual(
      names({ kind: "condition", conditionStatus: ["past", "says-no"] }),
      ["Fever", "Measles", "Pox"],
    );
    assert.deepEqual(
      names({ kind: "condition", conditionStatus: "unstated" }),
      ["Cough", "Gout", "Mono"],
    );
    assert.deepEqual(
      names({ kind: "condition", conditionStatus: ["past", "unstated"] }),
      ["Cough", "Gout", "Mono", "Pox"],
    );
  });

  it("is refused for another kind, a status code, an empty or repeating list", () => {
    for (const [asked, kind] of [
      ["current", "allergy"],
      ["active", "condition"],
      [[], "condition"],
      [["past", "past"], "condition"],
      [1, "condition"],
    ] as const)
      assert.throws(
        () =>
          calls.entries({
            kind,
            conditionStatus: asked as unknown as string,
          }),
        { name: "Refusal" },
        JSON.stringify([asked, kind]),
      );
    assert.throws(() => calls.entries({ conditionStatus: "current" }), {
      name: "Refusal",
    });
  });
});

describe("flagMeaning is a field that says what a result's flags mean", () => {
  it("is given beside flag, in fields and in results, and left out when no flag means anything", async () => {
    const own = newPodStore();
    await loadTurtle(
      own,
      "flags.ttl",
      `:subject a cascade:Subject .
       ${labFlagged("Both", ["H", "HH"])} ${labFlagged("Odd", ["POS"])} ${labFlagged("None", [])}
       ${labFlagged("Critical", ["AA"])}
       ${report("Panel", undefined, undefined, `; ${LINK} :lBoth , :lOdd`)}`,
    );
    workOutAll(own);
    new EntryRows(own.db).workOutAll();
    const asked = new EntryCalls(own.db, meanings);
    const rows = asked.entries({
      kind: "lab-result",
      fields: ["flag", "flagMeaning"],
    }).items as unknown as {
      name: string;
      flag?: unknown;
      flagMeaning?: unknown;
    }[];
    const of = (name: string) => rows.find((row) => row.name === name);
    assert.deepEqual(of("Both")?.flagMeaning, "critical-high");
    assert.deepEqual(of("Both")?.flag, ["H", "HH"]);
    assert.equal(of("Odd")?.flagMeaning, undefined);
    assert.equal(of("None")?.flagMeaning, undefined);
    assert.equal(of("Critical")?.flagMeaning, "critical-abnormal");
    assert.equal(
      (asked.entries({ kind: "lab-result" }).items as object[]).some(
        (row) => "flagMeaning" in row,
      ),
      false,
      "not a default field",
    );
    const included = asked.entries({
      kind: "report",
      include: [{ name: "results", fields: ["flag", "flagMeaning"] }],
    }).items as unknown as {
      results?: { name: string; flagMeaning?: unknown }[];
    }[];
    assert.deepEqual(
      included[0]?.results?.map((row) => [row.name, row.flagMeaning]),
      [
        ["Both", "critical-high"],
        ["Odd", undefined],
      ],
    );
  });
});

/** A lab result that states each of `flags` as a code of its interpretation. */
function labFlagged(name: string, flags: readonly string[]): string {
  return `:l${name} a cascade:LaboratoryTestResult .
   :l${name}V prov:specializationOf :l${name} ; cascade:patient :subject ; cascade:testName "${name}"${flags.map((flag) => ` ; cascade:resultInterpretationCode "${flag}"`).join("")} .
   ${REVISION(`l${name}`, false)}`;
}
