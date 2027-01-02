import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import {
  changesIn,
  type ChangesPod,
  changeTools,
  compact,
  type LabChange,
  labSeriesIn,
  Refusal,
  type Row,
  timelineIn,
} from "cascade-runtime";

const RXNORM = "https://ns.cascadeprotocol.org/codes/rxnorm/";
const LOINC = "http://loinc.org/";

const medicine = (
  code: string,
  started: string | undefined,
  ended?: string,
): Row => ({
  medication: `Drug ${code}`,
  code: `${RXNORM}${code}`,
  ...(started ? { started } : {}),
  ...(ended ? { ended } : {}),
  entry: `urn:cascade:entry-${code}`,
});

const lab = (
  test: string,
  taken: string,
  value: string,
  unit = "mg/dL",
): Row => ({
  taken: `${taken}T16:00:00Z`,
  test: `Test ${test}`,
  code: `${LOINC}${test}`,
  value,
  unit,
});

const series = (test: string, unit: string, ...points: [string, string][]) =>
  points.map(([date, value]) => lab(test, date, value, unit));

/** Three results a side of 2024-03-04 that fall: 160, 158 and 165, then 100, 98 and 96. */
const FALL: [string, string][] = [
  ["2024-01-01", "160"],
  ["2024-02-01", "158"],
  ["2024-03-01", "165"],
  ["2024-04-01", "100"],
  ["2024-05-01", "98"],
  ["2024-06-01", "96"],
];

const keysOf = (changes: readonly LabChange[]) => changes.map(({ key }) => key);

/**
 * `findChanges(pod)` compares each lab test's results before and after the day a medication started or stopped, and
 * returns each pair of a medication and a test whose results moved as a change, strongest first; `changesIn(medications,
 * labs)` does the same over rows an app already holds. A medication is placed on its day: the day its use started, else
 * the day its prescription was written, and for a stop the day its use ended. A change says what changed and never why,
 * so an app or a model can tell a person "your LDL fell after atorvastatin started" from their own records.
 */
