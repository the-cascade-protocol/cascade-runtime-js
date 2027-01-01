import { PREFIXES } from "./derived.js";

// Results of two or more records a Same joins, whose values and flags agree or not (the vocabulary's C6i): the cases of its
// tests/test_results_that_differ.py, as the files of a pod.

/** One value, as a result or a component states it. */
interface Gives {
  readonly number?: string;
  readonly unit?: string;
  readonly comparator?: string;
  readonly words?: string;
  readonly answer?: string;
  readonly flags?: readonly string[];
  readonly code?: string;
}

/** What one record says: the day of March 2026 it is of, its status and its value, or its components'. */
interface Says extends Gives {
  readonly of: string;
  readonly day: number;
  readonly status?: string;
  readonly parts?: readonly Gives[];
  readonly absent?: true;
  /** Gives a reason in words for having no value, and no code. */
  readonly reason?: true;
}

export interface Case {
  readonly records: readonly Says[];
  /** Joined by the one business identifier and code of one organization (R18). */
  readonly certain?: true;
  /** So joined by the matcher, and not by a person. */
  readonly matched?: true;
  /** The codes of the row's flags, and its words. */
  readonly flags?: readonly string[];
  readonly words?: readonly string[];
}

const old = (gives: Omit<Says, "of" | "day">): Says => ({
  of: "north",
  day: 1,
  ...gives,
});
const newer = (gives: Omit<Says, "of" | "day">): Says => ({
  of: "south",
  day: 5,
  ...gives,
});
const SNOMED = "http://snomed.info/id/";
const pressure = (
  systolic: string,
  diastolic?: string,
  ...flags: string[]
): { readonly parts: readonly Gives[] } => ({
  parts: [
    { number: systolic, unit: "mm[Hg]", code: "8480-6", flags },
    ...(diastolic === undefined
      ? []
      : [{ number: diastolic, unit: "mm[Hg]", code: "8462-4" }]),
  ],
});
const VALUES = "different-result-values";
const UNITS = "different-result-units";
const CRITICAL = "critical-value-not-shown";
const UNSHOWN = "flag-not-shown";

