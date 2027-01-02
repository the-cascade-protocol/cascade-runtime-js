// What any app showing a pod says the same way, `said.ts`: each function as an app imports it from
// `cascade-runtime/app`, and the few the entry does not export from the module itself.
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { codeStems, terms } from "cascade-runtime";
import { concept, GROUPS, ROW, VERSION } from "./fixtures.js";

const APP: string = "cascade-runtime/app";
const said = {
  ...(await import(new URL("../../src/app/said.js", import.meta.url).href)),
  ...(await import(APP)),
};
const RXNORM = codeStems.RxNorm;
/**
 * A pod's screen has a section for each kind of record, such as Medications or Lab results, each a table of the
 * pod's rows. These functions choose the codes the app asks the reference tables to name, and how a table's values
 * are rounded and its rows ordered.
 */
describe("Naming and ordering the rows of a pod's tables · codesSaid(), rounded(), compare()", () => {
  describe("codesSaid(codes, { tables })", () => {
    const RX = "urn:test:rxnorm/";
    const asked: string[][] = [];
    let about: Map<string, { name: { label: string } }>;
    before(async () => {
      about = await said.codesSaid(
        [`${RX}314076`, "no code", `${RX}1`, `${RX}314076`, undefined],
        {
          tables: {
            about: async (codes: string[]) => {
              asked.push(codes);
              return new Map(
                codes.map((code) => [
                  code,
                  code === `${RX}314076`
                    ? {
                        ingredients: {
                          codes: [`${RX}29046`],
                          origin: "urn:v",
                        },
                      }
                    : {
                        name: {
                          label: "lisinopril",
                          altLabels: [],
                          origin: "urn:v",
                        },
                      },
                ]),
              );
            },
          },
        },
      );
    });

    it("asks the reference tables of each code once, passing over what is no code, then once more of the ingredients those codes map to", () => {
      assert.deepEqual(asked, [[`${RX}314076`, `${RX}1`], [`${RX}29046`]]);
    });

    it("returns what the reference tables say of an ingredient beside what they say of the pod's codes", () => {
      assert.equal(about.get(`${RX}1`)?.name.label, "lisinopril");
      assert.equal(about.get(`${RX}29046`)?.name.label, "lisinopril");
    });
  });

  describe("rounded(value)", () => {
    it("rounds a number to three significant figures: `60.967166143994106` is `61`, `4.705469` is `4.71`", () => {
      assert.equal(said.rounded("60.967166143994106"), "61");
      assert.equal(said.rounded("4.705469"), "4.71");
    });

    it("returns a number of fewer figures as written", () => {
      assert.equal(said.rounded("0.8"), "0.8");
      assert.equal(said.rounded("192"), "192");
    });

    it("returns a value that is no number as written", () => {
      assert.equal(said.rounded("Negative"), "Negative");
    });
  });

  describe("compare(type, a, b)", () => {
    it("sorts an empty value after any other, for text, numbers and dates", () => {
      for (const [type, key] of [
        ["text", "Glucose"],
        ["number", "4.7"],
        ["date", "2025-01-05"],
      ] as const) {
        assert.ok(said.compare(type, "", key) > 0, `${type}: empty after`);
        assert.ok(said.compare(type, key, "") < 0, `${type}: other before`);
      }
    });
  });
});
/**
 * A variant's screen says in sentences what each lab's report said of the variant and what ClinVar says today, and
 * tags a report `Differs` when ClinVar's row no longer holds its classification. Each sentence says only what the
 * pod's rows, `tables.variantClassification()` and `pod.agreement()` hold, so a missing date, lab or classification
 * is said as missing.
 */
describe("Saying what ClinVar says of a variant and of each report · rowSaid()", () => {
  describe("rowSaid(row)", () => {
    it("says a row with one classification and nothing else as `ClinVar today says uncertain significance.`", () => {
      assert.equal(
        said.rowSaid({
          series: "urn:test:clinvar",
          version: VERSION,
          variation: ROW,
          classification: [concept("UncertainSignificance")],
        }),
        "ClinVar today says uncertain significance.",
      );
    });
  });
});

/**
 * A pod is a folder named from a person's name, and its screens show that name, and the places records came from,
 * as a person would say them rather than as a folder or an import states them. `gradePerson()` grades how surely a
 * hospital's patient is the pod's subject, so the app can warn before another person's records are brought in.
 * `waitingSaid()` says what waits for an answer, so a person is told when a profile's records are in no entry.
 */