describe("Finding lab changes after a medication starts or stops · findChanges(), changesIn(), compact(), timelineIn()", () => {
  describe("changesIn(medications, labs)", () => {
    const pending = lab("A", "2024-02-01", "pending");
    const below = lab("A", "2024-06-10", "<5");
    const mmol = lab("A", "2024-01-01", "4.1", "mmol/L");
    const undated = { ...lab("A", "2024-03", "150"), taken: "2024-03" };
    const unusable = [pending, below, mmol, undated];
    const usable = series(
      "A",
      "mg/dL",
      ["2024-03-01", "160"],
      ["2024-03-03", "158"],
      ["2024-03-04", "165"],
      ["2024-03-10", "100"],
      ["2024-04-10", "98"],
      ["2024-05-10", "96"],
    );
    let change: LabChange;

    before(() => {
      const found = changesIn(
        [medicine("111", "2024-03-04")],
        [...usable, ...unusable],
      );
      assert.equal(found.length, 1);
      [change] = found as [LabChange];
    });

    it("returns one change for a medication and a test with three results before its day and three after, with `start:<medication code>:<test code>` as its `key`", () => {
      assert.equal(change.key, "start:111:A");
      assert.deepEqual([change.before.count, change.after.count], [3, 3]);
    });

    it("counts a result on the medication's own day as before it", () => {
      assert.equal(change.before.last, "2024-03-04");
    });

    it("returns `direction` `down` when the mean after is lower, and `up` when it is higher", () => {
      const rise = changesIn(
        [medicine("222", "2024-04-15")],
        series(
          "A1C",
          "%",
          ["2024-01-01", "6.6"],
          ["2024-02-01", "6.5"],
          ["2024-03-01", "6.7"],
          ["2024-05-01", "7.4"],
          ["2024-06-01", "7.9"],
          ["2024-07-01", "8.3"],
        ),
      );
      assert.deepEqual([change.direction, rise[0]!.direction], ["down", "up"]);
    });

    it("leaves out of both sides a value that is not a number, a number in another unit and a result with no full day", () => {
      assert.deepEqual(
        [change.rows.before.length, change.rows.after.length],
        [3, 3],
      );
      for (const [what, row] of [
        ["a value that is not a number", pending],
        ["a value that is not a number, `<5`", below],
        ["a number in another unit", mmol],
        ["a result with no full day", undated],
      ] as const) {
        assert.equal(change.rows.before.includes(row), false, what);
        assert.equal(change.rows.after.includes(row), false, what);
      }
    });

    it("returns in `left` how many results it left out for each reason, and in `rows.left` their rows", () => {
      assert.deepEqual(change.left, { unparsed: 2, otherUnit: 1, undated: 1 });
      assert.equal(change.rows.left.length, 4);
      for (const row of unusable) assert.ok(change.rows.left.includes(row));
    });

    it("compares in the unit most of the results carry, and in the earliest on a tie", () => {
      const tie = changesIn(
        [medicine("111", "2024-03-04")],
        [
          lab("TIE", "2024-01-10", "5", "mmol/L"),
          lab("TIE", "2024-01-20", "90"),
          lab("TIE", "2024-04-01", "5", "mmol/L"),
          lab("TIE", "2024-04-10", "90"),
        ],
      );
      assert.equal(change.unit, "mg/dL");
      assert.deepEqual([tie[0]!.unit, tie[0]!.left.otherUnit], ["mmol/L", 2]);
    });

    it("returns `not enough results`, with a `score` of 0, for a pair with fewer than three results on one side", () => {
      const [thin] = changesIn(
        [medicine("111", "2024-03-04")],
        [
          lab("TIE", "2024-01-10", "5", "mmol/L"),
          lab("TIE", "2024-01-20", "90"),
          lab("TIE", "2024-04-01", "5", "mmol/L"),
          lab("TIE", "2024-04-10", "90"),
        ],
      );
      assert.deepEqual(
        [thin!.direction, thin!.score],
        ["not enough results", 0],
      );
    });

    it("returns no pair for a test with results on one side of the day only", () => {
      const found = changesIn(
        [medicine("111", "2024-03-04")],
        [
          ...series("BIG", "mg/dL", ...FALL),
          ...series(
            "ONESIDE",
            "mg/dL",
            ["2024-01-01", "1"],
            ["2024-02-01", "2"],
          ),
        ],
      );
      assert.deepEqual(keysOf(found), ["start:111:BIG"]);
    });

    it("returns no pair for results that moved less than they vary among themselves, a `score` under 1", () => {
      const found = changesIn(
        [medicine("111", "2024-03-04")],
        [
          ...series("BIG", "mg/dL", ...FALL),
          ...series(
            "FLAT",
            "mg/dL",
            ["2024-01-01", "4.0"],
            ["2024-02-01", "4.2"],
            ["2024-03-01", "4.1"],
            ["2024-04-01", "4.1"],
            ["2024-05-01", "4.0"],
            ["2024-06-01", "4.2"],
          ),
        ],
      );
      assert.deepEqual(keysOf(found), ["start:111:BIG"]);
    });

    it("orders changes by `score`, highest first, the pairs without enough results last", () => {
      const found = changesIn(
        [medicine("111", "2024-03-04")],
        [
          ...series("BIG", "mg/dL", ...FALL),
          ...series(
            "FLOOR",
            "mg/dL",
            ["2024-01-01", "100"],
            ["2024-02-01", "100"],
            ["2024-03-01", "100"],
            ["2024-04-01", "102"],
            ["2024-05-01", "102"],
            ["2024-06-01", "102"],
          ),
          lab("TIE", "2024-01-10", "5", "mmol/L"),
          lab("TIE", "2024-01-20", "90"),
          lab("TIE", "2024-04-01", "5", "mmol/L"),
          lab("TIE", "2024-04-10", "90"),
        ],
      );
      assert.deepEqual(keysOf(found), [
        "start:111:BIG",
        "start:111:FLOOR",
        "start:111:TIE",
      ]);
      assert.ok(found[0]!.score > found[1]!.score);
    });

    it("scores results that do not vary at all against 1% of the mean before", () => {
      const [floor] = changesIn(
        [medicine("111", "2024-03-04")],
        series(
          "FLOOR",
          "mg/dL",
          ["2024-01-01", "100"],
          ["2024-02-01", "100"],
          ["2024-03-01", "100"],
          ["2024-04-01", "102"],
          ["2024-05-01", "102"],
          ["2024-06-01", "102"],
        ),
      );
      assert.ok(Math.abs(floor!.score - 2) < 1e-9);
    });

    it("returns at most `limit` pairs, 5 when none is given", () => {
      const tests = ["a", "b", "c", "d", "e", "f", "g"];
      const medications = [medicine("111", "2024-03-04")];
      const labs = tests.flatMap((test) => series(test, "mg/dL", ...FALL));
      assert.deepEqual(keysOf(changesIn(medications, labs, { limit: 2 })), [
        "start:111:a",
        "start:111:b",
      ]);
      assert.deepEqual(keysOf(changesIn(medications, labs)), [
        "start:111:a",
        "start:111:b",
        "start:111:c",
        "start:111:d",
        "start:111:e",
      ]);
    });

    it("returns only the pairs of the `test` or the `medication` named: by code, by the code's IRI or, for a medication, by its name", () => {
      const medications = [
        medicine("111", "2024-03-04"),
        medicine("222", "2024-03-04"),
      ];
      const labs = [
        ...series("LDL", "mg/dL", ...FALL),
        ...series("HDL", "mg/dL", ...FALL),
      ];
      const named = (options: { test?: string; medication?: string }) =>
        keysOf(changesIn(medications, labs, { limit: 20, ...options }));
      for (const [what, options, expected] of [
        [
          "a test by its IRI",
          { test: `${LOINC}LDL` },
          ["start:111:LDL", "start:222:LDL"],
        ],
        [
          "a test by its code",
          { test: "LDL" },
          ["start:111:LDL", "start:222:LDL"],
        ],
        [
          "a medication by its code",
          { medication: "111" },
          ["start:111:HDL", "start:111:LDL"],
        ],
        [
          "a medication by its name",
          { medication: "DRUG 111" },
          ["start:111:HDL", "start:111:LDL"],
        ],
      ] as const)
        assert.deepEqual(named(options), expected, what);
    });

    it("throws `Refusal` for a medication or a test the rows do not hold, and for a `limit` under 1", () => {
      const medications = [medicine("111", "2024-03-04")];
      const labs = series("A", "mg/dL", ...FALL);
      for (const [what, options, message] of [
        [
          "a medication the rows lack",
          { medication: "no such drug" },
          /no medication/,
        ],
        ["a test the rows lack", { test: "0000-0" }, /no test/],
        ["a `limit` of 0", { limit: 0 }, /at least 1/],
      ] as const)
        assert.throws(
          () => changesIn(medications, labs, options),
          (error: unknown) =>
            error instanceof Refusal && message.test(error.message),
          what,
        );
    });
  });

  describe("given renewals of one drug", () => {
    const labs = series(
      "A",
      "mg/dL",
      ["2024-01-01", "160"],
      ["2024-02-01", "158"],
      ["2024-03-01", "165"],
      ["2024-05-01", "100"],
      ["2024-06-01", "98"],
      ["2024-07-01", "96"],
      ["2024-10-01", "90"],
      ["2024-11-01", "88"],
      ["2024-12-01", "86"],
    );
    const renewals = [
      { ...medicine("111", "2024-04-01", "2024-04-20"), entry: "urn:b" },
      { ...medicine("111", "2024-04-01", "2024-09-01"), entry: "urn:c" },
      { ...medicine("111", "2024-03-15", "2024-03-20"), entry: "urn:a" },
    ];
    const days = (rows: Row[]) =>
      changesIn(rows, labs)
        .map(({ key, medication }) => [key, medication.date])
        .sort();
    const EXPECTED = [
      ["start:111:A", "2024-03-15"],
      ["stop:111:A", "2024-09-01"],
    ];

    it("returns one start, on the earliest start, and one stop, on the latest end", () => {
      assert.deepEqual(days(renewals), EXPECTED);
    });

    it("returns the same two changes whatever order the rows come in", () => {
      assert.deepEqual(days([...renewals].reverse()), EXPECTED);
    });

    it("names in `medication.entry` the view entry of the renewal that started first", () => {
      const start = changesIn(renewals, labs).find(
        ({ kind }) => kind === "after start",
      );
      assert.equal(start!.medication.entry, "urn:a");
    });
  });

  describe("given a medication whose use ended", () => {
    const labs = series(
      "A",
      "mg/dL",
      ["2024-01-01", "160"],
      ["2024-02-01", "158"],
      ["2024-03-01", "165"],
      ["2024-05-01", "100"],
      ["2024-06-01", "98"],
      ["2024-07-01", "96"],
      ["2024-08-01", "95"],
      ["2024-09-01", "94"],
    );
    const taken = medicine("444", "2024-03-10", "2024-06-20");

    it("returns a change of `kind` `after stop`, on the day its use ended, with `stop:<medication code>:<test code>` as its `key`", () => {
      const [stop] = changesIn(
        [medicine("222", "2020-01-01", "2024-04-15T00:00:00Z")],
        series(
          "A1C",
          "%",
          ["2024-01-01", "6.6"],
          ["2024-02-01", "6.5"],
          ["2024-03-01", "6.7"],
          ["2024-05-01", "7.4"],
          ["2024-06-01", "7.9"],
          ["2024-07-01", "8.3"],
        ),
      );
      assert.deepEqual(
        [stop!.key, stop!.kind, stop!.medication.date],
        ["stop:222:A1C", "after stop", "2024-04-15"],
      );
    });

    it("returns `dateIs` `start of use` for the start and `end of use` for the stop", () => {
      const dated = changesIn([taken], labs, { limit: 10 })
        .map(({ key, medication: { date, dateIs } }) => [key, date, dateIs])
        .sort();
      assert.deepEqual(dated, [
        ["start:444:A", "2024-03-10", "start of use"],
        ["stop:444:A", "2024-06-20", "end of use"],
      ]);
    });
  });

  describe("given a prescription with no start of use stated", () => {
    it("places the medication on the day the prescription was written, with `dateIs` `prescription written`", () => {
      const written: Row = {
        ...medicine("333", undefined),
        written: "2024-03-04",
      };
      const found = changesIn(
        [written],
        series("LDL", "mg/dL", ...FALL, ["2024-08-01", "95"]),
        { limit: 10 },
      );
      assert.deepEqual(
        found.map(({ key, medication: { date, dateIs } }) => [
          key,
          date,
          dateIs,
        ]),
        [["start:333:LDL", "2024-03-04", "prescription written"]],
      );
    });
  });

  describe("compact(change)", () => {
    it("returns the change without its `rows` and without `medication.entry`, in under half the characters", () => {
      const [change] = changesIn(
        [medicine("222", "2020-01-01", "2024-04-15T00:00:00Z")],
        series(
          "A1C",
          "%",
          ["2024-01-01", "6.6"],
          ["2024-02-01", "6.5"],
          ["2024-03-01", "6.7"],
          ["2024-05-01", "7.4"],
          ["2024-06-01", "7.9"],
          ["2024-07-01", "8.3"],
        ),
      );
      const small = compact(change!);
      assert.equal("rows" in small, false);
      assert.equal("entry" in small.medication, false);
      assert.ok(
        JSON.stringify(small).length < JSON.stringify(change).length / 2,
      );
    });
  });

  describe("a result that is flagged, or whose records disagree", () => {
    const HH =
      "https://ns.cascadeprotocol.org/codes/observationinterpretation/HH";
    const marked = (row: Row, marks: Partial<Row>): Row =>
      ({ ...row, ...marks }) as Row;
    const labs = [
      ...series("K", "mmol/L", ...FALL),
      lab("K", "2024-07-01", ">10", "mmol/L"),
      lab("K", "2024-08-01", "190", "mg/dL"),
    ].map((row, at) =>
      marked(
        row,
        at === 0
          ? { flag: HH, flagWords: ["Critical high"] }
          : at === 3
            ? { disagreements: ["different-result-values"] }
            : at === 4
              ? {
                  disagreements: [
                    "different-result-values",
                    "flag-words-not-shown",
                  ],
                }
              : at > 5
                ? { flag: [HH, "A"] }
                : {},
      ),
    );

    it("keeps its flag, its source's words and its disagreements on its point of the series, and counts those of a result no point can be drawn for", () => {
      const { results, left } = labSeriesIn(labs, "K");
      const marks = results.map(({ flag, flagWords, disagreements }) => ({
        flag,
        flagWords,
        disagreements,
      }));
      assert.deepEqual(marks.slice(0, 2), [
        {
          flag: HH,
          flagWords: ["Critical high"],
          disagreements: undefined,
        },
        { flag: undefined, flagWords: undefined, disagreements: undefined },
      ]);
      assert.deepEqual(marks[3]!.disagreements, ["different-result-values"]);
      assert.deepEqual(left, { unparsed: 1, undated: 0, flags: ["A", HH] });
    });

    it("says on each side of a change, and of what it left out, each flag, word of a source and disagreement of its results, once", () => {
      const [change] = changesIn([medicine("111", "2024-03-04")], labs);
      const { before, after, left } = compact(change!);
      const marks = ({
        flags,
        flagWords,
        disagreements,
      }: typeof before | typeof after | typeof left) => ({
        flags,
        flagWords,
        disagreements,
      });
      assert.deepEqual([before, after, left].map(marks), [
        {
          flags: [HH],
          flagWords: ["Critical high"],
          disagreements: undefined,
        },
        {
          flags: undefined,
          flagWords: undefined,
          disagreements: ["different-result-values", "flag-words-not-shown"],
        },
        {
          flags: ["A", HH],
          flagWords: undefined,
          disagreements: undefined,
        },
      ]);
    });
  });

  describe("given a result its source flagged critical", () => {
    const flagged = (code: string) =>
      `https://ns.cascadeprotocol.org/codes/observationinterpretation/${code}`;
    const sodium = (taken: string, value: string, marks: object = {}): Row => ({
      ...lab("NA", taken, value, "mmol/L"),
      entry: `urn:na-${taken}`,
      ...marks,
    });
    const before = [
      sodium("2024-01-01", "139"),
      sodium("2024-02-01", "140"),
      sodium("2024-03-01", "141"),
    ];
    const LOW = sodium("2024-04-01", "100", { flag: flagged("LL") });
    const HIGH = sodium("2024-06-01", "181", { flag: flagged("HH") });
    const six = [...before, LOW, sodium("2024-05-01", "140"), HIGH];
    const started = [medicine("111", "2024-03-04")];
    const pressure = (taken: string, flag: string): Row =>
      ({
        ...lab("BP", taken, ""),
        value: undefined,
        unit: undefined,
        entry: `urn:bp-${taken}`,
        flaggedComponents: [
          { name: "Systolic", value: "210", unit: "mm[Hg]", flag },
          {
            name: "Diastolic",
            value: "95",
            unit: "mm[Hg]",
            flag: flagged("H"),
          },
        ],
      }) as unknown as Row;

    it("returns the pair though its averages are the same, and names each critical value with its day", () => {
      const [change, ...others] = changesIn(started, six);
      assert.deepEqual(others, []);
      assert.equal(change!.key, "start:111:NA");
      assert.equal(change!.direction, "no clear change");
      assert.ok(change!.score < 1);
      const critical = {
        count: 2,
        results: [
          {
            date: "2024-04-01",
            entry: "urn:na-2024-04-01",
            value: "100",
            unit: "mmol/L",
            flag: flagged("LL"),
          },
          {
            date: "2024-06-01",
            entry: "urn:na-2024-06-01",
            value: "181",
            unit: "mmol/L",
            flag: flagged("HH"),
          },
        ],
      };
      assert.deepEqual(change!.critical, critical);
      assert.deepEqual(compact(change!).critical, critical);
    });

    it("returns no pair for a flag that is not critical, for a laboratory's words alone, for one critical before the day only, or for one withdrawn as an error", () => {
      for (const [what, marks, rows = before] of [
        ["high", { flag: flagged("H") }],
        ["another system's AA", { flag: "urn:x:AA" }],
        ["words", { flagWords: ["Critical high"] }],
        ["withdrawn", { flag: flagged("HH"), status: "entered-in-error" }],
        [
          "before",
          {},
          [sodium("2024-01-01", "140", { flag: flagged("AA") }), ...before],
        ],
      ] as [string, object, Row[]?][])
        assert.deepEqual(
          changesIn(started, [
            ...rows,
            sodium("2024-04-01", "140", marks),
            sodium("2024-05-01", "140"),
            sodium("2024-06-01", "140"),
          ]),
          [],
          what,
        );
    });

    it("returns the pair where there is nothing to compare: no result before the day, a value that is no number, a result of parts, no full day, or no code for the test", () => {
      const uncoded = { ...HIGH, code: undefined } as unknown as Row;
      for (const [what, rows, critical, left] of [
        ["none before", [HIGH], ["181"], {}],
        [
          "no number",
          [
            sodium("2024-04-01", ">180", {
              flag: [flagged("A"), flagged("HH")],
            }),
          ],
          [">180"],
          { unparsed: 1 },
        ],
        [
          "parts",
          [pressure("2024-04-01", flagged("HH"))],
          ["Systolic 210"],
          { unparsed: 1 },
        ],
        [
          "a month after",
          [{ ...HIGH, taken: "2024-06" }],
          ["181"],
          { undated: 1 },
        ],
        [
          "the month of the day",
          [{ ...HIGH, taken: "2024-03" }],
          ["181"],
          { undated: 1 },
        ],
        ["a month before", [{ ...HIGH, taken: "2024-02" }], undefined, {}],
        ["no day", [{ ...HIGH, taken: undefined }], ["181"], { undated: 1 }],
        ["no code", [uncoded], ["181"], { noTestCode: 1 }],
      ] as unknown as [string, Row[], string[] | undefined, object][]) {
        const [change] = changesIn(started, rows);
        assert.deepEqual(
          change?.critical?.results.map(
            ({ value, flaggedComponents }) =>
              value ??
              flaggedComponents
                ?.map(({ name, value: own }) => `${name} ${own}`)
                .join(),
          ),
          critical,
          what,
        );
        if (change === undefined) continue;
        assert.equal(change.direction, "not enough results", what);
        const { unparsed, undated, noTestCode } = change.left;
        assert.deepEqual(
          { unparsed, undated, ...(noTestCode && { noTestCode }) },
          { unparsed: 0, undated: 0, ...left },
          what,
        );
      }
    });

    const at = (taken: string | undefined): Row =>
      ({ ...LOW, taken, entry: `urn:at-${taken}` }) as unknown as Row;
    /** The days of the critical results of each finding, each with a `?` where it may be from before. */
    const daysOf = (found: readonly LabChange[]) =>
      found.map(({ critical }) =>
        critical?.results.map(
          ({ date, mayBeBefore }) => `${date}${mayBeBefore ? "?" : ""}`,
        ),
      );

    it("names one of the medication's own day, which may be from before, unless both times show that it came first", () => {
      const EIGHT = "2024-03-04T08:00-05:00";
      for (const [start, taken, days] of [
        ["2024-03-04", "2024-03-04", ["2024-03-04?"]],
        ["2024-03-04", "2024-03-04T15:00:00-05:00", ["2024-03-04?"]],
        [EIGHT, "2024-03-04", ["2024-03-04?"]],
        [EIGHT, "2024-03-04T07:00:00", ["2024-03-04?"]],
        [EIGHT, "2024-03-04T15:00:00-05:00", ["2024-03-04"]],
        [EIGHT, "2024-03-04T08:00:00-05:00", ["2024-03-04?"]],
        [EIGHT, "2024-03-04T07:00:00-05:00", undefined],
        // The days as written say the opposite of the times.
        ["2024-03-05T04:30:00Z", "2024-03-04T23:45:00-05:00", ["2024-03-04"]],
        ["2024-03-04T23:30:00-05:00", "2024-03-05T01:00:00+09:00", undefined],
      ] as [string, string, string[]?][])
        assert.deepEqual(
          daysOf(changesIn([medicine("111", start)], [at(taken)])),
          days === undefined ? [] : [days],
          `${start} and ${taken}`,
        );
      // Beside other results, the sides stay as they are: a result of the day is before it.
      const [change] = changesIn(started, [
        ...before,
        at("2024-03-04"),
        sodium("2024-05-01", "140"),
      ]);
      assert.deepEqual([change!.before.count, change!.after.count], [4, 1]);
      assert.deepEqual(daysOf([change!]), [["2024-03-04?"]]);
      // Of two records of one day, the one with no time leaves it open.
      const two = ["2024-03-04T12:00:00Z", "2024-03-04"];
      for (const order of [two, [...two].reverse()])
        assert.deepEqual(
          daysOf(
            changesIn(
              order.map((start) => medicine("111", start)),
              [at("2024-03-04T11:00:00Z")],
            ),
          ),
          [["2024-03-04?"]],
        );
    });

    it("names those of a medication with only a month or a year, whose averages are not compared", () => {
      const rows = [
        ...before,
        at("2024-02-28"),
        at("2024-03-10"),
        at("2024-06-03"),
        at(undefined),
      ];
      const named = ["undefined?", "2024-03-10?", "2024-06-03"];
      const [change, ...others] = changesIn([medicine("111", "2024-03")], rows);
      assert.deepEqual(others, []);
      assert.deepEqual(daysOf([change!]), [named]);
      assert.equal(change!.medication.date, "2024-03");
      assert.equal(change!.direction, "not enough results");
      assert.deepEqual(
        [change!.before.count, change!.after.count, change!.score],
        [0, 0, 0],
      );
      assert.deepEqual(
        [change!.left.noMedicationDay, change!.left.undated],
        [6, 1],
      );
      assert.equal(change!.rows.left.length, 7);
      assert.deepEqual(
        daysOf(changesIn([medicine("111", "2024")], [at("2023-12-31")])),
        [],
      );
      // Its end too, and a written month where it has no start.
      const [stop] = changesIn([medicine("111", undefined, "2024-03")], rows);
      assert.deepEqual([stop!.key, ...daysOf([stop!])], ["stop:111:NA", named]);
      const written = { ...medicine("111", undefined), written: "2024-03" };
      const [prescribed] = changesIn([written], rows);
      assert.equal(prescribed!.medication.dateIs, "prescription written");
      assert.deepEqual(daysOf([prescribed!]), [named]);
      // Nothing of one with no critical result.
      assert.deepEqual(changesIn([medicine("111", "2024-03")], before), []);
    });

    it("names one after the month one record of the medication gives, though it is placed on the full day of another", () => {
      const records = [
        medicine("111", "2024-03"),
        medicine("111", "2024-06-01"),
      ];
      for (const order of [records, [...records].reverse()]) {
        const [change] = changesIn(order, [at("2024-04-10"), at("2024-07-01")]);
        assert.equal(change!.medication.date, "2024-06-01");
        assert.deepEqual(daysOf([change!]), [["2024-04-10?", "2024-07-01"]]);
      }
    });

    it("keeps within `limit` every critical result where no one finding names them all", () => {
      const found = changesIn(
        [
          medicine("111", "2024-03-04T23:00:00-05:00"),
          medicine("222", "2024-03-05"),
        ],
        [at("2024-03-05T03:00:00Z"), at("2024-03-04T23:30:00-05:00")],
        { limit: 1 },
      );
      assert.deepEqual(daysOf(found), [["2024-03-04"], ["2024-03-05?"]]);
    });

    it("says that another record's critical value is not the one shown, without giving the shown one as critical", () => {
      const [change] = changesIn(started, [
        sodium("2024-04-01", "140", {
          flag: flagged("N"),
          disagreements: [
            "different-result-values",
            "critical-value-not-shown",
          ],
        }),
      ]);
      assert.deepEqual(change!.critical!.results, [
        {
          date: "2024-04-01",
          entry: "urn:na-2024-04-01",
          disagreements: ["critical-value-not-shown"],
        },
      ]);
    });

    it("is never cut by `limit`: each critical result stays in one finding of its test, which says how many more were left out", () => {
      const falls = ["a", "b", "c"].flatMap((test) =>
        series(test, "mg/dL", ...FALL),
      );
      const medicines = [
        medicine("111", "2024-05-15"),
        medicine("222", "2024-03-04"),
        medicine("333", "2024-04-15"),
      ];
      const found = changesIn(medicines, [...falls, ...six], { limit: 2 });
      assert.equal(found.length, 3);
      assert.deepEqual(
        found.map(({ key, critical }) => [
          key,
          critical?.count,
          critical?.findingsLeftOut,
        ])[2],
        ["start:222:NA", 2, 2],
      );
      // Nothing is left out, and nothing said of it, where they all fit.
      const all = changesIn(medicines, [...falls, ...six], { limit: 20 });
      assert.deepEqual(
        all.flatMap(({ critical }) =>
          critical ? [critical.findingsLeftOut] : [],
        ),
        [undefined, undefined, undefined],
      );
    });

    it("gives in its compact form the latest ten, and how many there are", () => {
      const many = Array.from({ length: 12 }, (_, at) =>
        sodium(`2024-04-${String(at + 10)}`, "181", { flag: flagged("HH") }),
      );
      const [change] = changesIn(started, [...before, ...many]);
      const { count, results } = compact(change!).critical!;
      assert.deepEqual(
        [count, results.length, results[0]!.date, results.at(-1)!.date],
        [12, 10, "2024-04-12", "2024-04-21"],
      );
      assert.equal(change!.critical!.results.length, 12);
    });

    it("keeps on a series each flagged part, on its point or, where the whole has no number, in what was left out", () => {
      const part = (flag: string) =>
        (
          pressure("2024-04-01", flag) as unknown as {
            flaggedComponents: object[];
          }
        ).flaggedComponents;
      const { results, left } = labSeriesIn(
        [
          pressure("2024-04-01", flagged("HH")),
          { ...pressure("2024-05-01", flagged("H")), value: "120" } as Row,
        ],
        "BP",
      );
      assert.deepEqual(results[0]!.flaggedComponents, part(flagged("H")));
      assert.deepEqual(left, {
        unparsed: 1,
        undated: 0,
        flaggedComponents: part(flagged("HH")).map((each) => ({
          date: "2024-04-01",
          entry: "urn:bp-2024-04-01",
          ...each,
        })),
      });
      const undated = { ...HIGH, taken: "2024-06" };
      assert.deepEqual(labSeriesIn([undated], "NA").left, {
        unparsed: 0,
        undated: 1,
        flags: [flagged("HH")],
      });
    });
  });

  describe("timelineIn(medications)", () => {
    it("gives what a medication's records leave open beside its status, and nothing where they agree", () => {
      const row = { ...medicine("555", "2024-03-10"), status: "active" };
      const [open, agreed] = timelineIn([
        { ...row, disagreements: ["one-stopped"] },
        { ...row, medication: "Drug 556" },
      ]);
      assert.deepEqual(
        [open!.status, open!.disagreements],
        ["active", ["one-stopped"]],
      );
      assert.ok(!("disagreements" in agreed!));
    });

    const written: Row = {
      ...medicine("333", undefined),
      written: "2024-03-04",
    };
    const taken = medicine("444", "2024-03-10", "2024-06-20");
    let timeline: ReturnType<typeof timelineIn>;

    before(() => {
      timeline = timelineIn([{ ...taken, written: "2024-03-01" }, written]);
    });

    it("returns each medication's start of use and the day its prescription was written as two fields, `started` and `written`", () => {
      assert.deepEqual(
        timeline.map(({ notation, started, written: on }) => [
          notation,
          started,
          on,
        ]),
        [
          ["333", undefined, "2024-03-04"],
          ["444", "2024-03-10", "2024-03-01"],
        ],
      );
    });

    it("orders the medications by start of use, and by the day written where no start is stated", () => {
      const reversed = timelineIn([
        written,
        { ...taken, written: "2024-03-01" },
      ]);
      for (const [what, ordered] of [
        ["given the later one first", timeline],
        ["given the earlier one first", reversed],
      ] as const)
        assert.deepEqual(
          ordered.map(({ notation }) => notation),
          ["333", "444"],
          what,
        );
    });
  });
});