export const CASES: Readonly<Record<string, Case>> = {
  // The five of #1564.
  "a waiting record and a critical one": {
    records: [
      old({ number: "7.1", flags: ["HH"] }),
      newer({ status: "registered" }),
    ],
    flags: ["HH"],
  },
  "a waiting record with a flag of its own": {
    records: [
      old({ number: "7.1" }),
      newer({ status: "registered", flags: ["HH"] }),
    ],
    flags: ["HH"],
  },
  "a dangerous number beside an older one flagged normal": {
    records: [old({ number: "4.1", flags: ["N"] }), newer({ number: "7.1" })],
    words: [VALUES],
  },
  "an ordinary number beside an older one flagged critical": {
    records: [old({ number: "7.1", flags: ["HH"] }), newer({ number: "4.1" })],
    words: [VALUES, CRITICAL],
  },
  "an ordinary number flagged normal beside an older one flagged critical": {
    records: [
      old({ number: "7.1", flags: ["HH"] }),
      newer({ number: "4.1", flags: ["N"] }),
    ],
    flags: ["N"],
    words: [VALUES, CRITICAL],
  },
  // One value.
  "one number written 7.1 and 7.10, in mmol/L and mmol/l": {
    records: [
      old({ number: "7.1", flags: ["H"] }),
      newer({ number: "7.10", unit: "mmol/l" }),
    ],
    flags: ["H"],
  },
  "one answer in words, in two cases": {
    records: [
      old({ words: "POSITIVE", flags: ["A"] }),
      newer({ words: "Positive " }),
    ],
    flags: ["A"],
  },
  "one coded answer": {
    records: [
      old({ answer: `${SNOMED}1`, flags: ["A"] }),
      newer({ answer: `${SNOMED}1` }),
    ],
    flags: ["A"],
  },
  // Two values.
  "one number in two units": {
    records: [
      old({ number: "190", unit: "mg/dL", flags: ["HH"] }),
      newer({ number: "10.5" }),
    ],
    words: [UNITS, CRITICAL],
  },
  "a number and the same with a comparator": {
    records: [
      old({ number: "7.1", comparator: ">", flags: ["H"] }),
      newer({ number: "7.1" }),
    ],
    words: [VALUES],
  },
  "a number and words": {
    records: [
      old({ words: "critical", flags: ["LL"] }),
      newer({ number: "4.1" }),
    ],
    words: [VALUES, CRITICAL],
  },
  "two coded answers of one code system": {
    records: [
      old({ answer: `${SNOMED}1`, flags: ["A"] }),
      newer({ answer: `${SNOMED}2` }),
    ],
    words: [VALUES],
  },
  // What no rule compares.
  "two answers in words": {
    records: [
      old({ words: "Detected", flags: ["A"] }),
      newer({ words: "Not seen" }),
    ],
    words: [UNSHOWN],
  },
  "two answers in words, the older flagged critical": {
    records: [
      old({ words: "Detected", flags: ["AA"] }),
      newer({ words: "Not seen" }),
    ],
    words: [CRITICAL],
  },
  "two answers in words, the older flagged normal": {
    records: [
      old({ words: "Not seen", flags: ["N"] }),
      newer({ words: "Detected" }),
    ],
  },
  "two answers in words, each flagged abnormal": {
    records: [
      old({ words: "Detected", flags: ["A"] }),
      newer({ words: "Seen", flags: ["A"] }),
    ],
    flags: ["A"],
  },
  // One says that it corrects the other.
  "a corrected result of the same identifier": {
    records: [
      old({ number: "7.1", flags: ["HH"] }),
      newer({ number: "4.1", status: "corrected" }),
    ],
    certain: true,
  },
  "a corrected result with no number, of the same identifier": {
    records: [
      old({ number: "7.1", flags: ["HH"] }),
      newer({ status: "corrected" }),
    ],
    certain: true,
  },
  "a corrected result only joined": {
    records: [
      old({ number: "7.1", flags: ["HH"] }),
      newer({ number: "4.1", status: "corrected" }),
    ],
    words: [VALUES, CRITICAL],
  },
  "an older corrected result of the same identifier, flagged critical": {
    records: [
      old({ number: "7.1", flags: ["HH"], status: "corrected" }),
      newer({ number: "4.1", flags: ["N"] }),
    ],
    certain: true,
    flags: ["N"],
    words: [VALUES, CRITICAL],
  },
  // No number is shown.
  "a newer record that the test was called off": {
    records: [
      old({ number: "7.1", flags: ["HH"] }),
      newer({ status: "cancelled" }),
    ],
    words: [CRITICAL],
  },
  "a newer corrected record with no number, only joined": {
    records: [
      old({ number: "5.9", flags: ["H"] }),
      newer({ status: "amended" }),
    ],
    words: [UNSHOWN],
  },
  "a waiting record after one that was corrected with no number": {
    records: [
      old({ number: "7.1", flags: ["HH"] }),
      { of: "east", day: 3, status: "corrected" },
      newer({ status: "registered" }),
    ],
    words: [CRITICAL],
  },
  "an older record that the number was not observed": {
    records: [
      old({ number: "7.1", flags: ["HH"], absent: true }),
      newer({ number: "4.1" }),
    ],
    words: ["says-no"],
  },
  "an older number that was called off": {
    records: [
      old({ number: "7.1", flags: ["HH"], status: "cancelled" }),
      newer({ number: "4.1" }),
    ],
  },
  // A reason in words alone hides no number (C6g).
  "a newer final record with a reason in words alone": {
    records: [old({ number: "7.1", flags: ["HH"] }), newer({ reason: true })],
    flags: ["HH"],
  },
  // Blood pressures.
  "one blood pressure": {
    records: [old(pressure("120", "80")), newer(pressure("120.0", "80"))],
  },
  "two blood pressures, the older flagged critical": {
    records: [old(pressure("210", "80", "HH")), newer(pressure("120", "80"))],
    words: [VALUES, CRITICAL],
  },
  "a blood pressure and its systolic alone": {
    records: [old(pressure("120", "80", "H")), newer(pressure("120"))],
    words: [UNSHOWN],
  },
  "a dangerous blood pressure beside an older one flagged normal as a whole": {
    records: [
      old({ ...pressure("120", "80"), flags: ["N"] }),
      newer(pressure("210", "80")),
    ],
    words: [VALUES],
  },
  "three records, two of one number": {
    records: [
      old({ number: "7.1", flags: ["HH"] }),
      { of: "east", day: 3, number: "4.10", flags: ["N"] },
      newer({ number: "4.1" }),
    ],
    flags: ["N"],
    words: [VALUES, CRITICAL],
  },
};