describe("Naming pods, people and places as a person says them · slug(), personName(), demoPeople(), familyFirst(), gradePerson()", () => {
  const north = { name: "Cascade North Demo Hospital", fhirBase: "https://n" };
  const south = { name: "Cascade South Demo Hospital", fhirBase: "https://s" };
  const patient = (family: string, given: string[], birthDate: string) => ({
    entry: [
      {
        resource: {
          resourceType: "Patient",
          name: [{ family, given }],
          birthDate,
        },
      },
    ],
  });
  const people = said.demoPeople([
    {
      hospital: north,
      patients: {
        a: patient("Thorne", ["Moss", "Avery"], "1979-04-12"),
        b: patient("Abbot", ["Wren"], "1980-01-01"),
        c: patient("Thorne", ["Lark"], "1990-02-02"),
      },
    },
    {
      hospital: south,
      patients: { a: patient("Thorne", ["Moss", "Avery"], "1979-04-12") },
    },
  ]) as { name: string; at: unknown[] }[];

  describe("slug(person)", () => {
    it("makes a pod's name of lower-case words with a hyphen between them: `Rowan Ellery Marsh` is `rowan-ellery-marsh`", () => {
      assert.equal(said.slug("Rowan Ellery Marsh"), "rowan-ellery-marsh");
    });

    it("drops accents and the spaces at either end: `  Zoë Ångström-Lee ` is `zoe-angstrom-lee`", () => {
      assert.equal(said.slug("  Zoë Ångström-Lee "), "zoe-angstrom-lee");
    });

    it("returns an empty name for a person's name with no letter from a to z and no digit", () => {
      assert.equal(said.slug("李明"), "");
    });
  });

  describe("personName(pod, titles)", () => {
    const titles = new Map([
      ["tamsin-at-north", "Tamsin at North"],
      ["o-brien-mcdonald", "O'Brien McDonald"],
      ["ada", "ada"],
      ["walker-test", "Ines Calloway"],
    ]);

    it("returns the name typed when the pod was made, as typed, `O'Brien McDonald` included", () => {
      assert.equal(
        said.personName("tamsin-at-north", titles),
        "Tamsin at North",
      );
      assert.equal(
        said.personName("o-brien-mcdonald", titles),
        "O'Brien McDonald",
      );
    });

    it("returns the pod's name with a capital on each word when no typed name is held", () => {
      assert.equal(
        said.personName("rowan-ellery-marsh", titles),
        "Rowan Ellery Marsh",
      );
      assert.equal(said.personName("tamsin-at-north"), "Tamsin At North");
    });

    it("returns the pod's name with a capital on each word when the typed name is the pod's name itself", () => {
      assert.equal(said.personName("ada", titles), "Ada");
    });

    it("returns the title as it is when it names another person than the pod's name does, as a pod made without a name is titled for the person of the record brought into it", () => {
      assert.equal(said.personName("walker-test", titles), "Ines Calloway");
    });

    it("returns the pod's name with a capital on each word for each pod but one that shares a title, the one named for the title keeping it, so copies of a kit at two points stay apart", () => {
      const copies = new Map([
        ["alex-rivera", "Alex Rivera"],
        ["alex-rivera-j24", "Alex Rivera"],
      ]);
      assert.equal(said.personName("alex-rivera", copies), "Alex Rivera");
      assert.equal(
        said.personName("alex-rivera-j24", copies),
        "Alex Rivera J24",
      );
      const alone = new Map([["alex-rivera-j24", "Alex Rivera"]]);
      assert.equal(said.personName("alex-rivera-j24", alone), "Alex Rivera");
      const neither = new Map([
        ["walker-test", " Ines  Calloway"],
        ["other-test", "Ines Calloway "],
      ]);
      assert.equal(said.personName("walker-test", neither), "Walker Test");
      assert.equal(said.personName("other-test", neither), "Other Test");
    });

    it("takes a title as shared when it differs only in case, so a pod named for neither keeps its own name", () => {
      const cased = new Map([
        ["walker-test", "Ines Calloway"],
        ["other-test", "INES CALLOWAY"],
      ]);
      assert.equal(said.personName("walker-test", cased), "Walker Test");
      assert.equal(said.personName("other-test", cased), "Other Test");
    });

    it("takes a title as shared with a pod named for it whose title cannot be read, untitled or sealed, held under its own name", () => {
      const held = new Map([
        ["alex-rivera", "alex-rivera"],
        ["alex-rivera-j24", "Alex Rivera"],
      ]);
      assert.equal(said.personName("alex-rivera-j24", held), "Alex Rivera J24");
      assert.equal(said.personName("alex-rivera", held), "Alex Rivera");
    });

    it("returns each title as typed when the titles are in a script `slug` empties, as pods titled `李明` and `王芳` are told apart by their titles", () => {
      const apart = new Map([
        ["pod-1", "李明"],
        ["pod-2", "王芳"],
      ]);
      assert.equal(said.personName("pod-1", apart), "李明");
      assert.equal(said.personName("pod-2", apart), "王芳");
      const alone = new Map([
        ["pod-1", "李明"],
        ["pod-2", "Sam Lee"],
      ]);
      assert.equal(said.personName("pod-1", alone), "李明");
    });

    it("returns each pod's name with a capital on each word when pods share a title in a script `slug` empties, tidied and in any case", () => {
      const same = new Map([
        ["pod-1", "李明"],
        ["pod-2", " 李明 "],
      ]);
      assert.equal(said.personName("pod-1", same), "Pod 1");
      assert.equal(said.personName("pod-2", same), "Pod 2");
      const cased = new Map([
        ["pod-1", "Иван"],
        ["pod-2", "иван"],
      ]);
      assert.equal(said.personName("pod-1", cased), "Pod 1");
      assert.equal(said.personName("pod-2", cased), "Pod 2");
    });

    it("returns the title a pod keeps, as typed, with its words spaced once, from `keptTitle`, and nothing for a pod held under its own name", () => {
      const sharing = new Map([
        ["pod-a", "Sam Lee"],
        ["pod-b", " Sam  Lee "],
        ["ada", "ada"],
      ]);
      assert.equal(said.keptTitle("pod-b", sharing), "Sam Lee");
      assert.equal(said.keptTitle("ada", sharing), undefined);
      assert.equal(said.keptTitle("pod-c", sharing), undefined);
    });
  });
  describe("demoPeople(demo)", () => {
    it("sorts the demo hospitals' people by family name, then given name", () => {
      assert.deepEqual(people.map(said.familyFirst), [
        "Abbot, Wren",
        "Thorne, Lark",
        "Thorne, Moss Avery",
      ]);
    });

    it("returns a person two hospitals hold once, with both hospitals", () => {
      assert.deepEqual(
        people.map(({ name, at }) => [name, at.length]),
        [
          ["Wren Abbot", 1],
          ["Lark Thorne", 1],
          ["Moss Avery Thorne", 2],
        ],
      );
    });
  });

  describe("familyFirst(person)", () => {
    it("writes a person family name first: `Thorne, Moss Avery`", () => {
      assert.equal(said.familyFirst(people[2]), "Thorne, Moss Avery");
    });
  });

  describe("gradePerson(subject, names)", () => {
    const named = (...names: [string, string, string?][]) =>
      said.patientNames({
        entry: [
          {
            resource: {
              resourceType: "Patient",
              name: names.map(([given, family, use]) => ({
                given: [given],
                family,
                use,
              })),
            },
          },
        ],
      });
    const rowan = "Rowan Ellery Marsh";

    it("returns `certain` when a name of the patient is the subject's, whatever its case, spacing or how an accent is written, as one character or a letter and a mark", () => {
      for (const [subject, names] of [
        [rowan, named(["Rowan Ellery", "Marsh"])],
        [" rowan  ellery MARSH ", named(["Rowan Ellery", "Marsh"])],
        ["José García", named(["José", "García"])],
        ["José García", named(["José", "García"])],
        ["JOSÉ GARCÍA", named(["José", "García"])],
      ] as const)
        assert.equal(said.gradePerson(subject, names), "certain", subject);
    });

    it("returns `certain` when any one of the patient's names is the subject's, a maiden name included", () => {
      assert.equal(
        said.gradePerson(
          "Blanche Weber",
          named(
            ["Blanche", "Hermiston", "official"],
            ["Blanche", "Weber", "maiden"],
          ),
        ),
        "certain",
      );
      assert.equal(
        said.gradePerson(
          "Bertie Predovic",
          named(
            ["Bertie", "Hackett", "official"],
            ["Bertie", "Predovic", "maiden"],
          ),
        ),
        "certain",
      );
    });

    it("returns `possible` when only the patient's family name is among the subject's words", () => {
      assert.equal(
        said.gradePerson(rowan, named(["Hedda", "Marsh"])),
        "possible",
      );
      assert.equal(
        said.gradePerson(rowan, named(["Moss Avery", "Marsh"])),
        "possible",
      );
    });

    it("returns `certainly-not` when neither the name nor the family name matches", () => {
      assert.equal(
        said.gradePerson(rowan, named(["Odalys", "Brandt"])),
        "certainly-not",
      );
    });

    it("returns `certainly-not` for a patient with no family name whose given names are only part of the subject's", () => {
      assert.equal(
        said.gradePerson(rowan, named(["Rowan Ellery", ""])),
        "certainly-not",
      );
    });

    it("returns undefined when the subject is not given or the patient has no name", () => {
      assert.equal(
        said.gradePerson(undefined, named(["Odalys", "Brandt"])),
        undefined,
      );
      assert.equal(said.gradePerson(rowan, []), undefined);
    });
  });
});

