import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { openPod } from "cascade-runtime";
import { kitDownload } from "cascade-runtime/fixtures";
import { lookedSources, matchOf } from "../src/look.js";
import { assertAnswer } from "./answers.js";

// M2b (cascade-vocabulary runtime/matcher.feature): a file's patient against the profiles counted as the subject's. The
// names and dates are the rule's own: "gus LINDQVIST" agrees with "Gus Lindqvist", "Lindqvist-Berg" with
// "Lindqvist Berg"; 1971 and 1972-03-18 differ; 1971 and 1971-03-18 neither agree nor differ.

const GUS = { name: "Gus Lindqvist", birthDate: "1971-03-18" };

describe("A file's patient against the subject's profiles (M2b)", () => {
  const cases: [
    string,
    { name?: string; birthDate?: string },
    { name: string | null; birthDate: string | null }[],
    string,
  ][] = [
    [
      "names that agree once case-folded, of one day",
      { name: "gus LINDQVIST", birthDate: "1971-03-18" },
      [GUS],
      "same",
    ],
    [
      "names that agree once punctuation and marks are dropped",
      { name: "Gös Lindqvist-Berg", birthDate: "1971-03-18" },
      [{ name: "Gos Lindqvist Berg", birthDate: "1971-03-18" }],
      "same",
    ],
    [
      "a time, compared by its day",
      { name: "Gus Lindqvist", birthDate: "1971-03-18T08:30:00-05:00" },
      [GUS],
      "same",
    ],
    [
      "one profile that agrees, beside one that differs",
      { ...GUS },
      [{ name: "Gus Lindqvist", birthDate: "1980-01-01" }, GUS],
      "same",
    ],
    [
      "another day of birth",
      { name: "Ines Lindqvist", birthDate: "1973-02-11" },
      [GUS],
      "different",
    ],
    [
      "a year that differs from a day, with no name",
      { birthDate: "1972" },
      [GUS],
      "different",
    ],
    [
      "one profile that differs, beside one given no date of birth",
      { name: "Ines Lindqvist", birthDate: "1973-02-11" },
      [{ name: "Gus Lindqvist", birthDate: null }, GUS],
      "different",
    ],
    [
      "a year that neither agrees with nor differs from a day",
      { name: "Gus Lindqvist", birthDate: "1971" },
      [GUS],
      "unknown",
    ],
    [
      "one profile that differs, beside one that neither agrees nor differs",
      { name: "Gus Lindqvist", birthDate: "1971-03-18" },
      [
        { name: "Gus Lindqvist", birthDate: "1980" },
        { name: "Gus Lindqvist", birthDate: "1971" },
      ],
      "unknown",
    ],
    ["a name alone", { name: "Gus Lindqvist" }, [GUS], "unknown"],
    [
      "dates that agree where the names do not",
      { name: "Ines Lindqvist", birthDate: "1971-03-18" },
      [GUS],
      "unknown",
    ],
    [
      "a profile that gives a date and no name",
      { ...GUS },
      [{ name: null, birthDate: "1971-03-18" }],
      "unknown",
    ],
    [
      "only profiles that give no date of birth, passed over",
      { name: "Ines Lindqvist", birthDate: "1973-02-11" },
      [{ name: "Gus Lindqvist", birthDate: null }],
      "unknown",
    ],
    ["no profile counted", { ...GUS }, [], "unknown"],
  ];
  for (const [what, patient, profiles, expected] of cases)
    it(`answers ${expected} for ${what}`, () => {
      assert.equal(matchOf(patient, profiles), expected);
    });
});

describe("Looking for an export's patients · pod.look(files, { patients: true })", () => {
  const kestrel = () =>
    kitDownload("priya-natarajan", "kestrel-harbor-health-summary.xml");

  it("names a C-CDA document's patient under its custodian, unknown to a pod with no profile counted", async () => {
    const pod = await openPod();
    const sources = await pod.look(await kestrel(), { patients: true });
    await pod.close();
    await assertAnswer("look", sources);
    assert.deepEqual(
      sources.map(({ name, patients }) => ({ name, patients })),
      [
        {
          name: "Kestrel Harbor Hospital",
          patients: [
            {
              name: "Priya Natarajan",
              birthDate: "1968-11-04",
              matches: "unknown",
            },
          ],
        },
      ],
    );
  });

  it("names no patients when not asked", async () => {
    const pod = await openPod();
    const sources = await pod.look(await kestrel());
    await pod.close();
    await assertAnswer("look", sources);
    assert.deepEqual(
      sources.map((source) => "patients" in source),
      [false],
    );
  });
});

describe("A source's patients � lookedSources", () => {
  it("shows one row for names that M2b treats as equal, of one day, in the form first seen", () => {
    const [source] = lookedSources(
      [
        {
          source: "Hospital",
          patient: {
            names: [{ whole: "GUS LINDQVIST" }],
            birthDate: "1971-03-18",
          },
        },
        {
          source: "Hospital",
          patient: {
            names: [
              { given: "Gus", family: "Berg", use: "old" },
              { given: "Gus", family: "Lindqvist", use: "official" },
            ],
            birthDate: "1971-03-18",
          },
        },
      ],
      { servers: [], authors: [] },
      [],
    );
    assert.deepEqual(source?.patients, [
      { name: "GUS LINDQVIST", birthDate: "1971-03-18", matches: "unknown" },
    ]);
  });

  it("never takes an old name as the patient's, though it has no end and is the only one", () => {
    const [source] = lookedSources(
      [
        {
          source: "Hospital",
          patient: { names: [{ given: "Gus", family: "Berg", use: "old" }] },
        },
      ],
      { servers: [], authors: [] },
      [{ name: "Gus Berg", birthDate: null }],
    );
    assert.deepEqual(source?.patients, [
      { names: [{ name: "Gus Berg", use: "old" }], matches: "unknown" },
    ]);
  });

  it("lists a patient's names where none of them is theirs", () => {
    const [source] = lookedSources(
      [
        {
          source: "Hospital",
          patient: {
            names: [
              { given: "Gus", use: "nickname" },
              { given: "G", use: "temp" },
            ],
          },
        },
      ],
      { servers: [], authors: [] },
      [],
    );
    assert.deepEqual(source?.patients, [
      {
        names: [
          { name: "G", use: "temp" },
          { name: "Gus", use: "nickname" },
        ],
        matches: "unknown",
      },
    ]);
  });
});