export const FLAG =
  "https://ns.cascadeprotocol.org/codes/observationinterpretation/";

function stated(node: string, gives: Gives): string {
  const said = [
    ...(gives.flags ?? []).map(
      (flag) => `cascade:resultInterpretationCode <${FLAG}${flag}>`,
    ),
    ...(gives.code === undefined
      ? []
      : [`cascade:testCode <http://loinc.org/rdf/${gives.code}>`]),
    ...(gives.words === undefined
      ? []
      : [
          `cascade:resultValueKind cascade:TextResultValue ; cascade:resultValueText "${gives.words}"`,
        ]),
    ...(gives.answer === undefined
      ? []
      : [
          `cascade:resultValueKind cascade:CodedResultValue ; cascade:resultValueCode <${gives.answer}>`,
        ]),
    ...(gives.number === undefined
      ? []
      : [
          `cascade:resultValueKind cascade:QuantityResultValue ; cascade:resultQuantity ${node}Q`,
        ]),
  ];
  return [
    ...said.map((each) => `${node} ${each} .`),
    ...(gives.number === undefined
      ? []
      : [
          `${node}Q cascade:writtenValue "${gives.number}" ; cascade:decimalValue "${gives.number}"^^xsd:decimal ; cascade:ucumUnit "${gives.unit ?? "mmol/L"}"${gives.comparator === undefined ? "" : ` ; cascade:quantityComparator "${gives.comparator}"`} .`,
        ]),
  ].join("\n");
}

/** The files of a case, each with its path: one of each record, then the Same. `as` keeps the names of two cases apart. */
export function filesOf(
  { records, certain, matched }: Case,
  as = "",
): (readonly [path: string, turtle: string])[] {
  const name = (of: string) => `:${as}${of}`;
  return [
    ...records.map((each) => {
      const [record, version] = [name(each.of), name(`${each.of}V`)];
      return [
        `records/${as}${each.of}.ttl`,
        `${PREFIXES}${record} a cascade:LaboratoryTestResult .
         ${version} prov:specializationOf ${record} ; cascade:patient :subject ; cascade:testName "Potassium" ;
           cascade:workflowStatus "${each.status ?? "final"}" .
         ${each.absent === undefined ? "" : `${version} cascade:statedAbsent true .`}
         ${each.reason === undefined ? "" : `${version} cascade:valueAbsentForReason ${version}Absent . ${version}Absent cascade:absentValueProperty cascade:resultValueKind .`}
         ${stated(version, each)}
         ${(each.parts ?? []).map((part, at) => `${version} cascade:component ${version}-${at} . ${stated(`${version}-${at}`, part)}`).join("\n")}
         ${record}R a cascade:Revision ; cascade:revisionOf ${record} ; cascade:version ${version} ;
           cascade:observedAsOf "2026-03-0${each.day}T00:00:00Z"^^xsd:dateTime ;
           cascade:observedAsOfBasis cascade:ObservedFromRetrieved .`,
      ] as const;
    }),
    [
      `judgments/${as}same.ttl`,
      `${PREFIXES}:subject a cascade:Subject . :person a prov:Person .
       ${name("same")} a cascade:Judgment ; cascade:verdict cascade:Same ;
         ${certain || matched ? "cascade:justification cascade:SameBusinessIdentifierAndTestCodeWithinOneOrganization ;" : ""}
         prov:hadMember ${records.map(({ of }) => name(of)).join(" , ")} ;
         ${matched ? `prov:wasAttributedTo cascade:CascadeMatcher ; cascade:matcherRule cascade:SameBusinessIdentifierAndTestCodeWithinOneOrganizationRule ; prov:wasDerivedFrom ${records.map(({ of }) => `${name(of)}V`).join(" , ")}` : "prov:wasAttributedTo :person"} ; prov:generatedAtTime "2026-04-01T00:00:00Z"^^xsd:dateTime .
       ${matched ? `:assertion a cascade:MatcherJudgmentAssertion ; cascade:assertedJudgment ${name("same")} .` : ""}`,
    ],
  ];
}