/**
 * The reference tables screen lists the series the app holds under whoever publishes them, shows a series' rows a
 * page at a time, and says in one note what a check of the feeds just did.
 */
describe("Grouping reference tables by publisher, and saying what a check did · sourcesOf(), pageNumber(), checkedNote()", () => {
  describe("sourcesOf(held)", () => {
    const SOURCE = "urn:uuid:17cec5a9-071a-4179-9403-5c1e3886fb7d";
    const groups = (
      said.sourcesOf([
        {
          ...GROUPS,
          iri: "urn:uuid:f71f6797-48ec-4875-9b87-4cb1be1d9be0",
          label: "Example CVX names",
          source: SOURCE,
        },
        { ...GROUPS, label: "Example CVX vaccine groups", source: SOURCE },
        { ...GROUPS, iri: "urn:uuid:0e2b", label: "Lone table" },
      ]) as { iri: string; label: string; series: unknown[] }[]
    ).map(({ iri, label, series }) => [iri, label, series.length]);

    it("groups the series one publisher gives, under the words their names share: `Example CVX`", () => {
      assert.deepEqual(groups[0], [SOURCE, "Example CVX", 2]);
    });

    it("returns a series that names no publisher as a group of its own, under its own name", () => {
      assert.deepEqual(groups[1], ["urn:uuid:0e2b", "Lone table", 1]);
    });
  });

  describe("pageNumber(asked)", () => {
    it("returns a whole number above 1 as the page asked for", () => {
      assert.equal(said.pageNumber("3"), 3);
    });

    it("returns 1 for anything else: nothing, zero, a negative number, a fraction, a word, or a number too large to count by", () => {
      assert.deepEqual(
        ["", null, "0", "-2", "2.5", "x", "Infinity", "1e400", "1e20"].map(
          said.pageNumber,
        ),
        [1, 1, 1, 1, 1, 1, 1, 1, 1],
      );
    });
  });

  describe("checkedNote(did, held)", () => {
    const checked = (fields: object) => ({
      feed: "https://f.example/feed.ttl",
      kept: [],
      refused: [],
      ...fields,
    });
    for (const [did, note, title] of [
      [
        [checked({})],
        "Checked the feeds: nothing new.",
        "says `Checked the feeds: nothing new.` when no feed gave a version",
      ],
      [
        [checked({ kept: ["ni:///v2"] })],
        "Kept Example vaccine groups, version 2, Oct 8, 2026.",
        "names the series and version a check kept: `Kept Example vaccine groups, version 2, Oct 8, 2026.`",
      ],
      [
        [checked({ later: "https://f.example/feed.ttl answered 503" })],
        "Not read now, tried again later: https://f.example/feed.ttl answered 503.",
        "says a feed that was not read now and is tried again later, with the reason",
      ],
      [
        [
          checked({
            refused: [
              {
                version: "ni:///v3",
                reason: "its rows do not have the checksum the feed gives",
              },
            ],
          }),
        ],
        "Refused a version: its rows do not have the checksum the feed gives.",
        "says why a version was refused",
      ],
    ] as const)
      it(title, () => {
        assert.equal(said.checkedNote(did, [GROUPS]), note);
      });
  });
});

