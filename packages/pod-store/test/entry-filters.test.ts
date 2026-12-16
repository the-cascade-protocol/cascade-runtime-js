import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { CurrentRevisions, type PodStore } from "../src/index.js";
import { Entries, EntryCalls, EntryRows, newPodStore } from "../src/node.js";
import { loadTurtle, workOutAll } from "./derived.js";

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

const allergy = (name: string, status?: string) =>
  record(
    `a${name.length}${name.replace(/\W/g, "")}`,
    "AllergyOrIntolerance",
    `cascade:allergenName "${name}"${status === undefined ? "" : ` ; cascade:clinicalStatus "${status}"`}`,
  );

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

const report = (name: string, code?: string, text?: string, links = "") =>
  record(
    `p${name.replace(/\W/g, "")}`,
    "DiagnosticReport",
    `cascade:reportName "${name}"${code === undefined ? "" : ` ; cascade:reportCode <http://loinc.org/rdf#${code}>`}${text === undefined ? "" : ` ; cascade:narrativeText "${text}"`}${links}`,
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

const note = (name: string, text?: string) =>
  record(
    `n${name.replace(/\W/g, "")}`,
    "ClinicalNoteOrDocument",
    `cascade:noteOrDocumentTypeName "${name}"${text === undefined ? "" : ` ; cascade:narrativeText "${text}"`}`,
  );

let store: PodStore;
let calls: EntryCalls;

before(async () => {
  store = newPodStore();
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
     ${allergy("No known allergies", "active")} ${allergy("NKDA")} ${allergy("Shellfish", "resolved")}
     ${allergy("No known drug allergies (situation)")}
     ${condition("Asthma", 'cascade:clinicalStatus "active"')}
     ${condition("Pox", 'cascade:clinicalStatus "resolved"')}
     ${condition("Measles", 'cascade:verificationStatus "refuted"')}
     ${condition("Mono", 'cascade:clinicalStatus "ruled out"')}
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
     ${labCoded("Weekly total", ["http://a.example/code", "http://loinc.org/rdf#44261-6"], "9")}
     ${labCoded("Weekly glucose", ["http://a.example/code", "http://loinc.org/rdf#2345-7"], "5")}
     ${report("12 lead ECG", "11524-6", "Sinus rhythm.", `; ${LINK} :lQTinterval`)}
     ${report("Electrocardiogram", undefined, "Normal.")}
     ${report("Chest X-ray", undefined, "Clear.")}
     ${report("Spine film", "18748-4")}
     ${report("Discharge summary", undefined, "Went home.")}
     ${report("Empty summary")}
     ${report("Blank summary", undefined, "   ")}
     ${note("Visit note", "Seen today.")}
     ${note("Scanned form")}
     ${medication("Melatonin", "cascade:supplement true")}
     ${medication("Zinc", "cascade:supplement true")}
     ${medication("Vitamin C", "cascade:supplement false")}
     ${medication("Lisinopril")}`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  calls = new EntryCalls(store.db);
});

type Asked = Parameters<EntryCalls["entries"]>[0];

/** The names of the entries `asked` lists, in order, and whether `counts` counts as many. */
const names = (asked: Asked): string[] => {
  const listed = (
    calls.entries({ sort: "name", limit: 500, ...asked }).items as {
      name: string;
    }[]
  ).map(({ name }) => name);
  const counted = calls
    .counts(asked)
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
    assert.deepEqual(names({ kind: "allergy", status: ["active", null] }), [
      "Cat dander",
      "NKDA",
      "No known allergies",
      "No known drug allergies (situation)",
      "Peanut",
    ]);
    assert.deepEqual(names({ kind: "allergy", status: "ACTIVE" }), [
      "No known allergies",
      "Peanut",
    ]);
    assert.deepEqual(names({ kind: "allergy", status: [null] }), [
      "Cat dander",
      "NKDA",
      "No known drug allergies (situation)",
    ]);
    assert.deepEqual(
      names({ kind: "allergy", notStatus: ["inactive", "Resolved"] }),
      names({ kind: "allergy", status: ["active", null] }),
      "a status none states is not one of those left out",
    );
    assert.deepEqual(names({ kind: "allergy", notStatus: [null] }), [
      "Latex",
      "No known allergies",
      "Peanut",
      "Shellfish",
    ]);
    assert.deepEqual(
      names({
        kind: "allergy",
        status: ["active", "inactive"],
        notStatus: "inactive",
      }),
      ["No known allergies", "Peanut"],
    );
  });

  it("noneKnown keeps the entries that say none were known, by their name, and the rest of the allergies are the others", () => {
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
    const rows = calls.entries({ kind: "medication", sort: "name" }).items as {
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
      ["Asthma", "Cough", "Pox", "Rash"],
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
      "Blank summary",
      "Empty summary",
      "Spine film",
    ]);
    assert.deepEqual(names({ kind: "note", hasText: true }), ["Visit note"]);
    assert.deepEqual(names({ kind: "note", hasText: false }), ["Scanned form"]);
  });

  it("class tells a report an ECG, imaging or neither by its codes and its name, and a result an ECG's, a questionnaire's total or neither", () => {
    assert.deepEqual(names({ kind: "report", class: "ecg" }), [
      "12 lead ECG",
      "Electrocardiogram",
    ]);
    assert.deepEqual(names({ kind: "report", class: "imaging" }), [
      "Chest X-ray",
      "Spine film",
    ]);
    assert.deepEqual(names({ kind: "report", class: "other" }), [
      "Blank summary",
      "Discharge summary",
      "Empty summary",
    ]);
    assert.deepEqual(
      names({ kind: "report", class: ["ecg", "imaging"], hasText: true }),
      ["12 lead ECG", "Chest X-ray", "Electrocardiogram"],
    );
    assert.deepEqual(names({ kind: "report", class: "other", hasText: true }), [
      "Discharge summary",
    ]);
    assert.deepEqual(
      names({ kind: "lab-result", class: "ecg" }),
      ["QT interval"],
      "the result an ECG report names",
    );
    assert.deepEqual(names({ kind: "lab-result", class: "questionnaire" }), [
      "PHQ-9 total score",
      "Teen PHQ-A total",
      "Weekly total",
    ]);
    assert.deepEqual(names({ kind: "lab-result", class: "other" }), [
      "Glucose",
      "PHQ-9 total score",
      "PHQ-9 total score",
      "Weekly glucose",
    ]);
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
    assert.deepEqual(seen, ["Discharge summary"]);
    const kinds = calls
      .counts({ entered: true })
      .filter(({ entries }) => entries > 0);
    assert.deepEqual(
      kinds.map(({ kind, entries }) => `${kind} ${entries}`),
      ["condition 2"],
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
        /class is for the kinds that have one: lab-result, report/,
      ],
      [
        { class: "ecg" },
        /class is for the kinds that have one: lab-result, report/,
      ],
      [
        { kind: "report", class: "bogus" },
        /class of a report is one of ecg, imaging, other/,
      ],
      [
        { kind: "report", class: "questionnaire" },
        /class of a report is one of ecg, imaging, other/,
      ],
      [
        { kind: "lab-result", class: "imaging" },
        /class of a lab-result is one of ecg, questionnaire, other/,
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
        refusal(() => calls.counts(asked)),
        expected,
        JSON.stringify(asked),
      );
    }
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
        asked.entries({ kind: "medication", notSupplement: false }).items as {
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
