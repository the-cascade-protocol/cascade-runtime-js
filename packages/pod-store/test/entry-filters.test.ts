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
     ${lab("Axis", undefined, "60")}
     ${lab("QRS duration", "8633-0", "90")}
     ${lab("Patient fasting?", "49541-6", "No")}
     ${lab("Fasting?", undefined, "Yes")}
     ${lab("Impression", undefined, "Mild degenerative change, no fracture or dislocation.")}
     ${lab("Narrative", undefined, "Line one\\nLine two")}
     ${lab("Comment", undefined, "Negative")}
     ${lab("Glucose note", undefined, "120 mg/dL, drawn after a fast of twelve hours overnight")}
     ${labCoded("Weekly total", ["http://a.example/code", "http://loinc.org/rdf#44261-6"], "9")}
     ${labCoded("Weekly glucose", ["http://a.example/code", "http://loinc.org/rdf#2345-7"], "5")}
     ${report("12 lead ECG", "11524-6", "Sinus rhythm.", `; ${LINK} :lQTinterval , :lAxis`)}
     ${report("Electrocardiogram", undefined, "Normal.")}
     ${report("Chest X-ray", undefined, "Clear.")}
     ${report("Spine film", "18748-4")}
     ${report("CT chest", "24627-2")}
     ${report("Surgical pathology", "11529-5")}
     ${report("Bone film with biopsy", ["18748-4", "11526-1"])}
     ${report("Discharge summary", undefined, "Went home.")}
     ${report("Empty summary")}
     ${report("Blank summary", undefined, "   ")}
     ${note("Visit note", "Seen today.")}
     ${note("Scanned form")}
     ${note("PHQ-9 form", undefined, "44249-1")}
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
/** An ask of one kind, as `counts` takes it. */
type Counted = Parameters<EntryCalls["counts"]>[0];

/** The names of the entries `asked` lists, in order, and whether `counts` counts as many. */
const names = (asked: Asked): string[] => {
  const listed = (
    calls.entries({ sort: "name", limit: 500, ...asked }).items as {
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
      "Bone film with biopsy",
      "CT chest",
      "Empty summary",
      "Spine film",
      "Surgical pathology",
    ]);
    assert.deepEqual(names({ kind: "note", hasText: true }), ["Visit note"]);
    assert.deepEqual(names({ kind: "note", hasText: false }), [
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
    assert.deepEqual(names({ kind: "report", class: "pathology" }), [
      "Surgical pathology",
    ]);
    assert.deepEqual(
      names({ kind: "report", class: "other" }),
      [
        "Blank summary",
        "Chest X-ray",
        "Discharge summary",
        "Electrocardiogram",
        "Empty summary",
      ],
      "a name that says ECG or X-ray, with no code, says nothing",
    );
    assert.deepEqual(
      names({ kind: "report", class: ["ecg", "imaging"], hasText: true }),
      ["12 lead ECG"],
    );
    assert.deepEqual(names({ kind: "note", class: "questionnaire" }), [
      "PHQ-9 form",
    ]);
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
      note: ["questionnaire", "other"],
      "lab-result": ["ecg", "questionnaire", "question", "text", "other"],
    };
    for (const [kind, words] of Object.entries(classes)) {
      const rows = calls.entries({ kind, fields: ["class"], limit: 500 })
        .items as { name: string; class?: string }[];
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
    assert.equal(whole.length, 13);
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
        { kind: "note", class: "ecg" },
        /class of a note is one of questionnaire, other/,
      ],
      [
        { kind: "lab-result", class: "imaging" },
        /class of a lab-result is one of ecg, questionnaire, question, text, other/,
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
        /sort is one of name, date, unanswered, not size/,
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