/**
 * The world's date is the day the demo hospitals answer as of, so a story's later records are not yet there. A
 * calendar day is the last second of that day in UTC; the app says it in words, and says it of a pull.
 */
describe("Setting the day the demo hospitals answer as of · worldInstant(), utcInstant(), worldDateSaid(), pulledAsOfSaid()", () => {
  describe("worldInstant(text)", () => {
    it("takes a calendar day as the last second of that day in UTC, spaces at either end aside", () => {
      assert.equal(said.worldInstant("2024-02-01"), "2024-02-01T23:59:59Z");
      assert.equal(said.worldInstant(" 2024-02-01 "), "2024-02-01T23:59:59Z");
      assert.equal(said.worldInstant("1000-01-01"), "1000-01-01T23:59:59Z");
    });

    it("keeps an instant that states its timezone as it was given", () => {
      for (const instant of [
        "2024-02-01T00:00:00Z",
        "2024-02-01T10:00:00+02:00",
      ])
        assert.equal(said.worldInstant(instant), instant);
    });

    it("returns undefined for a day the calendar does not have", () => {
      for (const text of ["2024-02-30", "2024-13-01"])
        assert.equal(said.worldInstant(text), undefined, text);
    });

    it("returns undefined for an instant with no timezone", () => {
      assert.equal(said.worldInstant("2024-02-01T10:00:00"), undefined);
    });

    it("returns undefined for a year below 1000", () => {
      for (const text of ["0099-01-01", "0999-12-31T23:59:59Z"])
        assert.equal(said.worldInstant(text), undefined, text);
    });

    it("returns undefined for empty text, and for words", () => {
      for (const text of ["", "yesterday"])
        assert.equal(said.worldInstant(text), undefined, JSON.stringify(text));
    });
  });

  describe("utcInstant(asOf)", () => {
    it("returns an instant written with an offset in UTC: `2024-02-01T09:00:00+02:00` is `2024-02-01T07:00:00Z`", () => {
      assert.equal(
        said.utcInstant("2024-02-01T09:00:00+02:00"),
        "2024-02-01T07:00:00Z",
      );
      assert.equal(said.utcInstant(undefined), undefined);
    });

    it("returns undefined, and does not throw, for text that is not an instant", () => {
      for (const text of ["x", "", "yesterday", "2024-13-45T00:00:00Z"])
        assert.equal(said.utcInstant(text), undefined, JSON.stringify(text));
    });
  });
  describe("worldDateSaid(asOf)", () => {
    it("says the day in UTC, in words: `Hospitals answer as of 1 February 2024.`", () => {
      assert.equal(
        said.worldDateSaid("2024-02-01T23:59:59Z"),
        "Hospitals answer as of 1 February 2024.",
      );
      assert.equal(
        said.worldDateSaid("2024-02-01T00:30:00+01:00"),
        "Hospitals answer as of 31 January 2024.",
      );
    });

    it("says `Hospitals answer with everything they hold.` when no date is set", () => {
      assert.equal(
        said.worldDateSaid(undefined),
        "Hospitals answer with everything they hold.",
      );
    });
  });

  describe("pulledAsOfSaid(asOf)", () => {
    it("says `Pulled as of 1 February 2024.`, and nothing when no date was set", () => {
      assert.equal(
        said.pulledAsOfSaid("2024-02-01T23:59:59Z"),
        "Pulled as of 1 February 2024.",
      );
      assert.equal(said.pulledAsOfSaid(undefined), undefined);
    });
  });
});