describe("Tools a model reads a pod with · TOOLS", () => {
  describe("changeTools(pod)", () => {
    const medications: Row[] = [
      medicine("111", "2024-03-04"),
      { ...medicine("333", undefined), written: "2024-01-15" },
    ];
    const labs: Row[] = [
      ...series("LDL", "mg/dL", ...FALL),
      lab("LDL", "2024-07-01", "pending"),
      { ...lab("LDL", "2024-03", "150"), taken: "2024-03" },
    ];
    const pod = {
      store: {
        medicationHistory: () => medications,
        labResults: () => labs,
      },
    } as unknown as ChangesPod;
    const tools = changeTools(pod);
    const toolNamed = (name: string) =>
      tools.find((tool) => tool.name === name)!;
    const refused = (name: string, input: unknown, message: RegExp) =>
      assert.rejects(
        toolNamed(name).execute(input),
        (error: unknown) =>
          error instanceof Refusal && message.test(error.message),
        `${name} ${JSON.stringify(input)}`,
      );

    it("returns four tools: `find_changes`, `finding_rows`, `lab_series` and `timeline`", () => {
      assert.deepEqual(
        tools.map(({ name }) => name),
        ["find_changes", "finding_rows", "lab_series", "timeline"],
      );
    });

    it("returns from `find_changes` each lab change in its compact form, with no `rows` and no `medication.entry`", async () => {
      const found = (await toolNamed("find_changes").execute(
        {},
      )) as LabChange[];
      assert.deepEqual(keysOf(found), ["start:111:LDL", "start:333:LDL"]);
      for (const change of found) {
        assert.equal("rows" in change, false, change.key);
        assert.equal("entry" in change.medication, false, change.key);
      }
    });

    it("returns from `finding_rows` the rows behind the lab change a `key` names, those before and those after", async () => {
      const rows = (await toolNamed("finding_rows").execute({
        key: "start:111:LDL",
      })) as LabChange["rows"];
      assert.deepEqual(
        [
          rows.before.map(({ value }) => value),
          rows.after.map(({ value }) => value),
        ],
        [
          ["160", "158", "165"],
          ["100", "98", "96"],
        ],
      );
    });

    it("returns from `lab_series` one test's results by day, oldest first, with those it left out counted", async () => {
      const found = (await toolNamed("lab_series").execute({
        test: "LDL",
      })) as {
        results: { date: string }[];
        left: { unparsed: number; undated: number };
      };
      assert.deepEqual(
        [
          found.results.length,
          found.results[0]!.date,
          found.results.at(-1)!.date,
        ],
        [6, "2024-01-01", "2024-06-01"],
      );
      assert.deepEqual(found.left, { unparsed: 1, undated: 1 });
    });

    it("returns from `timeline` each medication with its start of use and the day its prescription was written", async () => {
      const found = (await toolNamed("timeline").execute({})) as {
        notation: string;
        started?: string;
        written?: string;
      }[];
      assert.deepEqual(
        found.map(({ notation, started, written }) => [
          notation,
          started,
          written,
        ]),
        [
          ["333", undefined, "2024-01-15"],
          ["111", "2024-03-04", undefined],
        ],
      );
    });

    it("throws `Refusal` for input outside a tool's schema: a `limit` of 0 or of 21, no `key`, a property it does not name", async () => {
      await refused("find_changes", { limit: 0 }, /at least 1/);
      await refused("find_changes", { limit: 21 }, /at most 20/);
      await refused("finding_rows", {}, /key is required/);
      await refused("timeline", { extra: true }, /not a property/);
    });

    it("throws `Refusal` for a medication, a test or a `key` the pod does not have", async () => {
      await refused(
        "find_changes",
        { medication: "no such drug" },
        /no medication/,
      );
      await refused("find_changes", { test: "0000-0" }, /no test/);
      await refused("finding_rows", { key: "start:0:0" }, /no finding/);
      await refused("lab_series", { test: "0000-0" }, /no test/);
    });
  });
});