const CHOLESTEROL = `${codeStems.LOINC}2093-3`;
const ATORVASTATIN = `${RXNORM}617310`;
/** A finding as `changesIn` gives it, as far as the sentences read it. */
const finding = (direction: string, dateIs: string) => ({
  direction,
  test: { code: CHOLESTEROL, name: "Cholesterol", notation: "2093-3" },
  medication: {
    code: ATORVASTATIN,
    name: "atorvastatin 20 MG Oral Tablet",
    notation: "617310",
    dateIs,
    date: "2024-01-01",
  },
});
/**
 * What changed after a medication, the trend that shows it and the pulls that brought its records in are said the
 * same way on every page: the tables' name for a code where they have one, the record's own text where they do not.
 */
describe("Saying a change, a trend and how a pod came to hold its records · changeSaid(), changeNames(), sentenceOf(), medicationDay(), trendOfFinding(), trendTitle(), therapiesOf(), therapyDays(), therapySpan(), leftSaid(), resultsSaid(), unitOf(), pullSaid(), valuesSaid()", () => {
  const about = new Map([
    [ATORVASTATIN, { name: { label: "atorvastatin", altLabels: [] } }],
  ]);

  it("says a change by its direction and the medication's day, naming each by the tables where they can", () => {
    assert.equal(
      said.changeSaid(finding("down", "start of use")),
      "Cholesterol was lower after atorvastatin 20 MG Oral Tablet started.",
    );
    assert.equal(
      said.changeSaid(finding("up", "prescription written"), about),
      "Cholesterol was higher after atorvastatin was prescribed.",
    );
    assert.deepEqual(said.changeNames(finding("down", "end of use"), about), {
      test: "Cholesterol",
      medication: "atorvastatin",
    });
    assert.equal(
      said.sentenceOf(finding("down", "end of use"), {
        test: "LDL",
        medication: "a statin",
      }),
      "LDL was lower after a statin stopped.",
    );
    assert.deepEqual(said.medicationDay(finding("up", "end of use")), {
      said: "stopped",
      mark: "stop",
    });
  });

  it("names a finding's trend by bare codes, and its title by the tables' name of the test where they have one", () => {
    assert.deepEqual(said.trendOfFinding(finding("down", "start of use")), {
      test: "2093-3",
      medication: "617310",
    });
    const series = { test: { code: CHOLESTEROL, name: "Chol" } };
    assert.equal(said.trendTitle(series), "Chol");
    assert.equal(
      said.trendTitle(
        series,
        new Map([
          [CHOLESTEROL, { name: { label: "Cholesterol [Mass/volume]" } }],
        ]),
      ),
      "Cholesterol [Mass/volume]",
    );
  });

  it("makes one therapy of a drug's rows, from its earliest start and prescription to its latest stop, and says its days", () => {
    const [therapy, ...others] = said.therapiesOf([
      {
        code: ATORVASTATIN,
        notation: "617310",
        name: "atorvastatin",
        started: "2024-03-01",
        written: "2024-02-01",
      },
      {
        code: ATORVASTATIN,
        notation: "617310",
        name: "atorvastatin",
        started: "2024-01-01",
        ended: "2024-06-01",
      },
    ]);
    assert.equal(others.length, 0);
    assert.deepEqual(
      said
        .therapyDays(therapy)
        .map(({ kind, day }: { kind: string; day: string }) => [kind, day]),
      [
        ["written", "2024-02-01"],
        ["start", "2024-01-01"],
        ["stop", "2024-06-01"],
      ],
    );
    assert.equal(
      said.therapySpan(therapy, said.dayOrAsWritten),
      "prescribed 1 February 2024, from 1 January 2024 to 1 June 2024",
    );
    assert.equal(
      said.therapySpan(
        { key: "x", name: "x", written: "2024-02-01" },
        said.dayOrAsWritten,
      ),
      "prescribed 1 February 2024, start of use not known, not stopped",
    );
  });

  it("says what a trend left out, how many results it has, and the unit most of them carry", () => {
    assert.equal(
      said.leftSaid({ unparsed: 1, otherUnit: 2 }),
      "Left out: 1 value that is not a number and 2 results in another unit.",
    );
    assert.equal(
      said.leftSaid({ noTestCode: 1 }),
      "Left out: 1 result with no code for the test.",
    );
    assert.equal(
      said.leftSaid({ noMedicationDay: 2 }),
      "Left out: 2 results, since the medication has no full date.",
    );
    assert.equal(said.leftSaid({}), undefined);
    assert.equal(said.resultsSaid(1), "1 result");
    assert.equal(said.resultsSaid(3), "3 results");
    assert.equal(
      said.unitOf([{ unit: "mg/dL" }, { unit: "mmol/L" }, { unit: "mmol/L" }]),
      "mmol/L",
    );
    assert.equal(said.unitOf([{ unit: "a" }, { unit: "b" }]), "a");
  });
});

/**
 * A reference table's page says how fresh its feed is, and a code's line what the tables say of its status and its
 * relations, each in words a person reads.
 */
describe("Saying what the reference tables hold of a code · freshness(), statusOf(), tableId(), heldAt(), relationName(), notationOf()", () => {
  it("says when the watcher and the app last looked at a feed, and when it last changed", () => {
    const now = Date.parse("2026-10-08T22:00:00Z");
    assert.equal(
      said.freshness(
        {
          watched: { at: "2026-10-08T20:00:00Z", found: "new" },
          checked: "2026-10-08T21:55:00Z",
          modified: "2026-10-08",
        },
        now,
      ),
      "The watcher checked the publisher 2 hours ago: a new release. This app last read the feed 5 minutes ago. The feed last changed on 8 October 2026.",
    );
    assert.equal(
      said.freshness({}, now),
      "The feed does not say when its watcher last checked the publisher. This app has not read the feed yet.",
    );
  });

  it("says a retired code's status with what replaced it, and nothing for one not retired", () => {
    assert.equal(
      said.statusOf({
        status: {
          deprecated: true,
          replacedBy: ["urn:test:cvx/141"],
          origin: "ni:///v2",
        },
      }),
      "Retired, replaced by 141",
    );
    assert.equal(said.statusOf(undefined), "");
  });

  it("finds the held series and version a table version came from, and names a table in an address", () => {
    assert.deepEqual(said.heldAt("ni:///v1", [GROUPS]), {
      series: GROUPS,
      version: GROUPS.versions[1],
    });
    assert.equal(said.heldAt("ni:///other", [GROUPS]), undefined);
    assert.equal(
      said.tableId(GROUPS.iri),
      "c1a6678c-2b4d-4287-b852-9039e6a71afd",
    );
  });

  it("names a drug class relation in words, and any other IRI by its bare code", () => {
    assert.equal(
      said.relationName(terms.mechanismOfActionClass),
      "Mechanism of action",
    );
    assert.equal(said.relationName("https://example.org/x#Other"), "Other");
    assert.equal(said.notationOf(CHOLESTEROL), "2093-3");
    assert.equal(said.notationOf("https://example.org/a%20b"), "a b");
    assert.equal(said.notationOf(undefined), undefined);
  });
});

/** The small words every page uses: lists, a capital, the tags, an import's progress, a day, a failure. */
describe("Saying the small things every page says · listed(), capitalised(), importPart(), dayOrAsWritten(), dayAtInWords(), failureSaid(), byFamily()", () => {
  it("lists and capitalises, and capitalises nothing as nothing", () => {
    assert.equal(said.listed([]), "");
    assert.equal(said.listed(["a"]), "a");
    assert.equal(said.listed(["a", "b", "c"]), "a, b and c");
    assert.equal(said.capitalised("sources disagree"), "Sources disagree");
    assert.equal(said.capitalised(""), "");
  });
  it("says an import's part, with how many documents or steps are done when it knows", () => {
    assert.equal(
      said.importPart({ part: "converting", done: 3, of: 10 }),
      "converting, 3 of 10 documents done",
    );
    assert.equal(
      said.importPart({ part: "matching", done: 1, of: 2 }),
      "matching, 1 of 2 steps done",
    );
    assert.equal(said.importPart({ part: "matching" }), "matching");
  });
  it("says a connection's failure by its kind, or by the surface's own sentence for that kind, and nothing for a kind not known", () => {
    assert.deepEqual(said.failureSaid("cancelled", "Cascade North"), {
      said: "The sign-in at Cascade North was cancelled, so nothing was brought in. Sign in again when you are ready.",
      again: true,
    });
    assert.deepEqual(
      said.failureSaid("cancelled", "Cascade North", {
        cancelled: { said: (name: string) => `${name} stopped.`, again: false },
      }),
      { said: "Cascade North stopped.", again: false },
    );
    assert.equal(said.failureSaid("no such kind", "Cascade North"), undefined);
  });

  it("sorts people by family name, then given name, a person with no family name by their name", () => {
    assert.deepEqual(
      said
        .byFamily([
          { name: "Zoe Adams", family: "Adams", given: "Zoe" },
          { name: "Cher", family: "", given: "" },
          { name: "Al Adams", family: "Adams", given: "Al" },
        ])
        .map(({ name }: { name: string }) => name),
      ["Al Adams", "Zoe Adams", "Cher"],
    );
  });
});

/**
 * A lab change is a test's results before and after the day a medication was prescribed, started or stopped. The
 * sentences the app says of one say which way the results moved after which day, and never why.
 */
describe("Saying what changed after a medication · CHANGED, changeSaid()", () => {
  const CAUSES =
    /because|caus|due to|effect|led to|improv|worsen|thanks to|\bworks?\b/i;
  const days = ["was prescribed", "started", "stopped"];

  it("says, in every sentence `CHANGED` gives, which way the test moved after the medication's day, and never why", () => {
    const changed = said.CHANGED as Record<
      string,
      (test: string, medication: string, day: string) => string
    >;
    assert.deepEqual(
      Object.entries(changed).flatMap(([direction, say]) =>
        days.map((day) => [direction, say("LDL", "Atorvastatin", day)]),
      ),
      [
        ["down", "LDL was lower after Atorvastatin was prescribed."],
        ["down", "LDL was lower after Atorvastatin started."],
        ["down", "LDL was lower after Atorvastatin stopped."],
        ["up", "LDL was higher after Atorvastatin was prescribed."],
        ["up", "LDL was higher after Atorvastatin started."],
        ["up", "LDL was higher after Atorvastatin stopped."],
        [
          "no clear change",
          "LDL showed no clear change on average after Atorvastatin was prescribed.",
        ],
        [
          "no clear change",
          "LDL showed no clear change on average after Atorvastatin started.",
        ],
        [
          "no clear change",
          "LDL showed no clear change on average after Atorvastatin stopped.",
        ],
        [
          "not enough results",
          "LDL has too few results to compare from before and after Atorvastatin was prescribed.",
        ],
        [
          "not enough results",
          "LDL has too few results to compare from before and after Atorvastatin started.",
        ],
        [
          "not enough results",
          "LDL has too few results to compare from before and after Atorvastatin stopped.",
        ],
      ],
    );
    for (const say of Object.values(changed))
      for (const day of days)
        assert.doesNotMatch(say("Test", "Medication", day), CAUSES);
  });

  it("says a finding by its direction, its test's and medication's names and which of the medication's days it is", () => {
    const finding = (
      direction: string,
      dateIs: string,
      medication: Record<string, string> = { name: "Atorvastatin" },
    ) => ({
      direction,
      test: { code: `${codeStems.LOINC}18262-6`, name: "LDL" },
      medication: { ...medication, date: "2024-01-05", dateIs },
    });
    assert.deepEqual(
      [
        finding("down", "start of use"),
        finding("up", "end of use"),
        finding("down", "prescription written"),
        finding("up", "start of use", { notation: "617310" }),
        finding("up", "start of use", {}),
      ].map((each) => said.changeSaid(each, new Map())),
      [
        "LDL was lower after Atorvastatin started.",
        "LDL was higher after Atorvastatin stopped.",
        "LDL was lower after Atorvastatin was prescribed.",
        "LDL was higher after 617310 started.",
        "LDL was higher after an unnamed medication started.",
      ],
    );
    assert.equal(
      said.changeSaid({ ...finding("up", "end of use"), test: { code: "" } }),
      "An unnamed test was higher after Atorvastatin stopped.",
    );
  });

  it("says of a medication with no full date that nothing is compared, and of a critical result that it may be from before", () => {
    assert.equal(
      said.changeSaid({
        direction: "not enough results",
        test: { code: "", name: "Sodium" },
        medication: { name: "Drug", date: "2024-03", dateIs: "start of use" },
        critical: {
          count: 1,
          results: [{ date: "2024-03-10", value: "100", mayBeBefore: true }],
        },
      }),
      "Sodium cannot be compared from before and after Drug started (2024-03, with no day). Flagged critical by its source: 100 on 2024-03-10 (may be from before).",
    );
  });

  it("says after it which results were flagged critical, the latest three, and how many more there are", () => {
    const change = (count: number, ...results: object[]) =>
      said.changeSaid({
        direction: "no clear change",
        test: { code: "", name: "Sodium" },
        medication: {
          name: "Drug",
          date: "2024-03-04",
          dateIs: "start of use",
        },
        critical: { count, results },
      });
    const MOVED =
      "Sodium showed no clear change on average after Drug started.";
    const low = { date: "2024-04-01", value: "100", unit: "mmol/L" };
    const high = { date: "2024-06", value: "181" };
    const part = {
      flaggedComponents: [{ name: "Systolic", value: "210", unit: "mm[Hg]" }],
    };
    const hidden = {
      date: "2024-07-01",
      disagreements: ["critical-value-not-shown"],
    };
    assert.deepEqual(
      [
        change(1, low),
        change(2, low, high),
        change(6, low, high, part, hidden),
      ],
      [
        `${MOVED} Flagged critical by its source: 100 mmol/L on 2024-04-01.`,
        `${MOVED} Flagged critical by its source: 100 mmol/L on 2024-04-01 and 181 on 2024-06.`,
        `${MOVED} Flagged critical by its source: 181 on 2024-06, Systolic 210 mm[Hg] on a day not stated and a value not shown on 2024-07-01, and 3 more.`,
      ],
    );
  });
});
