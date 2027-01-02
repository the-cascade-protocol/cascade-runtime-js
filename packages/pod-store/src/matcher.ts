import {
  byCodePoint,
  findingName,
  type Layout,
  type MatcherRule,
  matcherJudgmentAssertionName,
  matcherJudgmentName,
  type NegativeStatement,
  ntriples,
  type Triple,
} from "@cascade-runtime/runtime";
import { counted } from "@cascade-runtime/runtime/probe";
import { Entries } from "./entries.js";
import {
  anyContradict,
  conditionCodes,
  joinsByCode,
  systemOf,
} from "./condition-codes.js";
import { EntryRows } from "./entry-rows.js";
import type { PodStore } from "./index.js";
import {
  type Found,
  TABLE_CRITERIA,
  type TableCriterion,
  TableRows,
} from "./tables.js";
import { categorySaysNo } from "./laboratory.js";
import {
  keepNegatives,
  negativeRecord,
  SAYS_NO,
  statesNegative,
} from "./negatives.js";
import { long, short } from "./terms.js";
import {
  instantOf,
  one,
  type Said,
  sameValue,
  unitsDiffer,
  valueOf,
  valuesDiffer,
} from "./result-comparison.js";
import type { Written } from "./writes.js";

/**
 * Whether the matcher takes the record `name` gives, as SQL (M2): a clinical record of the subject's that has a current
 * version, or a server's record that has a version. A record the run is given or a comparison reaches that is neither
 * is never taken nor compared.
 */
export const takeable = (name: string): string =>
  `(EXISTS (SELECT 1 FROM record JOIN record_kind ON record_kind.class = record.kind
            WHERE record.iri = ${name} AND record_kind.clinical = 1
              AND EXISTS (SELECT 1 FROM current WHERE current.record = ${name})
              AND NOT EXISTS (SELECT 1 FROM not_the_subjects WHERE not_the_subjects.record = ${name}))
    OR EXISTS (SELECT 1 FROM record WHERE record.iri = ${name} AND record.kind = 'cascade:Server'
               AND EXISTS (SELECT 1 FROM version WHERE version.record = ${name})))`;

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const PROV = "http://www.w3.org/ns/prov#";
const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const RDFS = "http://www.w3.org/2000/01/rdf-schema#";
const XSD = "http://www.w3.org/2001/XMLSchema#";
const MATCHER = `${CASCADE}CascadeMatcher`;
const OA = "http://www.w3.org/ns/oa#";
const MEDICATION = `${CASCADE}PrescribedOrReportedMedication`;
const CONDITION = `${CASCADE}ProblemOrDiagnosis`;
/** R23, whose match rests on what every condition that carries the number says, not on the two alone (M27). */
const BY_CONDITION_NUMBER =
  "matcher/same-condition-business-identifier-within-one-organization-key-joined-first.rq";

/** R8, whose match rests on what every condition that carries the code says (M14). */
const BY_CODE_AND_PERIOD = "matcher/same-code-and-period-read-as-ranges.rq";

/** The query a rule's row names, by its path under queries/. */
const queryOf = (rule: MatcherRule): string =>
  rule.query.slice(rule.query.lastIndexOf("matcher/"));

/**
 * Whether a Same of the rule is judged again when a record in it changes (M28): a rule of medications is not, since it
 * compares the spans of use, which move with every prescription written and every stop.
 */
const judgedAgain = (rule: MatcherRule): boolean =>
  rule.finding !== true &&
  !rule.appliesTo.has(MEDICATION) &&
  (queryOf(rule) in CRITERIA || queryOf(rule) in TABLE_CRITERIA);
/** The name a finding's triples are hashed under before it has its own (cascade:FindingNamingRule). */
const THIS_FINDING = "urn:cascade:this-finding";

/** A pair a criterion's lookup found: a taken record and another of its kind sharing a key. */
interface Pair {
  readonly record: string;
  readonly other: string;
  readonly version: string;
  readonly otherVersion: string;
  /** The version of a table whose rows joined the two, for a rule that reads a table. */
  readonly origin?: string;
}

/**
 * A criterion: how a rule's comparison query (the vocabulary's queries/matcher/) is answered from the store. `key` is
 * the code property the batched lookup joins on; `alike` keeps the pairs the comparison keeps beyond sharing the key.
 */
interface Criterion {
  readonly properties: readonly string[];
  /**
   * With `texts`: compares lab results and observations as one kind, less a version whose category says it is no
   * laboratory's: a source that gives no category does not say what kind of result it is.
   */
  readonly results?: true;
  /** Only codes that start with this, for the properties listed here. */
  readonly codeStarts?: Readonly<Record<string, string>>;
  /**
   * What the key is: an IRI (the default), any term compared with its datatype, or a literal typed by anything but
   * xsd:string, as an identifier typed by its system is.
   */
  readonly key?: "iri" | "term" | "typed";
  /**
   * A query of its own for the candidate pairs, in place of a shared code: it reads `temp.matcher_taken` and gives
   * `record`, `other`, `version` and `otherVersion`.
   */
  readonly pairs?: string;
  /** The other record may carry the key under any of the properties, not only the one this record does. */
  readonly acrossProperties?: boolean;
  /**
   * What else a pair shares, by the rule's query, beyond the code: one of the texts given here. A version giving none
   * pairs with nothing. Pairs are then found by code and text together, never by comparing every two of a code.
   */
  readonly texts?: (said: Map<string, Said[]>) => readonly string[];
  /** With `texts`: a code of which no pair is compared, as a number known to be of two illnesses. */
  readonly skips?: (code: Said, derived: Derived) => boolean;
  /** Of two that share `text`: what at least one must be for the rule's query to join them. Two that are not never pair. */
  readonly oneIs?: (said: Map<string, Said[]>, text: string) => boolean;
  readonly alike?: (
    pair: Pair,
    said: (version: string) => Map<string, Said[]>,
    derived: Derived,
  ) => boolean;
}

/** What the SQL that finds pairs asks of a code, by a criterion's `key`. */
const KEY_CLAUSES: Readonly<Record<NonNullable<Criterion["key"]>, string>> = {
  iri: "AND code.datatype = ''",
  term: "",
  typed: "AND code.datatype NOT IN ('', 'xsd:string')",
};

/** What the store has worked out that a comparison reads. */
interface Derived {
  /** A medication record's exposure as days, its end "9999-12-31" when ongoing and its start when neither. */
  readonly exposure: (
    record: string,
  ) => { from: string; to: string } | undefined;
  /** The base URLs a server's record is named by. */
  readonly baseUrls: (record: string) => readonly string[];
  /** The organizations the documents a record's revisions come from name, with those currently the same as them. */
  readonly organizations: (record: string) => ReadonlySet<string>;
  /** The records whose current versions carry a note type, with those versions. */
  readonly notesOfType: (
    type: string,
  ) => readonly { record: string; version: string }[];
  /** Whether two conditions carry the identifier with codes that contradict one another (`contradict`), by R23. */
  readonly ofTwoIllnesses: (identifier: Said) => boolean;
  /** Whether a code joins two conditions that carry it, by what all that do say (`joinsByCode`), by R8. */
  readonly joinedByCode: (
    code: string,
    version: string,
    otherVersion: string,
  ) => boolean;
  /** The notes of a type whose text, as R19 reads it, has this end (`grownEnds`). */
  readonly notesByEnd: (
    type: string,
    end: string,
  ) => readonly { record: string; version: string }[];
}

/** A URL's host, its scheme, path and port left off (R14). */
function host(url: string): string {
  return (`${url.split("://")[1] ?? ""}/`.split("/")[0] ?? "").replace(
    /:[0-9]*$/,
    "",
  );
}

/** A result's time as R18 compares it: a moment, a local time as written, a day alone, or none. */
function moment(said: Map<string, Said[]>): string | undefined {
  const time = one(said, "cascade:resultClinicallyRelevantTime");
  if (time === undefined) return undefined;
  if (time.datatype !== "xsd:dateTime") return `day ${time.object}`;
  const zoned = /(Z|[+-]\d\d:\d\d)$/.test(time.object);
  if (!zoned) return `local ${time.object}`;
  const at = Date.parse(time.object);
  return Number.isNaN(at) ? `written ${time.object}` : String(at);
}

/** Two medications whose exposure periods share a day (M15). */
function exposuresOverlap({ record, other }: Pair, derived: Derived): boolean {
  const [a, b] = [derived.exposure(record), derived.exposure(other)];
  return a !== undefined && b !== undefined && a.from <= b.to && b.from <= a.to;
}

// A comparison reads a version's date as the vocabulary's queries/derivations/records.rq gives it as cascade:displayDate:
// a condition's onset, a vaccination's occurrence time, else the time it is planned for.

/** The days a date covers, as FHIR search reads one: a year or a month as its first and last day, else its day. */
function days({ object, datatype }: Said): [string, string] {
  if (datatype === "xsd:gYear")
    return [`${object.slice(0, 4)}-01-01`, `${object.slice(0, 4)}-12-31`];
  if (datatype === "xsd:gYearMonth")
    return [`${object.slice(0, 7)}-01`, `${object.slice(0, 7)}-31`];
  return [object.slice(0, 10), object.slice(0, 10)];
}

/** Whether a condition is a concern: one that says so, and not that it is a problem or a diagnosis (M14). */
function isConcern(said: Map<string, Said[]>): boolean {
  const categories = (said.get("cascade:conditionCategory") ?? []).map(
    ({ object }) => object,
  );
  return (
    categories.includes("health-concern") &&
    !categories.includes("problem-list-item") &&
    !categories.includes("encounter-diagnosis")
  );
}

/** What a condition is called: in lower case, each run of spaces as one, and the punctuation that closes it left off (R23). */
const conditionNames = (said: Map<string, Said[]>): readonly string[] =>
  (said.get("cascade:conditionName") ?? [])
    .map(({ object }) =>
      object
        .toLowerCase()
        .replaceAll(/^[ \t\r\n]+|[ \t\r\n.,:;]+$/g, "")
        .replaceAll(/[ \t\r\n]+/g, " "),
    )
    .filter((name) => name !== "");

/**
 * What two conditions of one number that R23 joins share, one at least: a name or a code system, each with whether the
 * condition is a concern, which the two are both or neither.
 */
const numberedTexts = (said: Map<string, Said[]>): readonly string[] => {
  const concern = isConcern(said) ? "concern" : "condition";
  return [
    ...new Set([
      ...conditionNames(said).map((name) => `${concern} name ${name}`),
      ...conditionCodes(said).map(
        (code) => `${concern} system ${systemOf(code)}`,
      ),
    ]),
  ];
};

/** Two conditions of a number that is not of two illnesses are of one (R23): they have one name, or codes of one system. */
function oneIllness(
  mine: Map<string, Said[]>,
  theirs: Map<string, Said[]>,
): boolean {
  const others = conditionNames(theirs);
  const systems = conditionCodes(theirs).map(systemOf);
  return (
    conditionNames(mine).some((name) => others.includes(name)) ||
    conditionCodes(mine).some((code) => systems.includes(systemOf(code)))
  );
}

/** A condition's period and whether it is a concern (M14, M23); none without an onset. */
function period(
  said: Map<string, Said[]>,
): { from: string; to: string; concern: boolean } | undefined {
  const onset = one(said, "cascade:onsetDate");
  if (onset === undefined) return undefined;
  const [from, onsetTo] = days(onset);
  const end = one(said, "cascade:abatementDate");
  const endTo =
    end !== undefined &&
    ["xsd:date", "xsd:dateTime", "xsd:gYearMonth", "xsd:gYear"].includes(
      end.datatype,
    )
      ? days(end)[1]
      : "";
  const status = one(said, "cascade:clinicalStatus")?.object ?? "";
  const to =
    endTo >= from && endTo !== ""
      ? endTo
      : ["active", "recurrence", "relapse"].includes(status)
        ? "9999-12-31"
        : onsetTo;
  return { from, to, concern: isConcern(said) };
}

/** A date two records compare as one event: a day, or a time written to the second (not padded). */
function exactDate(said: Map<string, Said[]>): Said | undefined {
  const date =
    one(said, "cascade:vaccinationOccurrenceTime") ??
    one(said, "cascade:plannedTime");
  if (
    date === undefined ||
    !["xsd:date", "xsd:dateTime"].includes(date.datatype)
  )
    return undefined;
  return said.has("cascade:paddedDateTime") ? undefined : date;
}

/** Whether a version's categories say it is no laboratory's. */
const noLaboratory = (said: Map<string, Said[]>): boolean =>
  categorySaysNo(said.get("cascade:observationCategory") ?? []);

/** What two results of one code share, beyond it, by R6, R16 and R17: the instant. */
const instants = (said: Map<string, Said[]>): readonly string[] => {
  const at = resultTime(said)?.instant;
  return at === undefined ? [] : [at];
};

/** What two results of one code share, beyond it, by R7: the day as written. */
const daysOf = (said: Map<string, Said[]>): readonly string[] => {
  const day = resultTime(said)?.day;
  return day === undefined ? [] : [day];
};

/** Two results of one code at one instant, as R6, R16 and R17 compare them. */
function oneInstant(
  said: (subject: string) => Map<string, Said[]>,
  version: string,
  otherVersion: string,
): boolean {
  const [a, b] = [resultTime(said(version)), resultTime(said(otherVersion))];
  return a?.instant !== undefined && a.instant === b?.instant;
}

/** A result's time: as an instant (a time to the second, compared as a moment when zoned), or as a day alone. */
function resultTime(
  said: Map<string, Said[]>,
): { instant?: string; day?: string; dayAlone: boolean } | undefined {
  const time = one(said, "cascade:resultClinicallyRelevantTime");
  if (time === undefined) return undefined;
  const padded = said.has("cascade:paddedDateTime");
  if (time.datatype === "xsd:date")
    return { day: time.object.slice(0, 10), dayAlone: true };
  if (time.datatype !== "xsd:dateTime") return undefined;
  return {
    ...(padded ? {} : { instant: instantOf(time.object) }),
    day: time.object.slice(0, 10),
    dayAlone: padded,
  };
}

/** A narrative text as trimmed lines: runs of spaces, tabs and returns one space, each line trimmed, blank lines dropped. */
function trimmedLines(text: string): string {
  return text
    .replaceAll(/[ \t\r]+/g, " ")
    .replaceAll(/ ?\n[ \n]*/g, "\n")
    .replaceAll(/^[ \n]+|[ \n]+$/g, "");
}

/** A note's type as the note rules read it: its LOINC code, or a code of another system when it has no LOINC code. */
function noteTypes(said: Map<string, Said[]>): string[] {
  const loinc = (said.get("cascade:noteOrDocumentTypeCode") ?? []).map(
    ({ object }) => object,
  );
  const others = (said.get("cascade:noteOrDocumentTypeCodeInOtherSystem") ?? [])
    .filter(({ datatype }) => datatype === "" || loinc.length === 0)
    .map(({ object }) => object);
  return [...loinc, ...others];
}

/** What a version's statements read as, worked out once for each version a run reads. */
function once<T>(
  read: (said: Map<string, Said[]>) => T,
): (said: Map<string, Said[]>) => T {
  const kept = new WeakMap<Map<string, Said[]>, { value: T }>();
  return (said) => {
    let found = kept.get(said);
    if (found === undefined) {
      found = { value: read(said) };
      kept.set(said, found);
    }
    return found.value;
  };
}

/** A note's text, its lines joined by a space, when it is long enough to compare (200 characters). */
const noteText = once((said): string | undefined => {
  const written = said.get("cascade:narrativeText")?.[0]?.object;
  if (written === undefined) return undefined;
  const text = trimmedLines(written).replaceAll("\n", " ");
  return text.length >= 200 ? text : undefined;
});

/** A note as R19 reads it: its text as trimmed lines when it holds 200 characters, when it was written and indexed. */
interface Grown {
  readonly text: string;
  readonly written: Said | undefined;
  readonly indexed: Said | undefined;
}

const grown = once((said): Grown | undefined => {
  const written = said.get("cascade:narrativeText")?.[0]?.object;
  if (written === undefined) return undefined;
  const text = trimmedLines(written);
  return text.length >= 200
    ? {
        text,
        written: one(said, "cascade:noteOrDocumentDate"),
        indexed: one(said, "cascade:noteOrDocumentIndexedDate"),
      }
    : undefined;
});

/**
 * The ends R19's query finds a pair by: a text's first and its last 200 characters. A note grown at one end shares the
 * other with the note it grew from, and one grown after its header shares its header or its rows when either holds 200.
 */
const grownEnds = once((said): string[] => {
  const text = grown(said)?.text;
  return text === undefined
    ? []
    : [
        `start ${Array.from(text.slice(0, 400)).slice(0, 200).join("")}`,
        `end ${Array.from(text.slice(-400)).slice(-200).join("")}`,
      ];
});

/**
 * Whether `longer` grew from `shorter` (R19): it begins or ends with the shorter's lines whole, or begins with the
 * shorter's first lines, at most 20, and ends with the rest of them, whole lines between.
 */
function grewFrom(longer: string, shorter: string): boolean {
  if (longer.length <= shorter.length) return false;
  const line = "\n";
  if (longer.startsWith(shorter + line) || longer.endsWith(line + shorter))
    return true;
  // Grown after a header, the longer one begins with the shorter's first line and ends with its last.
  const first = shorter.indexOf(line);
  if (
    first === -1 ||
    !longer.startsWith(shorter.slice(0, first + 1)) ||
    !longer.endsWith(shorter.slice(shorter.lastIndexOf(line)))
  )
    return false;
  for (
    let header = 1, end = first;
    header <= 20 && end !== -1;
    header++, end = shorter.indexOf(line, end + 1)
  )
    if (
      longer.startsWith(shorter.slice(0, end + 1)) &&
      longer.endsWith(shorter.slice(end))
    )
      return true;
  return false;
}

/** Whether a date is no earlier than another, by instant when both are comparable times, else by day. */
function noEarlier(later: Said, earlier: Said): boolean {
  const zoned = (date: Said) => /(Z|[+-]\d\d:\d\d)$/.test(date.object);
  if (
    later.datatype === "xsd:dateTime" &&
    earlier.datatype === "xsd:dateTime" &&
    zoned(later) === zoned(earlier)
  ) {
    const at = (date: Said) =>
      Date.parse(zoned(date) ? date.object : `${date.object}Z`);
    const [a, b] = [at(later), at(earlier)];
    if (!Number.isNaN(a) && !Number.isNaN(b)) return a >= b;
  }
  if (later.datatype === "xsd:date" && earlier.datatype === "xsd:date")
    return later.object >= earlier.object;
  return later.object.slice(0, 10) >= earlier.object.slice(0, 10);
}

/**
 * Whether a note is dated no earlier than another: when the two were written, else, unless both state that, when they
 * were indexed, never one against the other. A note that states neither is held to no date.
 */
function datedNoEarlier(longer: Grown, shorter: Grown): boolean {
  if (longer.written !== undefined && shorter.written !== undefined)
    return noEarlier(longer.written, shorter.written);
  if (longer.indexed !== undefined && shorter.indexed !== undefined)
    return noEarlier(longer.indexed, shorter.indexed);
  return [longer, shorter].some(
    ({ written, indexed }) => written === undefined && indexed === undefined,
  );
}

/**
 * Whether like with like shows the third note of a chain dated earlier than another: written with written, or else
 * indexed with indexed, to the year or month where that is all the third states. One that cannot be compared so is not.
 */
function shownEarlier(third: Grown, note: Grown): boolean {
  const [a, b] =
    third.written !== undefined && note.written !== undefined
      ? [third.written, note.written]
      : [third.indexed, note.indexed];
  if (a === undefined || b === undefined) return false;
  const length = a.object.length;
  return !noEarlier(
    a,
    length < 10 ? { ...b, object: b.object.slice(0, length) } : b,
  );
}

/** Two of R19's notes, `longer` grown from `shorter` and dated no earlier. */
const grownInto = (longer: Grown, shorter: Grown): boolean =>
  grewFrom(longer.text, shorter.text) && datedNoEarlier(longer, shorter);

/** Whether two records' documents name one organization, or two currently the same (R18, R19). */
function oneOrganization(derived: Derived, a: string, b: string): boolean {
  const ours = derived.organizations(a);
  return [...derived.organizations(b)].some((organization) =>
    ours.has(organization),
  );
}

/** No code, RxNorm or NDC, that two medications share (R10), or no NDC (R11). */
const share = (
  said: (version: string) => Map<string, Said[]>,
  { version, otherVersion }: Pair,
  properties: readonly string[],
): boolean => {
  const codes = new Set(
    properties.flatMap((property) =>
      (said(version).get(property) ?? []).map(({ object }) => object),
    ),
  );
  return properties.some((property) =>
    (said(otherVersion).get(property) ?? []).some(({ object }) =>
      codes.has(object),
    ),
  );
};

/** Whether a version names a record by a property. */
const names = (
  said: Map<string, Said[]>,
  property: string,
  record: string,
): boolean =>
  (said.get(property) ?? []).some(({ object }) => object === record);

/** What a rule that reads a table compares beyond the key its rows give, by the query its row names. */
const TABLE_ALIKE: Readonly<Record<string, NonNullable<Criterion["alike"]>>> = {
  "matcher/same-vaccine-group-and-day-or-exact-time-key-joined-first.rq": (
    { version, otherVersion },
    said,
  ) => {
    const [a, b] = [exactDate(said(version)), exactDate(said(otherVersion))];
    return (
      a !== undefined &&
      b !== undefined &&
      a.object === b.object &&
      a.datatype === b.datatype
    );
  },
  "matcher/same-brand-generic-and-overlapping-exposure-periods.rq": (
    pair,
    said,
    derived,
  ) =>
    !share(said, pair, ["cascade:rxNormCode", "cascade:ndcCode"]) &&
    exposuresOverlap(pair, derived),
  "matcher/same-product-code-in-current-tables-and-overlapping-exposure-periods.rq":
    (pair, said, derived) =>
      !share(said, pair, ["cascade:ndcCode"]) &&
      exposuresOverlap(pair, derived),
  // Either names the other as its prior prescription; a pair whose periods share a day is R11's or R5's (M25).
  "matcher/same-product-code-in-current-tables-and-prior-prescription.rq": (
    pair,
    said,
    derived,
  ) =>
    (names(said(pair.version), "cascade:priorPrescription", pair.other) ||
      names(
        said(pair.otherVersion),
        "cascade:priorPrescription",
        pair.record,
      )) &&
    !exposuresOverlap(pair, derived),
  "matcher/same-variation-through-current-tables-key-joined-first.rq": (
    pair,
    said,
  ) => !share(said, pair, ["cascade:clinvarVariationId"]),
};

/** The comparisons answered here, by the query a rule's row names. A rule whose query is not here is not run. */
const CRITERIA: Readonly<Record<string, Criterion>> = {
  "matcher/same-self-asserted-base-url-and-authorization-endpoint-on-one-host.rq":
    {
      properties: [],
      pairs: `SELECT DISTINCT taken.record, theirs.record AS other, mine.iri AS version, theirs.iri AS otherVersion
        FROM temp.matcher_taken taken
        JOIN record ON record.iri = taken.record AND record.kind = 'cascade:Server'
        JOIN version mine ON mine.record = taken.record
        JOIN other client ON client.subject = mine.iri AND client.predicate = 'cascade:connectClientId'
        JOIN other base ON base.subject = mine.iri AND base.predicate = 'cascade:selfAssertedBaseUrl'
        JOIN other endpoint ON endpoint.subject = mine.iri AND endpoint.predicate = 'cascade:authorizationEndpoint'
        JOIN other theirClient ON theirClient.predicate = client.predicate AND theirClient.object = client.object
                               AND theirClient.datatype = client.datatype AND theirClient.subject <> mine.iri
        JOIN version theirs ON theirs.iri = theirClient.subject AND theirs.record <> taken.record
        JOIN record them ON them.iri = theirs.record AND them.kind = 'cascade:Server'
        JOIN other theirBase ON theirBase.subject = theirs.iri AND theirBase.predicate = base.predicate
                             AND theirBase.object = base.object AND theirBase.datatype = base.datatype
        JOIN other theirEndpoint ON theirEndpoint.subject = theirs.iri AND theirEndpoint.predicate = endpoint.predicate
                                 AND theirEndpoint.object = endpoint.object AND theirEndpoint.datatype = endpoint.datatype
`,
      alike: ({ record, other }, _said, derived) => {
        const hosts = new Set(derived.baseUrls(record).map(host));
        return derived.baseUrls(other).some((url) => hosts.has(host(url)));
      },
    },
  "matcher/same-business-identifier-and-test-code-within-one-organization-bound-per-side.rq":
    {
      properties: ["dct:identifier"],
      results: true,
      key: "typed",
      // The test code with the time, and the test code alone, which joins only where one of the two has no time.
      texts: (said) => {
        const at = moment(said);
        return (said.get("cascade:testCode") ?? []).flatMap(({ object }) =>
          at === undefined ? [object] : [object, `${object} ${at}`],
        );
      },
      oneIs: (said, text) => text.includes(" ") || moment(said) === undefined,
      alike: ({ record, other, version, otherVersion }, said, derived) => {
        const [mine, theirs] = [said(version), said(otherVersion)];
        const codes = (mine.get("cascade:testCode") ?? []).map(
          ({ object }) => object,
        );
        if (
          !(theirs.get("cascade:testCode") ?? []).some(({ object }) =>
            codes.includes(object),
          )
        )
          return false;
        const [a, b] = [moment(mine), moment(theirs)];
        if (a !== undefined && b !== undefined && a !== b) return false;
        const ours = derived.organizations(record);
        return [...derived.organizations(other)].some((organization) =>
          ours.has(organization),
        );
      },
    },
  "matcher/same-condition-business-identifier-within-one-organization-key-joined-first.rq":
    {
      properties: ["dct:identifier"],
      key: "typed",
      texts: numberedTexts,
      skips: (identifier, derived) => derived.ofTwoIllnesses(identifier),
      alike: ({ record, other, version, otherVersion }, said, derived) => {
        const [mine, theirs] = [said(version), said(otherVersion)];
        if (isConcern(mine) !== isConcern(theirs) || !oneIllness(mine, theirs))
          return false;
        const identifiers = (theirs.get("dct:identifier") ?? []).filter(
          ({ datatype }) => datatype !== "" && datatype !== "xsd:string",
        );
        return (
          (mine.get("dct:identifier") ?? []).some(
            (identifier) =>
              identifiers.some(
                ({ object, datatype }) =>
                  object === identifier.object &&
                  datatype === identifier.datatype,
              ) && !derived.ofTwoIllnesses(identifier),
          ) && oneOrganization(derived, record, other)
        );
      },
    },
  "matcher/same-variation-key-joined-first.rq": {
    properties: ["cascade:clinvarVariationId"],
    key: "term",
  },
  "matcher/same-note-or-document-master-identifier.rq": {
    properties: ["cascade:noteOrDocumentMasterIdentifier"],
    key: "typed",
  },
  "matcher/same-note-type-and-text-grown-within-one-organization.rq": {
    properties: [
      "cascade:noteOrDocumentTypeCode",
      "cascade:noteOrDocumentTypeCodeInOtherSystem",
    ],
    key: "term",
    acrossProperties: true,
    texts: grownEnds,
    alike: ({ record, other, version, otherVersion }, said, derived) => {
      const [mine, theirs] = [said(version), said(otherVersion)];
      const types = noteTypes(mine);
      if (!noteTypes(theirs).some((type) => types.includes(type))) return false;
      const [a, b] = [grown(mine), grown(theirs)];
      if (a === undefined || b === undefined) return false;
      const [longer, shorter, shorterRecord] =
        a.text.length > b.text.length ? [a, b, other] : [b, a, record];
      if (!grownInto(longer, shorter)) return false;
      if (!oneOrganization(derived, record, other)) return false;
      // Growth is a chain: another note of the type, of the shorter one's organization, grown from the shorter one,
      // that neither holds the longer one nor is held by it, is a second visit from one template, and joins neither.
      // The query finds that note as it finds a pair, by an end it shares with the shorter one.
      const ends = grownEnds(shorter === a ? mine : theirs);
      return !types.some((type) =>
        ends.some((end) =>
          derived.notesByEnd(type, end).some((witness) => {
            const seen = grown(said(witness.version));
            return (
              seen !== undefined &&
              seen.text !== longer.text &&
              grewFrom(seen.text, shorter.text) &&
              !shownEarlier(seen, shorter) &&
              !grewFrom(longer.text, seen.text) &&
              !grewFrom(seen.text, longer.text) &&
              oneOrganization(derived, witness.record, shorterRecord)
            );
          }),
        ),
      );
    },
  },
  "matcher/same-note-type-and-text.rq": {
    properties: [
      "cascade:noteOrDocumentTypeCode",
      "cascade:noteOrDocumentTypeCodeInOtherSystem",
    ],
    key: "term",
    acrossProperties: true,
    texts: (said) => {
      const text = noteText(said);
      return text === undefined ? [] : [text];
    },
    alike: ({ version, otherVersion }, said) => {
      const [mine, theirs] = [said(version), said(otherVersion)];
      const shared = noteTypes(mine).some((type) =>
        noteTypes(theirs).includes(type),
      );
      const text = noteText(mine);
      return shared && text !== undefined && text === noteText(theirs);
    },
  },
  "matcher/same-ndc-code-and-overlapping-exposure-periods.rq": {
    properties: ["cascade:ndcCode"],
    alike: (pair, _said, derived) => exposuresOverlap(pair, derived),
  },
  "matcher/same-code-key-joined-first.rq": {
    properties: [
      "cascade:allergenCode",
      "cascade:conditionCode",
      "cascade:procedureCode",
    ],
    codeStarts: {
      "cascade:conditionCode": "http://snomed.info/id/",
      "cascade:procedureCode": "http://snomed.info/id/",
    },
  },
  [BY_CODE_AND_PERIOD]: {
    properties: ["cascade:conditionCode"],
    alike: ({ version, otherVersion }, said, derived) => {
      const [mine, theirs] = [said(version), said(otherVersion)];
      const [a, b] = [period(mine), period(theirs)];
      if (
        a === undefined ||
        b === undefined ||
        a.concern !== b.concern ||
        a.from > b.to ||
        b.from > a.to
      )
        return false;
      const codes = theirs.get("cascade:conditionCode") ?? [];
      return (mine.get("cascade:conditionCode") ?? []).some(
        ({ object }) =>
          codes.some((code) => code.object === object) &&
          derived.joinedByCode(object, version, otherVersion),
      );
    },
  },
  "matcher/same-code-instant-to-the-second-value-and-unit-others-by-code-and-instant.rq":
    {
      properties: ["cascade:testCode"],
      results: true,
      texts: instants,
      alike: ({ version, otherVersion }, said) => {
        const [a, b] = [
          resultTime(said(version)),
          resultTime(said(otherVersion)),
        ];
        return (
          a?.instant !== undefined &&
          a.instant === b?.instant &&
          sameValue(valueOf(said, version), valueOf(said, otherVersion))
        );
      },
    },
  "matcher/same-code-instant-to-the-second-different-values-others-by-code-and-instant.rq":
    {
      properties: ["cascade:testCode"],
      results: true,
      texts: instants,
      alike: ({ version, otherVersion }, said) =>
        oneInstant(said, version, otherVersion) &&
        valuesDiffer(said, version, otherVersion),
    },
  "matcher/same-code-instant-to-the-second-different-units-others-by-code-and-instant.rq":
    {
      properties: ["cascade:testCode"],
      results: true,
      texts: instants,
      alike: ({ version, otherVersion }, said) =>
        oneInstant(said, version, otherVersion) &&
        unitsDiffer(valueOf(said, version), valueOf(said, otherVersion)),
    },
  "matcher/same-code-day-or-padded-time-value-and-unit-others-by-code-and-day.rq":
    {
      properties: ["cascade:testCode"],
      results: true,
      texts: daysOf,
      oneIs: (said) => resultTime(said)?.dayAlone === true,
      alike: ({ version, otherVersion }, said) => {
        const [a, b] = [
          resultTime(said(version)),
          resultTime(said(otherVersion)),
        ];
        return (
          a?.day !== undefined &&
          a.day === b?.day &&
          (a.dayAlone || b.dayAlone) &&
          sameValue(valueOf(said, version), valueOf(said, otherVersion))
        );
      },
    },
  "matcher/same-code-and-day-or-exact-time-key-joined-first.rq": {
    properties: ["cascade:vaccineCode"],
    alike: ({ version, otherVersion }, said) => {
      const [a, b] = [exactDate(said(version)), exactDate(said(otherVersion))];
      return (
        a !== undefined &&
        b !== undefined &&
        a.object === b.object &&
        a.datatype === b.datatype
      );
    },
  },
};

/**
 * The matcher over the store (the vocabulary's runtime/matcher.feature). For the records a step took, in order of
 * arrival then name (M3), each rule's comparison finds the other records of the kind that match: one query for every
 * record at once, joining a temporary table of the taken records to the codes of every current version by an index on
 * (property, code), then the comparison's other conditions on those candidate pairs alone. A record that matched
 * anything gets one matcher judgment per rule: a Same of the record and the least it matched of each entry (M5),
 * attributed to the matcher, using the members' current versions, asserted under the rule list's version. Entries are
 * worked out again after each, so a later record sees what an earlier one joined. The matcher reads no person's Same
 * or Different (M6), save through the entries.
 *
 * A rule that reads a table joins by each version's rows (src/tables.ts) and files a judgment per version, citing it
 * (M13); a run files only from the current version of each series, here the one no version revises.
 *
 * Not yet here: the recheck (M7); a reference version's description (M8); the version a pod names, or a story's
 * default, as a table's current version (M10); R19, a note grown within one organization.
 */
/** What one run of the matcher has read from the store, so that it reads each once. */
class RunMemo {
  /** Whether a record is negative (M26). */
  readonly negative = new Map<string, boolean>();
  readonly arrival = new Map<string, string>();
  readonly members = new Map<string, readonly string[]>();
  readonly sames = new Map<string, readonly string[]>();
  readonly touched = new Set<string>();
  /** The files the run wrote, by path, not yet loaded. */
  readonly pending = new Map<string, Triple[]>();
  /** `record other` for each taken record and each a counting Different names with it. */
  readonly different = new Set<string>();
  /** Whether two records are currently different, by `a b` in code point order. */
  readonly apart = new Map<string, boolean>();
}

export class PodMatcher {
  readonly #entries;
  readonly #entryRows;
  readonly #taken;
  readonly #said;
  readonly #held;
  readonly #exposure;
  readonly #organizations;
  readonly #anyVersion;
  readonly #rows;
  readonly #arrived;
  readonly #samesOf;
  readonly #membersOf;
  readonly #different;
  readonly #personsDifferent;
  readonly #anyPersonsDifferent;
  readonly #entryMates;
  readonly #baseUrls;
  readonly #current;
  readonly #putNear;
  readonly #notesOfType;
  readonly #conditionsNumbered;
  readonly #conditionsCoded;
  readonly #nearSames;
  readonly #nearArrivals;
  readonly #takeable;
  readonly #negative;
  readonly #apart;
  readonly #prune;
  readonly #matcherMade;
  readonly #samesOfTaken;
  readonly #samesByNumber;
  readonly #samesByCode;
  readonly #codesOfTaken;
  readonly #codesOfTwo;
  readonly #versionsCoded;
  readonly #currentCoded;
  readonly #everySame;
  readonly #isUnmet;
  readonly #entryOf;
  readonly #standingMates;
  readonly #numbersOfTaken;
  readonly #personJoined;
  readonly #saysNo;
  readonly #madeOfNo;
  readonly #samesOfNo;
  readonly #samesOfYes;
  readonly #yesVersion;
  /** What `judgeAgain` last found, and the store's loads it found it at, so that a run does not ask the same again. */
  #judged:
    | { loads: number; records: ReadonlySet<string>; unmet: Set<string> }
    | undefined;
  /** What one run has looked up, kept for the run: a later record sees the Sames an earlier one filed (M5). */
  #run = new RunMemo();

  constructor(
    readonly store: PodStore,
    readonly layout: Layout,
    readonly ruleList: {
      readonly version: string;
      readonly rules: readonly MatcherRule[];
      /** The vocabulary's cascade:NegativeStatements, which M26 reads; kept in the store for the reads that count. */
      readonly negatives?: readonly NegativeStatement[];
    },
    /** The index of the tables the run reads (their references.ttl), whose descriptions a run writes the pod (M8). */
    readonly tables?: { readonly index: readonly Triple[] },
  ) {
    const { db } = store;
    this.#entries = new Entries(db);
    this.#entryRows = new EntryRows(db);
    db.exec(
      "CREATE TEMP TABLE IF NOT EXISTS matcher_taken (record TEXT PRIMARY KEY) WITHOUT ROWID",
    );
    this.#taken = db.prepare(
      `SELECT taken.record,
              (SELECT min(generated_at_instant) FROM revision WHERE revision.record = taken.record) AS arrived
       FROM matcher_taken taken CROSS JOIN record ON record.iri = taken.record
       JOIN record_kind ON record_kind.class = record.kind
       WHERE (record_kind.clinical = 1 AND EXISTS (SELECT 1 FROM current WHERE current.record = taken.record))
          OR (record.kind = 'cascade:Server' AND EXISTS (SELECT 1 FROM version WHERE version.record = taken.record))`,
    );
    this.#takeable = db.prepare(
      `WITH asked (name) AS (SELECT ?) SELECT ${takeable("asked.name")} AS yes FROM asked`,
    );
    if (
      ruleList.negatives !== undefined &&
      keepNegatives(db, ruleList.negatives)
    ) {
      new Entries(db).workOutAll();
      new EntryRows(db).workOutAll();
    }
    this.#negative = db.prepare(
      `WITH asked (name) AS (SELECT ?) SELECT ${negativeRecord("asked.name")} AS yes FROM asked`,
    );
    // Two records are currently different when a counting Different names both, unless no person made it and a
    // person's counting Same names both (the vocabulary's queries/derivations/different-pairs.rq); and so are two
    // conditions of a Same no person made, while one says no and the other does not. It is asked of two members of a Same.
    const personsSame = `EXISTS (
            SELECT 1 FROM judgment_member one
            JOIN counting_judgment same ON same.iri = one.judgment AND same.verdict = 'cascade:Same'
            JOIN judgment_member two ON two.judgment = same.iri AND two.member = pair.b
            WHERE one.member = pair.a
              AND EXISTS (SELECT 1 FROM is_a WHERE is_a.subject = same.attributed_to AND is_a.class = 'prov:Person'))`;
    this.#apart = db.prepare(
      `WITH pair (a, b) AS (SELECT ?, ?)
       SELECT 1 FROM pair JOIN record ON record.iri = pair.a AND record.kind = 'cascade:ProblemOrDiagnosis'
       WHERE ${negativeRecord("pair.a")} <> ${negativeRecord("pair.b")} AND NOT ${personsSame}
       UNION ALL
       SELECT 1 FROM pair
       JOIN judgment_member mine ON mine.member = pair.a
       JOIN counting_judgment different ON different.iri = mine.judgment
         AND different.verdict IN ('cascade:Different', 'cascade:Separate')
       JOIN judgment_member theirs ON theirs.judgment = different.iri AND theirs.member = pair.b
       WHERE (different.verdict = 'cascade:Different' OR different.from_member IN (pair.a, pair.b))
         AND (EXISTS (SELECT 1 FROM is_a WHERE is_a.subject = different.attributed_to AND is_a.class = 'prov:Person')
          OR NOT ${personsSame})
       LIMIT 1`,
    );
    this.#prune = db.prepare(
      `DELETE FROM temp.matcher_taken WHERE NOT ${takeable("matcher_taken.record")}`,
    );
    this.#said = db.prepare(
      "SELECT predicate, object, datatype FROM other WHERE subject = ?",
    );
    this.#held = db.prepare("SELECT 1 FROM file WHERE path = ?");
    const organization = (name: string) =>
      `(EXISTS (SELECT 1 FROM record WHERE iri = ${name} AND kind = 'cascade:Organization')
        OR EXISTS (SELECT 1 FROM is_a WHERE subject = ${name} AND class = 'cascade:Organization'))`;
    this.#organizations = db.prepare(
      `WITH RECURSIVE named (organization) AS (
         SELECT DISTINCT attributed.agent FROM revision
         JOIN revision_document read ON read.revision = revision.iri
         JOIN document_attributed_to attributed ON attributed.document = read.document
         WHERE revision.record = ? AND ${organization("attributed.agent")}
         UNION
         SELECT other.member FROM named
         JOIN judgment_member member ON member.member = named.organization
         JOIN counting_judgment judgment ON judgment.iri = member.judgment AND judgment.verdict = 'cascade:Same'
         JOIN judgment_member other ON other.judgment = judgment.iri
         WHERE ${organization("other.member")})
       SELECT organization FROM named`,
    );
    // A server's version, for a server no revision has a current version of: the least named.
    this.#anyVersion = db.prepare(
      "SELECT iri FROM version WHERE record = ? ORDER BY iri LIMIT 1",
    );
    this.#rows = new TableRows(db);
    this.#arrived = db.prepare(
      "SELECT min(generated_at_instant) AS arrived FROM revision WHERE record = ?",
    );
    this.#samesOf = db.prepare(
      `SELECT DISTINCT judgment.iri FROM judgment_member member
       JOIN counting_judgment judgment ON judgment.iri = member.judgment AND judgment.verdict = 'cascade:Same'
       WHERE member.member = ?`,
    );
    this.#membersOf = db.prepare(
      "SELECT member FROM judgment_member WHERE judgment = ?",
    );
    // Every taken record and what a counting Different names with it, in one query for the run: a run files only Sames.
    this.#different = db.prepare(
      `SELECT DISTINCT mine.member AS record, theirs.member AS other
       FROM temp.matcher_taken taken
       JOIN judgment_member mine ON mine.member = taken.record
       JOIN judgment ON judgment.iri = mine.judgment
         AND judgment.verdict IN ('cascade:Different', 'cascade:Separate')
       JOIN counting_judgment counting ON counting.iri = judgment.iri
       JOIN judgment_member theirs ON theirs.judgment = judgment.iri AND theirs.member <> mine.member
       WHERE judgment.verdict = 'cascade:Different' OR judgment.from_member IN (mine.member, theirs.member)`,
    );
    this.#personsDifferent = db.prepare(
      `SELECT DISTINCT theirs.member FROM judgment_member mine
       CROSS JOIN persons_judgment judgment ON judgment.iri = mine.judgment
         AND judgment.verdict IN ('cascade:Different', 'cascade:Separate')
       CROSS JOIN counting_judgment counting ON counting.iri = judgment.iri
       CROSS JOIN judgment_member theirs ON theirs.judgment = judgment.iri AND theirs.member <> mine.member
       WHERE mine.member = ? AND (judgment.verdict = 'cascade:Different' OR judgment.from_member IN (mine.member, theirs.member))`,
    );
    this.#anyPersonsDifferent = db.prepare(
      "SELECT 1 FROM persons_judgment WHERE verdict IN ('cascade:Different', 'cascade:Separate') LIMIT 1",
    );
    this.#entryMates = db.prepare(
      `SELECT mate.record FROM entry_member member CROSS JOIN entry_member mate ON mate.entry = member.entry
       WHERE member.record = ?`,
    );
    this.#baseUrls = db.prepare(
      "SELECT base_url FROM record_base_url WHERE record = ?",
    );
    this.#exposure = db.prepare(
      "SELECT exposure_start, exposure_end, ongoing FROM medication WHERE record = ? AND exposure_start IS NOT NULL",
    );
    this.#current = db.prepare("SELECT version FROM current WHERE record = ?");
    this.#conditionsNumbered = db.prepare(
      `SELECT DISTINCT current.record, current.version FROM other
       CROSS JOIN current ON current.version = other.subject
       CROSS JOIN record ON record.iri = current.record AND record.kind = 'cascade:ProblemOrDiagnosis'
       WHERE other.predicate = 'dct:identifier' AND other.object = ? AND other.datatype = ?`,
    );
    this.#conditionsCoded = db.prepare(
      `SELECT current.record FROM other INDEXED BY other_value
       CROSS JOIN current ON current.version = other.subject
       CROSS JOIN record ON record.iri = current.record AND record.kind = 'cascade:ProblemOrDiagnosis'
       WHERE other.predicate = 'cascade:conditionCode' AND other.object = ?`,
    );
    this.#notesOfType = db.prepare(
      `SELECT DISTINCT current.record, current.version FROM other
       JOIN current ON current.version = other.subject
       WHERE other.predicate IN ('cascade:noteOrDocumentTypeCode', 'cascade:noteOrDocumentTypeCodeInOtherSystem')
         AND other.object = ?`,
    );
    db.exec(
      "CREATE TEMP TABLE IF NOT EXISTS matcher_near (record TEXT PRIMARY KEY) WITHOUT ROWID",
    );
    this.#putNear = db.prepare(
      "INSERT OR IGNORE INTO temp.matcher_near (record) VALUES (?)",
    );
    // For the records near a run, in one query each: the counting Sames naming them with all their members, and when
    // each record (theirs and those members) first arrived.
    this.#nearSames = db.prepare(
      `SELECT DISTINCT judgment.iri AS same, near.record, other.member FROM temp.matcher_near near
       CROSS JOIN judgment_member member ON member.member = near.record
       CROSS JOIN counting_judgment judgment ON judgment.iri = member.judgment AND judgment.verdict = 'cascade:Same'
       CROSS JOIN judgment_member other ON other.judgment = judgment.iri`,
    );
    // What M28 asks. Each query goes from the records taken out by the indexes (CROSS JOIN keeps the order).
    const same = (from: string) =>
      `SELECT DISTINCT same.iri, same.matcher_rule AS rule,
              EXISTS (SELECT 1 FROM judgment_member held CROSS JOIN current ON current.record = held.member
                      WHERE held.judgment = same.iri
                        AND NOT EXISTS (SELECT 1 FROM judgment_derived_from made
                                        WHERE made.judgment = same.iri AND made.source = current.version)) AS changed
       FROM ${from} same.verdict = 'cascade:Same' AND same.attributed_to = 'cascade:CascadeMatcher'`;
    this.#matcherMade = db.prepare("SELECT 1 FROM matcher_assertion LIMIT 1");
    this.#everySame = db.prepare(same("judgment same WHERE"));
    this.#samesOfTaken = db.prepare(
      same(`temp.matcher_taken taken
       CROSS JOIN judgment_member member ON member.member = taken.record
       CROSS JOIN judgment same ON same.iri = member.judgment AND`),
    );
    // A number any version of a taken condition carries: one it carries no longer may be of one illness now.
    const numbers = `SELECT DISTINCT number.object, number.datatype FROM temp.matcher_taken taken
       CROSS JOIN record ON record.iri = taken.record AND record.kind = 'cascade:ProblemOrDiagnosis'
       CROSS JOIN version ON version.record = taken.record
       CROSS JOIN other number INDEXED BY other_subject ON number.subject = version.iri
         AND number.predicate = 'dct:identifier' AND number.datatype NOT IN ('', 'xsd:string')`;
    this.#numbersOfTaken = db.prepare(numbers);
    this.#samesByNumber = db.prepare(
      same(`(${numbers}) number
       CROSS JOIN other carried INDEXED BY other_value ON carried.predicate = 'dct:identifier'
         AND carried.object = number.object AND carried.datatype = number.datatype
       CROSS JOIN version ON version.iri = carried.subject
       CROSS JOIN judgment_member member ON member.member = version.record
       CROSS JOIN judgment same ON same.iri = member.judgment AND same.matcher_rule = ? AND`),
    );
    // Of a code, what M28 asks of a number: each that a version of a taken condition carries, and the Sames over it.
    this.#codesOfTaken = db.prepare(
      `SELECT DISTINCT code.object FROM temp.matcher_taken taken
       CROSS JOIN record ON record.iri = taken.record AND record.kind = 'cascade:ProblemOrDiagnosis'
       CROSS JOIN version ON version.record = taken.record
       CROSS JOIN other code INDEXED BY other_subject ON code.subject = version.iri
         AND code.predicate = 'cascade:conditionCode'`,
    );
    this.#codesOfTwo = db.prepare(
      `SELECT object FROM other INDEXED BY other_value WHERE predicate = 'cascade:conditionCode'
       GROUP BY object HAVING count(*) > 1`,
    );
    // Of a code, the versions that carry another beside it: one that does not contradicts none that carries the code.
    const coded = `SELECT carried.subject AS version FROM other carried INDEXED BY other_value
       WHERE carried.predicate = 'cascade:conditionCode' AND carried.object = ?
         AND EXISTS (SELECT 1 FROM other beside INDEXED BY other_subject WHERE beside.subject = carried.subject
                     AND beside.predicate IN ('cascade:conditionCode', 'cascade:conditionCodeInOtherSystem')
                     AND beside.object <> carried.object)`;
    this.#versionsCoded = db.prepare(coded);
    this.#currentCoded = db.prepare(
      `${coded} AND EXISTS (SELECT 1 FROM current WHERE current.version = carried.subject)`,
    );
    this.#samesByCode = db.prepare(
      same(`other carried INDEXED BY other_value
       CROSS JOIN version ON carried.predicate = 'cascade:conditionCode' AND carried.object = ?
         AND version.iri = carried.subject
       CROSS JOIN judgment_member member ON member.member = version.record
       CROSS JOIN judgment same ON same.iri = member.judgment AND same.matcher_rule = ? AND`),
    );
    this.#isUnmet = db.prepare(
      "SELECT 1 FROM matcher_unmet WHERE judgment = ?",
    );
    this.#entryOf = db.prepare(
      "SELECT entry FROM entry_member WHERE record = ?",
    );
    // What any Same nothing took back names with a record, whether or not it counts now.
    this.#standingMates = db.prepare(
      `SELECT DISTINCT other.member FROM judgment_member member
       CROSS JOIN judgment ON judgment.iri = member.judgment AND judgment.verdict = 'cascade:Same'
         AND NOT EXISTS (SELECT 1 FROM taken_back WHERE taken_back.judgment = judgment.iri)
       CROSS JOIN judgment_member other ON other.judgment = judgment.iri
       WHERE member.member = ?`,
    );
    this.#personJoined = db.prepare(
      `SELECT 1 FROM entry_member mate
       CROSS JOIN judgment_member member ON member.member = mate.record
       CROSS JOIN persons_judgment judgment ON judgment.iri = member.judgment AND judgment.verdict = 'cascade:Same'
       WHERE mate.entry = ? LIMIT 1`,
    );
    this.#saysNo = db.prepare(
      `WITH asked (name) AS (SELECT ?) SELECT ${negativeRecord("asked.name", SAYS_NO)} AS yes FROM asked`,
    );
    // Whether a Same was made from a version that is negative.
    this.#madeOfNo = db.prepare(
      `SELECT 1 FROM judgment_derived_from made
       CROSS JOIN version ON version.iri = made.source
       CROSS JOIN record ON record.iri = version.record
       WHERE made.judgment = ? AND ${statesNegative("version.iri", "record.kind")} LIMIT 1`,
    );
    // The counting Sames made from a version that is negative, from the versions that are, which are few.
    this.#samesOfNo = db.prepare(
      `WITH stated (property, value, kind) AS (
         SELECT property, value, kind FROM negative_statement WHERE value <> ''
         UNION ALL SELECT property, '1', kind FROM negative_statement WHERE value = 'true'),
       said (version, kind) AS (
         SELECT other.subject, stated.kind FROM stated
         CROSS JOIN other INDEXED BY other_value ON other.predicate = stated.property AND other.object = stated.value
         UNION ALL SELECT other.subject, negative.kind FROM negative_statement negative
         CROSS JOIN other INDEXED BY other_value ON other.predicate = negative.property
         WHERE negative.value = '')
       SELECT DISTINCT same.iri FROM said
       CROSS JOIN version ON version.iri = said.version
       CROSS JOIN record ON record.iri = version.record AND said.kind IN ('', record.kind)
       CROSS JOIN judgment_member member ON member.member = record.iri
       CROSS JOIN judgment_derived_from made ON made.judgment = member.judgment AND made.source = version.iri
       CROSS JOIN counting_judgment same ON same.iri = member.judgment AND same.verdict = 'cascade:Same'
         AND same.attributed_to = 'cascade:CascadeMatcher'`,
    );
    // The Sames a matcher made of a record while every member said yes, whether or not they count now.
    const ofYes = `judgment.verdict = 'cascade:Same' AND judgment.attributed_to = 'cascade:CascadeMatcher'
         AND NOT EXISTS (SELECT 1 FROM taken_back WHERE taken_back.judgment = judgment.iri)
         AND NOT EXISTS (
           SELECT 1 FROM judgment_derived_from made
           CROSS JOIN version ON version.iri = made.source
           CROSS JOIN record ON record.iri = version.record
           WHERE made.judgment = judgment.iri AND ${statesNegative("version.iri", "record.kind")})`;
    this.#samesOfYes = db.prepare(
      `SELECT judgment.iri FROM judgment_member member
       CROSS JOIN judgment ON judgment.iri = member.judgment AND ${ofYes}
       WHERE member.member = ?`,
    );
    this.#yesVersion = db.prepare(
      `SELECT min(version.iri) AS version FROM judgment_member member
       CROSS JOIN judgment ON judgment.iri = member.judgment AND ${ofYes}
       CROSS JOIN judgment_derived_from made ON made.judgment = judgment.iri
       CROSS JOIN version ON version.iri = made.source AND version.record = member.member
       WHERE member.member = ?`,
    );
    this.#nearArrivals = db.prepare(
      `SELECT near.record, min(revision.generated_at_instant) AS arrived FROM temp.matcher_near near
       LEFT JOIN revision ON revision.record = near.record GROUP BY near.record`,
    );
  }

  /**
   * The entries of every record a filed or stale judgment names, worked out once for the run, not once a judgment: their
   * members, and the rows of every entry whose members changed.
   */
  #workOutEntries(): void {
    if (this.#run.touched.size === 0) return;
    this.#entryRows.workOut(this.#entries.workOut(this.#run.touched).entries);
  }

  /**
   * M28: which matcher Sames hold no longer, worked out again for those a change of the records named can reach, or for
   * every one, given none: those that name one of them, those of R23 over a number one of them carries or carried, and
   * those of R8 over a code of two illnesses that one of them carries or carried. A Same is asked of its rule only when a
   * member has another version than the Same was made from, or it is one of the last two; it holds while the rule gives one of its members with each of the others, and it hides no record that says yes
   * (`#hidesAYes`). Gives the records of every Same whose standing changed, whose entries the caller works out again, and those of every one of these that does not hold.
   */
  judgeAgain(records?: Iterable<string>): {
    readonly moved: ReadonlySet<string>;
    readonly unmet: ReadonlySet<string>;
  } {
    const moved = new Set<string>();
    const unmet = new Set<string>();
    const named = new Set([...(records ?? [])].map(short));
    // A step that touched no record, as the act of an import, leaves what was judged before it as it was.
    if (records !== undefined && named.size === 0) {
      if (this.#judged !== undefined) this.#judged.loads = this.store.loads;
      return { moved, unmet };
    }
    this.#judged = { loads: this.store.loads, records: named, unmet };
    if (this.#matcherMade.get() === undefined) return { moved, unmet };
    const { db } = this.store;
    this.#rows.forget();
    const rules = new Map(
      this.ruleList.rules.map((rule) => [short(rule.term), rule]),
    );
    const byNumber = this.ruleList.rules.find(
      (rule) => queryOf(rule) === BY_CONDITION_NUMBER,
    );
    if (records !== undefined) this.#take(named, false);
    const byCode = this.ruleList.rules.find(
      (rule) => queryOf(rule) === BY_CODE_AND_PERIOD,
    );
    const overCodes =
      byCode === undefined
        ? []
        : this.#codesOfTwoIllnesses(records === undefined).flatMap((code) =>
            this.#samesByCode.all(code, short(byCode.term)),
          );
    const mayEnd = new Set(overCodes.map((row) => String(row["iri"])));
    const asked =
      records === undefined
        ? this.#everySame.all()
        : [
            ...this.#samesOfTaken.all(),
            ...(byNumber === undefined
              ? []
              : this.#samesByNumber.all(short(byNumber.term))),
            ...overCodes,
          ];
    const holds = new Map<string, boolean>();
    const toAsk = new Map<MatcherRule, Map<string, string[]>>();
    for (const row of asked) {
      const iri = String(row["iri"]);
      const rule = rules.get(String(row["rule"]));
      holds.set(iri, true);
      if (
        rule === undefined ||
        !judgedAgain(rule) ||
        (row["changed"] !== 1 && rule !== byNumber && !mayEnd.has(iri))
      )
        continue;
      const sames = toAsk.get(rule) ?? new Map<string, string[]>();
      sames.set(iri, this.#membersIn(iri));
      toAsk.set(rule, sames);
    }
    for (const [rule, sames] of toAsk) {
      this.#take([...sames.values()].flat(), false);
      const given = this.#matching(rule, false, undefined, false);
      const now = [...given].flatMap(([record, byOrigin]) =>
        [...byOrigin]
          .filter(([origin]) => origin === "" || this.#rows.current(origin))
          .map(([, others]) => [record, new Set(others)] as const),
      );
      const centres = new Map<string, ReadonlySet<string>[]>();
      for (const [record, others] of now)
        centres.set(record, [...(centres.get(record) ?? []), others]);
      for (const [iri, members] of sames)
        holds.set(
          iri,
          members.some(
            (member) =>
              (centres.get(member) ?? []).some((others) =>
                members.every((other) => other === member || others.has(other)),
              ),
            // The lens keeps a condition that says no apart from those of its Same that do not (M26), which stay joined.
          ) &&
            (rule.appliesTo.has(CONDITION) || !this.#hidesAYes(iri, members)),
        );
    }
    db.transaction(() => {
      for (const [iri, held] of holds) {
        const before = this.#isUnmet.get(iri) === undefined;
        if (!held) for (const member of this.#membersIn(iri)) unmet.add(member);
        if (before === held) continue;
        db.prepare(
          held
            ? "DELETE FROM matcher_unmet WHERE judgment = ?"
            : "INSERT INTO matcher_unmet (judgment) VALUES (?)",
        ).run(iri);
        for (const member of this.#membersIn(iri)) moved.add(member);
      }
    });
    return { moved, unmet };
  }

  /**
   * Whether a Same joins a record that says yes with one that does not, and may not (M28). It may when all its records said
   * yes as it was made and those that do not now say no, which the entry is marked with and the review asks about (`says-no`).
   */
  #hidesAYes(judgment: string, members: readonly string[]): boolean {
    const not = members.filter(
      (member) => this.#negative.get(member)?.["yes"] === 1,
    );
    return (
      not.length > 0 &&
      not.length < members.length &&
      (not.some((member) => this.#saysNo.get(member)?.["yes"] !== 1) ||
        this.#madeOfNo.get(judgment) !== undefined)
    );
  }

  /** The records that Sames made while all their members said yes joined with one, directly or through others (M28). */
  #joinedAsYes(record: string): ReadonlySet<string> {
    const joined = new Set([record]);
    const asked = new Set<string>();
    for (const at of joined)
      for (const row of this.#samesOfYes.all(at)) {
        const iri = String(row["iri"]);
        if (asked.has(iri)) continue;
        asked.add(iri);
        for (const member of this.#membersIn(iri)) joined.add(member);
      }
    return joined;
  }

  #membersIn(judgment: string): string[] {
    return this.#membersOf.all(judgment).map((row) => String(row["member"]));
  }

  /**
   * What a run compares again beside the records that changed (M28): every record joined, directly or through others, with
   * one of a Same that holds no longer, since a join through it may be all that held two others together; and the
   * conditions of a number a changed one carries or carried that is of one illness now, or of a code over which it
   * contradicts, or contradicted, another. Those already one entry need
   * no comparing with each other, so of each such group the largest entry is left out: one record of a pair that may join
   * is always taken.
   */
  #reachedBy(
    changed: Iterable<string>,
    unmet: ReadonlySet<string>,
  ): Set<string> {
    const taken = new Set(changed);
    const reached = new Set<string>();
    const reach = (records: Iterable<string>): void => {
      const byEntry = new Map<string, string[]>();
      for (const record of records) {
        if (taken.has(record)) continue;
        const entry = this.#entryNow(record) ?? record;
        const together = byEntry.get(entry);
        if (together === undefined) byEntry.set(entry, [record]);
        else together.push(record);
      }
      const [, ...others] = [...byEntry.values()].sort(
        (a, b) => b.length - a.length,
      );
      for (const record of others.flat()) reached.add(record);
    };
    const seen = new Set<string>();
    for (const start of unmet) {
      if (seen.has(start)) continue;
      const group = [start];
      seen.add(start);
      for (const at of group)
        for (const row of this.#standingMates.all(at)) {
          const mate = String(row["member"]);
          if (seen.has(mate)) continue;
          seen.add(mate);
          group.push(mate);
        }
      reach(group);
    }
    this.#take(taken, false);
    const said = this.#reader();
    for (const row of this.#numbersOfTaken.all()) {
      const number = {
        object: String(row["object"]),
        datatype: String(row["datatype"]),
      };
      if (this.#ofTwoIllnesses(number, said)) continue;
      reach(
        new Set(
          this.#conditionsNumbered
            .all(number.object, number.datatype)
            .map((each) => String(each["record"])),
        ),
      );
    }
    for (const code of this.#codesOfTwoIllnesses(false))
      reach(
        new Set(
          this.#conditionsCoded.all(code).map((each) => String(each["record"])),
        ),
      );
    return reached;
  }

  /**
   * The codes, of every condition or of those taken, that two conditions carry or carried in versions that contradict one
   * another: what such a code joins (M14) may be other than it was, and what any other code joins is not.
   */
  #codesOfTwoIllnesses(every: boolean): string[] {
    const said = this.#reader();
    return (every ? this.#codesOfTwo : this.#codesOfTaken)
      .all()
      .map((row) => String(row["object"]))
      .filter((code) =>
        anyContradict(
          this.#versionsCoded
            .all(code)
            .map((row) => said(String(row["version"]))),
        ),
      );
  }

  #entryNow(record: string): string | undefined {
    const row = this.#entryOf.get(record);
    return row === undefined ? undefined : String(row["entry"]);
  }

  /** What a version states, by property, read once each. */
  #reader(): (version: string) => Map<string, Said[]> {
    const cache = new Map<string, Map<string, Said[]>>();
    return (version) => {
      let kept = cache.get(version);
      if (kept === undefined) {
        kept = new Map();
        for (const row of this.#said.all(version) as unknown as {
          predicate: string;
          object: string;
          datatype: string;
        }[]) {
          const list = kept.get(row.predicate) ?? [];
          list.push({ object: row.object, datatype: row.datatype });
          kept.set(row.predicate, list);
        }
        cache.set(version, kept);
      }
      return kept;
    };
  }

  /** Whether two conditions carry the number with codes that contradict one another (R23). */
  #ofTwoIllnesses(
    number: Said,
    said: (version: string) => Map<string, Said[]>,
  ): boolean {
    return anyContradict(
      this.#conditionsNumbered
        .all(number.object, number.datatype)
        .map((row) => said(String(row["version"]))),
    );
  }

  /**
   * Runs every rule on the records named and returns the files it wrote, which the caller puts in the pod. Those of
   * `changed` are records an earlier run took, that say something else now (M28): they are compared again, with what
   * `#reachedBy` adds to them, and of two records that were both compared before, only two that are not one entry now.
   */
  async run(
    records: Iterable<string>,
    /** Whether the run files the pair the rule joins; every pair, given none. */
    files: (
      rule: MatcherRule,
      record: string,
      other: string,
      origin: string,
    ) => boolean = () => true,
    changed: Iterable<string> = [],
  ): Promise<Written[]> {
    // What an earlier run of this matcher read is not what the store holds now.
    this.#run = new RunMemo();
    this.#rows.forget();
    const first = new Set([...records].map(short));
    const since = [...changed].map(short);
    const judged = this.#judged;
    let unmet = judged?.unmet;
    // The import's own take judged these, and nothing was written since.
    if (
      unmet === undefined ||
      judged?.loads !== this.store.loads ||
      ![...first, ...since].every((record) => judged.records.has(record))
    ) {
      const again = this.judgeAgain([...first, ...since]);
      unmet = new Set(again.unmet);
      for (const record of again.moved) this.#run.touched.add(record);
      this.#workOutEntries();
      this.#run = new RunMemo();
    }
    const again = this.#reachedBy(since, unmet);
    for (const record of since) again.add(record);
    for (const record of first) again.delete(record);
    const entryOf = new Map<string, string | undefined>();
    const entryNow = (record: string) => {
      if (!entryOf.has(record)) entryOf.set(record, this.#entryNow(record));
      return entryOf.get(record);
    };
    const persons = new Map<string, boolean>();
    const samesOfNo = new Map<string, string[]>();
    if (again.size > 0)
      for (const row of this.#samesOfNo.all()) {
        const iri = String(row["iri"]);
        samesOfNo.set(iri, this.#membersIn(iri));
      }
    const joinedAsNo = new Set([...samesOfNo.values()].flat());
    /** Whether two records that now say yes are joined only by what was made while they did not, which ends once one says no. */
    const onlyAsNo = (rule: MatcherRule, a: string, b: string): boolean => {
      if (
        rule.appliesTo.has(CONDITION) ||
        !joinedAsNo.has(a) ||
        !joinedAsNo.has(b) ||
        this.#negative.get(a)?.["yes"] === 1
      )
        return false;
      const both = this.#samesOf
        .all(a)
        .map((row) => String(row["iri"]))
        .filter((iri) =>
          (samesOfNo.get(iri) ?? this.#membersIn(iri)).includes(b),
        );
      return both.length > 0 && both.every((iri) => samesOfNo.has(iri));
    };
    /** Whether two records compared before are one entry now, and not one a person had a part in. */
    const settled = (rule: MatcherRule, a: string, b: string): boolean => {
      if (first.has(a) || first.has(b)) return false;
      const entry = entryNow(a);
      if (entry === undefined || entry !== entryNow(b)) return false;
      if (rule.finding === true) return true;
      if (onlyAsNo(rule, a, b)) return false;
      let person = persons.get(entry);
      if (person === undefined) {
        person = this.#personJoined.get(entry) !== undefined;
        persons.set(entry, person);
      }
      return !person;
    };
    this.#take([...first, ...again]);
    const taken = (
      this.#taken.all() as unknown as {
        record: string;
        arrived: string | null;
      }[]
    ).sort(
      (a, b) =>
        byCodePoint(a.arrived ?? "", b.arrived ?? "") ||
        byCodePoint(long(a.record), long(b.record)),
    );
    const matched = new Map<string, Map<string, Map<string, string[]>>>();
    for (const rule of this.ruleList.rules)
      for (const [record, byOrigin] of this.#matching(rule, true, settled)) {
        const byRule = matched.get(record) ?? new Map();
        byRule.set(rule.term, byOrigin);
        matched.set(record, byRule);
      }
    const written: Written[] = [];
    this.#run = new RunMemo();
    this.#rows.forget();
    for (const row of this.#different.all())
      this.#run.different.add(
        `${String(row["record"])} ${String(row["other"])}`,
      );
    this.#readNear(
      taken.map(({ record }) => record),
      matched,
    );
    const parted = this.#anyPersonsDifferent.get() !== undefined;
    /** What is one entry as the run goes, and what a person judged different from a record of it. */
    const groups = new Map<
      string,
      { readonly records: string[]; readonly apart: Set<string> }
    >();
    const group = (record: string) => {
      let found = groups.get(record);
      if (found === undefined) {
        const mates = this.#entryMates
          .all(record)
          .map((row) => String(row["record"]));
        found = {
          records: mates.length === 0 ? [record] : mates,
          apart: new Set(),
        };
        for (const each of found.records) {
          for (const row of this.#personsDifferent.all(each))
            found.apart.add(String(row["member"]));
          groups.set(each, found);
        }
      }
      return found;
    };
    const conflict = (a: string, b: string): boolean =>
      group(a).apart.size > 0 &&
      group(b).records.some((each) => group(a).apart.has(each));
    /** The others but those a changed record would bring into one entry with one a person judged different from them (M28). */
    const leavingApart = (record: string, others: string[]): string[] =>
      !parted
        ? others
        : others.filter(
            (other) =>
              first.has(record) ||
              first.has(other) ||
              !(
                conflict(record, other) ||
                others.some((each) => conflict(each, other))
              ),
          );
    const together = (records: readonly string[]): void => {
      if (!parted) return;
      const [into, ...rest] = [...new Set(records.map(group))];
      for (const each of rest) {
        for (const record of each.records) {
          into!.records.push(record);
          groups.set(record, into!);
        }
        for (const record of each.apart) into!.apart.add(record);
      }
    };
    // A record is compared with the run's records taken before it, then added to them for the next (M3), and with
    // every other record the matcher takes.
    const place = new Map(taken.map(({ record }, at) => [record, at]));
    for (const [at, { record }] of taken.entries())
      for (const rule of this.ruleList.rules)
        for (const [origin, all] of matched.get(record)?.get(rule.term) ?? []) {
          const met = all.filter(
            (other) =>
              (place.get(other) ?? -1) < at &&
              files(rule, record, other, origin),
          );
          const others =
            rule.finding === true ? met : leavingApart(record, met);
          if (others.length === 0) continue;
          // A table's rows join only from its current version (M10).
          if (origin !== "" && !this.#rows.current(origin)) continue;
          if (rule.finding === true)
            for (const other of others)
              written.push(...(await this.#finding(record, other, rule)));
          else {
            written.push(...(await this.#file(record, rule, others, origin)));
            together([record, ...others]);
          }
        }
    this.#flush();
    this.#workOutEntries();
    this.#run = new RunMemo();
    // After every judgment, so a run stopped between them finishes when run again (W1); a run that matched nothing
    // files nothing but its act, and describes nothing (M1, M8).
    if (matched.size > 0) written.push(...this.#describe());
    this.#flush();
    return written;
  }

  /**
   * A recheck (M7): each matcher Same the pod counts is filed again, under the current versions, when it used a table
   * version the tables revise whose current version does not join its members, or when the current rule list's row
   * for its rule carries a query hash no rule list version it is asserted under carries; and the rule is run again for
   * its latest-arriving member when a Different has split its star. A Same whose rule the current rule list lacks, or
   * whose rule reads a table and used no version of that table's kind, is left as it is.
   *
   * With `file` false nothing is filed or written: only the everyday lens's M7 check is worked out again, as a store
   * filled from the pod's files needs before it counts the matcher's Sames.
   */
  async recheck(file = true, noLongerReached = file): Promise<Written[]> {
    const { db } = this.store;
    // The lens's check is worked out again from every Same the pod would count without it.
    const staleBefore = new Set(
      db
        .prepare("SELECT judgment FROM matcher_stale")
        .all()
        .map((row) => String(row["judgment"])),
    );
    db.exec("DELETE FROM matcher_stale");
    const { moved } = this.judgeAgain();
    // One that holds no longer (M28) is asked too: what it says of the tables stands when its members change back.
    const sames = db
      .prepare(
        `SELECT judgment.iri, judgment.matcher_rule AS rule FROM judgment
         WHERE judgment.attributed_to = 'cascade:CascadeMatcher' AND judgment.verdict = 'cascade:Same'
           AND (EXISTS (SELECT 1 FROM counting_judgment counting WHERE counting.iri = judgment.iri)
                OR (EXISTS (SELECT 1 FROM matcher_unmet WHERE matcher_unmet.judgment = judgment.iri)
                    AND NOT EXISTS (SELECT 1 FROM taken_back WHERE taken_back.judgment = judgment.iri)))
         ORDER BY judgment.iri`,
      )
      .all()
      .map((row) => ({ iri: String(row["iri"]), rule: String(row["rule"]) }));
    const used = db.prepare(
      "SELECT source FROM judgment_derived_from WHERE judgment = ?",
    );
    const ofReferenceSeries = db.prepare(
      `SELECT 1 FROM version JOIN is_a ON is_a.subject = version.record AND is_a.class = 'cascade:ReferenceSeries'
       WHERE version.iri = ?`,
    );
    const versionsOf = db.prepare("SELECT iri FROM version WHERE record = ?");
    const hashes = db.prepare(
      `SELECT DISTINCT hash.object AS hash FROM matcher_assertion assertion
       JOIN other row ON row.predicate = 'cascade:rowOfRuleListVersion' AND row.object = assertion.rule_list_version
       JOIN other rule ON rule.subject = row.subject AND rule.predicate = 'cascade:matcherRule' AND rule.object = ?
       JOIN other hash ON hash.subject = row.subject AND hash.predicate = 'cascade:queryHash'
       WHERE assertion.judgment = ?
         AND NOT EXISTS (SELECT 1 FROM activity_invalidated WHERE thing = assertion.iri)`,
    );
    const assertedUnder = db.prepare(
      `SELECT 1 FROM matcher_assertion assertion WHERE assertion.judgment = ? AND assertion.rule_list_version = ?
         AND NOT EXISTS (SELECT 1 FROM activity_invalidated WHERE thing = assertion.iri)`,
    );
    const entryOf = db.prepare(
      "SELECT entry FROM entry_member WHERE record = ?",
    );
    this.#rows.forget();
    this.#run = new RunMemo();
    for (const record of moved) this.#run.touched.add(record);
    const written: Written[] = [];
    /** Each Same's members, and whether the lens finds it stale but for its query hash, read after filing. */
    const judged: {
      iri: string;
      members: string[];
      stale: boolean;
      rule?: string;
      hash?: string;
    }[] = [];
    const runsItsQuery = (iri: string, rule: string, hash: string): boolean =>
      assertedUnder.get(iri, short(this.ruleList.version)) !== undefined ||
      hashes.all(rule, iri).some((row) => String(row["hash"]) === hash);
    for (const same of sames) {
      const rule = this.ruleList.rules.find(
        (each) => short(each.term) === same.rule,
      );
      if (rule === undefined) {
        // The current rule list has no row for its rule: it counts no longer, and is not filed again.
        judged.push({ iri: same.iri, members: [], stale: true });
        continue;
      }
      const query = rule.query.slice(rule.query.lastIndexOf("matcher/"));
      const table = TABLE_CRITERIA[query];
      const kindVersions = new Set(
        table === undefined ? [] : this.#rows.origins(table.table),
      );
      // Every version of a reference series it used, of its rule's table kind or not: a revised one stops it counting
      // unless the series' current version joins its members.
      const origins = used
        .all(same.iri)
        .map((row) => String(row["source"]))
        .filter((source) => ofReferenceSeries.get(source) !== undefined);
      const revisedSeries = origins
        .filter((origin) => !this.#rows.current(origin))
        .map((origin) => this.#rows.series(origin));
      // One whose rule reads a table and that used no version of that table's kind is not filed again.
      const refiled =
        table === undefined ||
        origins.some((origin) => kindVersions.has(origin));
      const members = this.#membersOf
        .all(same.iri)
        .map((row) => String(row["member"]));
      // Asserted under the current rule list itself, its rule runs the query it ran.
      const queryChanged = !runsItsQuery(same.iri, same.rule, short(rule.hash));
      const asked = { iri: same.iri, rule: same.rule, hash: short(rule.hash) };
      const revised = revisedSeries.length > 0;
      if (!refiled && !revised) {
        judged.push({ ...asked, members, stale: false });
        continue;
      }
      // Not filing, only a revised table needs the rule asked; the query hash is read after.
      if (!file && !revised) {
        judged.push({ ...asked, members, stale: false });
        continue;
      }
      // What the rule matches each member with now, among the members, at a current version.
      this.#take(members);
      for (const row of this.#different.all())
        this.#run.different.add(
          `${String(row["record"])} ${String(row["other"])}`,
        );
      const now = new Map<string, Map<string, string[]>>();
      for (const [record, byOrigin] of this.#matching(rule))
        for (const [origin, others] of byOrigin) {
          if (origin !== "" && !this.#rows.current(origin)) continue;
          const among = others.filter((other) => members.includes(other));
          if (among.length === 0) continue;
          const mine = now.get(record) ?? new Map<string, string[]>();
          mine.set(origin, among);
          now.set(record, mine);
        }
      const arrival = (record: string) =>
        String(this.#arrived.get(record)?.["arrived"] ?? "");
      const latestFirst = [...members].sort(
        (a, b) =>
          byCodePoint(arrival(b), arrival(a)) || byCodePoint(long(b), long(a)),
      );
      if (queryChanged || revised) {
        const joinedUnder = (version: string): boolean =>
          [...now.values()].some(
            (byOrigin) =>
              (byOrigin.get(version)?.length ?? 0) === members.length - 1,
          );
        const joined = revisedSeries.every((series) =>
          versionsOf
            .all(series)
            .map((row) => String(row["iri"]))
            .some(
              (version) => this.#rows.current(version) && joinedUnder(version),
            ),
        );
        // Revised, a Same a revised series' current version does not join counts no longer (M7's lens part).
        judged.push({ ...asked, members, stale: revised && !joined });
        if (!refiled || (revised && !queryChanged && joined)) continue;
        const record = latestFirst.find((member) => now.has(member));
        if (record === undefined) continue;
        for (const [origin, others] of now.get(record) ?? [])
          if (file)
            written.push(...(await this.#file(record, rule, others, origin)));
        continue;
      }
      judged.push({ ...asked, members, stale: false });
      // A star a Different split: the latest member matches one it is not judged different from in another entry.
      const [latest] = latestFirst;
      if (latest === undefined) continue;
      this.#take([latest]);
      const entry = entryOf.get(latest)?.["entry"];
      // Run again for that record, it is compared with the records that arrived before it (M3).
      const before = (other: string) =>
        (byCodePoint(arrival(other), arrival(latest)) ||
          byCodePoint(long(other), long(latest))) < 0;
      for (const [origin, all] of this.#matching(rule).get(latest) ?? []) {
        if (origin !== "" && !this.#rows.current(origin)) continue;
        const others = all.filter(before);
        const split = others.some(
          (other) =>
            !this.#run.different.has(`${latest} ${other}`) &&
            entryOf.get(other)?.["entry"] !== entry,
        );
        if (split)
          if (file)
            written.push(...(await this.#file(latest, rule, others, origin)));
      }
    }
    this.#flush();
    this.#judgeStale(judged, staleBefore, runsItsQuery);
    this.#workOutEntries();
    this.#run = new RunMemo();
    if (noLongerReached) written.push(...(await this.#noLongerReached()));
    this.#flush();
    if (file) written.push(...this.#describe());
    this.#flush();
    return written;
  }

  /**
   * Keeps the Sames the everyday lens finds stale (M7): those `recheck` found so, and those whose rule, after its
   * filing, still has no assertion under a rule list version whose row for it carries the current query hash. The
   * entries of each whose standing changed are worked out again.
   */
  #judgeStale(
    judged: readonly {
      iri: string;
      members: readonly string[];
      stale: boolean;
      rule?: string;
      hash?: string;
    }[],
    before: ReadonlySet<string>,
    runsItsQuery: (iri: string, rule: string, hash: string) => boolean,
  ): void {
    const { db } = this.store;
    const put = db.prepare(
      "INSERT OR IGNORE INTO matcher_stale (judgment) VALUES (?)",
    );
    const membersOf = (iri: string) =>
      this.#membersOf.all(iri).map((row) => String(row["member"]));
    const now = new Set<string>();
    db.transaction(() => {
      for (const same of judged) {
        const stale =
          same.stale ||
          (same.rule !== undefined &&
            same.hash !== undefined &&
            !runsItsQuery(same.iri, same.rule, same.hash));
        if (!stale) continue;
        now.add(same.iri);
        put.run(same.iri);
      }
    });
    for (const iri of new Set([...before, ...now]))
      if (before.has(iri) !== now.has(iri))
        for (const member of membersOf(iri)) this.#run.touched.add(member);
  }

  /**
   * The pod opened with the tables (O1). The pairs the rule list the pod names joins with the versions it names are
   * worked out first; then the descriptions of the versions the open adopts go in, so the pod names them (M10); then a
   * recheck (M7); then a Same is filed for each pair the current rule list and tables join and the pod's own do not,
   * by M3 and M5 over those pairs, and a finding for each pair a finding rule joins that the pod lacks; then the
   * finding of the matcher judgments the rule list version no longer reaches (M18); and the reference descriptions
   * last, M8's and then the adopted line's, oldest first. `named` is the rules of the rule list the pod names, none
   * when it names none or M11 refuses it.
   */
  async open(
    described: readonly { readonly path: string; readonly triples: Triple[] }[],
    named: readonly MatcherRule[],
    /** Takes in the rows of the versions the pod names once the descriptions are in. */
    adopted: () => Promise<void> = () => Promise.resolve(),
  ): Promise<Written[]> {
    this.#run = new RunMemo();
    const all = this.store.db
      .prepare("SELECT iri FROM record")
      .all()
      .map((row) => long(String(row["iri"])));
    this.#take(all);
    this.#rows.forget();
    // Only a version the pod names joins a pair for the pod's own rule list: a series it names none of judges every
    // pair it joins.
    const podNames = this.store.db.prepare(
      "SELECT 1 FROM pod_named_version WHERE version = ?",
    );
    const known = new Set<string>();
    for (const rule of named)
      for (const [record, byOrigin] of this.#matching(rule))
        for (const [origin, others] of byOrigin)
          if (origin === "" || podNames.get(origin) !== undefined)
            for (const other of others)
              known.add(
                `${rule.justification} ${this.#rows.series(origin)} ${record} ${other}`,
              );
    const line: Written[] = [];
    for (const { path, triples } of described)
      if (!this.#holds(path)) line.push(this.#write(path, path, triples, []));
    this.#flush();
    await adopted();
    this.#rows.forget();
    // A pair a matcher Same the pod holds joins, whose rule runs the query it is asserted with, and which used the
    // current version of its rule's table, if it reads one, is reached already (M9): nothing is filed of it.
    const { db } = this.store;
    const hashes = db.prepare(
      `SELECT DISTINCT hash.object AS hash FROM matcher_assertion assertion
       JOIN other row ON row.predicate = 'cascade:rowOfRuleListVersion' AND row.object = assertion.rule_list_version
       JOIN other rule ON rule.subject = row.subject AND rule.predicate = 'cascade:matcherRule' AND rule.object = ?
       JOIN other hash ON hash.subject = row.subject AND hash.predicate = 'cascade:queryHash'
       WHERE assertion.judgment = ?
         AND NOT EXISTS (SELECT 1 FROM activity_invalidated WHERE thing = assertion.iri)`,
    );
    const used = db.prepare(
      "SELECT source FROM judgment_derived_from WHERE judgment = ?",
    );
    const tableVersions = new Set(
      this.ruleList.rules.flatMap((rule) =>
        rule.kind === undefined ? [] : this.#rows.origins(short(rule.kind)),
      ),
    );
    const sames = db
      .prepare(
        `SELECT judgment.iri, judgment.matcher_rule AS rule, group_concat(member.member, ' ') AS members
         FROM judgment JOIN judgment_member member ON member.judgment = judgment.iri
         WHERE judgment.attributed_to = 'cascade:CascadeMatcher' AND judgment.verdict = 'cascade:Same'
           AND NOT EXISTS (SELECT 1 FROM taken_back WHERE taken_back.judgment = judgment.iri)
         GROUP BY judgment.iri`,
      )
      .all();
    for (const same of sames) {
      const rule = this.ruleList.rules.find(
        (each) => short(each.term) === String(same["rule"]),
      );
      if (
        rule === undefined ||
        !hashes
          .all(String(same["rule"]), String(same["iri"]))
          .some((row) => String(row["hash"]) === short(rule.hash))
      )
        continue;
      if (
        rule.kind !== undefined &&
        !used
          .all(String(same["iri"]))
          .some(
            (row) =>
              tableVersions.has(String(row["source"])) &&
              this.#rows.current(String(row["source"])),
          )
      )
        continue;
      const members = String(same["members"]).split(" ");
      const series =
        rule.kind === undefined
          ? [""]
          : used
              .all(String(same["iri"]))
              .map((row) => String(row["source"]))
              .filter((source) => tableVersions.has(source))
              .map((source) => this.#rows.series(source));
      for (const each of series)
        for (const record of members)
          for (const other of members)
            if (record !== other)
              known.add(`${rule.justification} ${each} ${record} ${other}`);
    }
    const written = [
      ...(await this.recheck(true, false)),
      ...(await this.run(
        all,
        (rule, record, other, origin) =>
          rule.finding === true ||
          !known.has(
            `${rule.justification} ${this.#rows.series(origin)} ${record} ${other}`,
          ),
      )),
      ...(await this.#noLongerReached()),
    ];
    this.#flush();
    const folder = this.layout.place(`${CASCADE}ReferenceSeries`).folder ?? "";
    const isDescription = ({ path }: Written) => path.startsWith(folder);
    return [
      ...written.filter((each) => !isDescription(each)),
      ...written.filter(isDescription),
      ...line,
    ];
  }

  /**
   * The rule list version's finding of the matcher judgments it no longer reaches (M18), when the version revises
   * another and the pod holds no such finding of it: every matcher judgment nothing takes back that is asserted with
   * the query hash of its rule's row in a version this one revises, as the rows the pod describes give it, and not with
   * this version's row for it, and that no finding the pod holds names. None when it would name none.
   */
  async #noLongerReached(): Promise<Written[]> {
    const { db } = this.store;
    const version = this.ruleList.version;
    const index = this.tables?.index ?? [];
    const earlier: string[] = [];
    for (let at: string | undefined = version; at !== undefined;) {
      const from: string = at;
      at = index.find(
        ([subject, predicate]) =>
          subject.value === from && predicate.value === `${PROV}wasRevisionOf`,
      )?.[2].value;
      if (at === undefined || at === version || earlier.includes(at)) break;
      earlier.push(at);
    }
    if (earlier.length === 0) return [];
    if (
      db
        .prepare(
          "SELECT 1 FROM other WHERE predicate = 'cascade:noLongerReachedUnderRuleListVersion' AND object = ? LIMIT 1",
        )
        .get(short(version)) !== undefined
    )
      return [];
    const shortEarlier = new Set(earlier.map(short));
    const earlierHashes = new Map<string, Set<string>>();
    for (const row of db
      .prepare(
        `SELECT rule.object AS rule, hash.object AS hash, row.object AS version FROM other row
         JOIN other rule ON rule.subject = row.subject AND rule.predicate = 'cascade:matcherRule'
         JOIN other hash ON hash.subject = row.subject AND hash.predicate = 'cascade:queryHash'
         WHERE row.predicate = 'cascade:rowOfRuleListVersion'`,
      )
      .all()) {
      if (!shortEarlier.has(String(row["version"]))) continue;
      const rule = String(row["rule"]);
      earlierHashes.set(
        rule,
        (earlierHashes.get(rule) ?? new Set()).add(String(row["hash"])),
      );
    }
    if (earlierHashes.size === 0) return [];
    // Each matcher judgment nothing takes back and no finding names, with the hashes it is asserted with.
    const asserted = new Map<string, { rule: string; hashes: Set<string> }>();
    for (const row of db
      .prepare(
        `SELECT judgment.iri, judgment.matcher_rule AS rule, hash.object AS hash
         FROM judgment
         JOIN matcher_assertion assertion ON assertion.judgment = judgment.iri
         JOIN other row ON row.predicate = 'cascade:rowOfRuleListVersion' AND row.object = assertion.rule_list_version
         JOIN other rule ON rule.subject = row.subject AND rule.predicate = 'cascade:matcherRule'
                        AND rule.object = judgment.matcher_rule
         JOIN other hash ON hash.subject = row.subject AND hash.predicate = 'cascade:queryHash'
         WHERE judgment.attributed_to = 'cascade:CascadeMatcher'
           AND NOT EXISTS (SELECT 1 FROM taken_back WHERE taken_back.judgment = judgment.iri)
           AND NOT EXISTS (SELECT 1 FROM activity_invalidated WHERE thing = assertion.iri)
           AND NOT EXISTS (SELECT 1 FROM other target WHERE target.predicate = 'oa:hasTarget'
                             AND target.object = judgment.iri)
           AND NOT EXISTS (SELECT 1 FROM matcher_assertion now WHERE now.judgment = judgment.iri
                             AND now.rule_list_version = ?
                             AND NOT EXISTS (SELECT 1 FROM activity_invalidated WHERE thing = now.iri))`,
      )
      .all(short(version))) {
      const iri = String(row["iri"]);
      const each = asserted.get(iri) ?? {
        rule: String(row["rule"]),
        hashes: new Set<string>(),
      };
      each.hashes.add(String(row["hash"]));
      asserted.set(iri, each);
    }
    const hashesNow = new Map(
      this.ruleList.rules.map(({ term, hash }) => [short(term), short(hash)]),
    );
    const named = [...asserted]
      .filter(([, { rule, hashes }]) => {
        const now = hashesNow.get(rule);
        if (now !== undefined && hashes.has(now)) return false;
        return [...(earlierHashes.get(rule) ?? [])].some((hash) =>
          hashes.has(hash),
        );
      })
      .map(([iri]) => long(iri))
      .sort(byCodePoint);
    if (named.length === 0) return [];
    const iri = (value: string) => ({ termType: "NamedNode", value }) as const;
    const content = (subject: string): Triple[] => [
      [iri(subject), iri(`${RDF}type`), iri(`${CASCADE}FindingForReview`)],
      [
        iri(subject),
        iri(`${OA}hasBody`),
        iri(`${CASCADE}MatcherJudgmentsNoLongerReached`),
      ],
      [iri(subject), iri(`${OA}motivatedBy`), iri(`${OA}classifying`)],
      [
        iri(subject),
        iri(`${CASCADE}noLongerReachedUnderRuleListVersion`),
        iri(version),
      ],
      ...named.map((judgment): Triple => [
        iri(subject),
        iri(`${OA}hasTarget`),
        iri(judgment),
      ]),
    ];
    const name = await findingName(content(THIS_FINDING));
    const path = this.layout.place(`${CASCADE}FindingForReview`).path(name);
    if (this.#holds(path)) return [];
    return [this.#write(name, path, content(name), [])];
  }

  /**
   * What the pod lacks of the descriptions of the references a run uses (M8): the rule list's version and its series,
   * and the current version of each series of a table kind its rules read, and that series. A rule list version's
   * description also describes each of its rows, `<version>#<the local name of its rule>`, by its rule and query hash.
   */
  #describe(): Written[] {
    const index = this.tables?.index;
    if (index === undefined) return [];
    const seriesOf = (version: string) =>
      index.find(
        ([subject, predicate]) =>
          subject.value === version &&
          predicate.value === `${PROV}specializationOf`,
      )?.[2].value;
    const kinds = new Set(
      this.ruleList.rules.flatMap((rule) => {
        const table =
          TABLE_CRITERIA[rule.query.slice(rule.query.lastIndexOf("matcher/"))];
        return table === undefined ? [] : [table.table];
      }),
    );
    const versions = [
      this.ruleList.version,
      ...[...kinds].flatMap((kind) =>
        this.#rows
          .origins(kind)
          .filter((origin) => this.#rows.current(origin))
          .map(long),
      ),
    ];
    const iri = (value: string) => ({ termType: "NamedNode", value }) as const;
    const place = this.layout.place(`${CASCADE}ReferenceSeries`);
    const written: Written[] = [];
    for (const version of versions) {
      const series = seriesOf(version);
      for (const thing of series === undefined
        ? [version]
        : [series, version]) {
        const path =
          thing === version
            ? this.layout.version(place, thing)
            : place.path(thing);
        if (this.#holds(path) || written.some((each) => each.path === path))
          continue;
        const triples: Triple[] = index.filter(
          ([subject, predicate]) =>
            subject.value === thing &&
            predicate.value !== `${CASCADE}defaultTableVersion`,
        );
        if (thing === this.ruleList.version)
          for (const rule of this.ruleList.rules) {
            const row = iri(`${thing}#${rule.term.replace(/^.*[#/]/, "")}`);
            triples.push(
              [row, iri(`${CASCADE}rowOfRuleListVersion`), iri(thing)],
              [row, iri(`${CASCADE}matcherRule`), iri(rule.term)],
              [row, iri(`${CASCADE}queryHash`), iri(rule.hash)],
            );
          }
        if (triples.length > 0)
          written.push(this.#write(thing, path, triples, []));
      }
    }
    return written;
  }

  /**
   * What a rule's comparison matches each of the records named with, as `record other` rows, and the table version
   * whose rows joined them after, for a rule that reads a table, `<>` written.
   */
  matches(
    rule: MatcherRule,
    records: Iterable<string>,
    /** Whether a record that says no matches none that does not (M26), which the rule's query leaves to the run. */
    apart = true,
  ): string[][] {
    // The comparison alone (M4): which records the matcher takes (M2) is the run's to say.
    this.#take(records, false);
    return [...this.#matching(rule, false, undefined, apart)].flatMap(
      ([record, byOrigin]) =>
        [...byOrigin].flatMap(([origin, others]) =>
          others.map((other) => [
            long(record),
            long(other),
            ...(origin === "" ? [] : [long(origin)]),
          ]),
        ),
    );
  }

  #take(records: Iterable<string>, takenOnly = true): void {
    const { db } = this.store;
    db.exec("DELETE FROM temp.matcher_taken");
    const put = db.prepare(
      "INSERT OR IGNORE INTO temp.matcher_taken (record) VALUES (?)",
    );
    db.transaction(() => {
      for (const record of records) put.run(short(record));
    });
    if (takenOnly) this.#prune.run();
  }

  /** For each taken record a rule's comparison matches anything with, what it matches; none for a rule not here. */
  #matching(
    rule: MatcherRule,
    takenOnly = true,
    /** A pair the run has no need of, which is not compared. */
    skips: (rule: MatcherRule, a: string, b: string) => boolean = () => false,
    /** Whether a negative and a positive are no match (M26). */
    apart = true,
  ): Map<string, Map<string, string[]>> {
    const query = rule.query.slice(rule.query.lastIndexOf("matcher/"));
    const table = TABLE_CRITERIA[query];
    const criterion: Criterion | undefined =
      CRITERIA[query] ??
      (table === undefined
        ? undefined
        : { properties: table.properties, alike: TABLE_ALIKE[query] });
    const found = new Map<string, Map<string, string[]>>();
    if (criterion === undefined) return found;
    const said = this.#reader();
    const organizations = new Map<string, ReadonlySet<string>>();
    const notes = new Map<string, { record: string; version: string }[]>();
    const ends = new Map<
      string,
      Map<string, { record: string; version: string }[]>
    >();
    const numbers = new Map<string, boolean>();
    const codes = new Map<string, ReturnType<typeof joinsByCode>>();
    const derived: Derived = {
      ofTwoIllnesses: (identifier) => {
        const key = `${identifier.datatype} ${identifier.object}`;
        let found = numbers.get(key);
        if (found === undefined) {
          found = this.#ofTwoIllnesses(identifier, said);
          numbers.set(key, found);
        }
        return found;
      },
      joinedByCode: (code, version, otherVersion) => {
        let found = codes.get(code);
        if (found === undefined) {
          found = joinsByCode(
            this.#currentCoded
              .all(code)
              .map((row) => said(String(row["version"]))),
          );
          codes.set(code, found);
        }
        return found(said(version), said(otherVersion));
      },
      notesOfType: (type) => {
        let found = notes.get(type);
        if (found === undefined) {
          found = this.#notesOfType.all(type).map((row) => ({
            record: String(row["record"]),
            version: String(row["version"]),
          }));
          notes.set(type, found);
        }
        return found;
      },
      notesByEnd: (type, end) => {
        let found = ends.get(type);
        if (found === undefined) {
          found = new Map();
          for (const note of derived.notesOfType(type))
            for (const each of grownEnds(said(note.version))) {
              const alike = found.get(each) ?? [];
              alike.push(note);
              found.set(each, alike);
            }
          ends.set(type, found);
        }
        return found.get(end) ?? [];
      },
      baseUrls: (record) =>
        this.#baseUrls.all(record).map((row) => String(row["base_url"])),
      organizations: (record) => {
        let found = organizations.get(record);
        if (found === undefined) {
          found = new Set(
            this.#organizations
              .all(record)
              .map((row) => String(row["organization"])),
          );
          organizations.set(record, found);
        }
        return found;
      },
      exposure: (record) => {
        const row = this.#exposure.get(record);
        if (row === undefined) return undefined;
        const from = String(row["exposure_start"]);
        const end = row["exposure_end"];
        return {
          from,
          to:
            end != null
              ? String(end)
              : row["ongoing"] === 1
                ? "9999-12-31"
                : from,
        };
      },
    };
    const classes = [...rule.appliesTo].map(short);
    const pairs =
      table !== undefined
        ? this.#tablePairs(table, classes, said)
        : criterion.texts !== undefined
          ? this.#textPairs(criterion, criterion.texts, classes, said, derived)
          : criterion.pairs === undefined
            ? this.#candidates(criterion, classes)
            : (this.store.db
                .prepare(criterion.pairs)
                .all() as unknown as Pair[]);
    counted("matcher.pairs", pairs.length);
    // M26: a row is a match only when both records are negative or neither is. Where the vocabulary names no negative
    // statement, none is.
    const anyNegative =
      apart &&
      this.store.db
        .prepare("SELECT 1 FROM negative_statement LIMIT 1")
        .get() !== undefined;
    const negatives = new Map<string, boolean>();
    const negative = (record: string): boolean => {
      let yes = negatives.get(record);
      if (yes === undefined) {
        yes = this.#negative.get(record)?.["yes"] === 1;
        negatives.set(record, yes);
      }
      return yes;
    };
    const asYes = new Map<string, ReadonlySet<string>>();
    /** Whether a record that says no and one that says yes were joined while both said yes, and may be again (M28). */
    const joinedBefore = (a: string, b: string): boolean => {
      const [no, yes] = negative(a) ? [a, b] : [b, a];
      if (!judgedAgain(rule) || rule.appliesTo.has(CONDITION)) return false;
      let joined = asYes.get(no);
      if (joined === undefined) {
        joined =
          this.#saysNo.get(no)?.["yes"] === 1
            ? this.#joinedAsYes(no)
            : new Set<string>();
        asYes.set(no, joined);
      }
      return joined.has(yes);
    };
    const takeable = new Map<string, boolean>();
    const taken = (record: string): boolean => {
      let yes = takeable.get(record);
      if (yes === undefined) {
        yes = this.#takeable.get(record)?.["yes"] === 1;
        takeable.set(record, yes);
      }
      return yes;
    };
    for (const pair of pairs)
      if (skips(rule, pair.record, pair.other)) continue;
      else if (takenOnly && !taken(pair.other)) continue;
      else if (
        anyNegative &&
        negative(pair.record) !== negative(pair.other) &&
        !joinedBefore(pair.record, pair.other)
      )
        continue;
      else if (
        criterion.alike === undefined ||
        criterion.alike(pair, said, derived)
      ) {
        const byOrigin = found.get(pair.record) ?? new Map<string, string[]>();
        const others = byOrigin.get(pair.origin ?? "") ?? [];
        if (!others.includes(pair.other)) others.push(pair.other);
        byOrigin.set(pair.origin ?? "", others);
        found.set(pair.record, byOrigin);
      }
    return found;
  }

  /**
   * The pairs a table's rows join: for each taken record of a rule's class, the keys its current version finds in each
   * version of the table, the codes that find those keys there, and the current versions of the other records of its
   * kind that carry one and find the key too, by another code where the rule maps codes.
   */
  #tablePairs(
    table: TableCriterion,
    classes: readonly string[],
    said: (version: string) => Map<string, Said[]>,
  ): Pair[] {
    const { db } = this.store;
    const kinds = classes.map(() => "?").join(", ");
    const taken = db
      .prepare(
        `SELECT taken.record, record.kind, current.version FROM temp.matcher_taken taken
         CROSS JOIN record ON record.iri = taken.record AND record.kind IN (${kinds})
         JOIN current ON current.record = taken.record`,
      )
      .all(...classes)
      .map((row) => ({
        record: String(row["record"]),
        kind: String(row["kind"]),
        version: String(row["version"]),
      }));
    // A version the run's tables do not list is one they do not hold: rules reading its kind read no version of it (O2).
    const listed =
      this.tables === undefined
        ? undefined
        : new Set(
            this.tables.index
              .filter(
                ([, predicate]) =>
                  predicate.value === `${PROV}specializationOf`,
              )
              .map(([version]) => version.value),
          );
    const origins = this.#rows
      .origins(table.table)
      .filter((origin) => listed === undefined || listed.has(long(origin)));
    // What each version finds in each version of the table, worked out once for the run.
    const found = new Map<string, readonly Found[]>();
    const keysOf = (origin: string, version: string): readonly Found[] => {
      const at = `${origin} ${version}`;
      let keys = found.get(at);
      if (keys === undefined) {
        keys = table.keys(this.#rows, origin, said(version));
        found.set(at, keys);
      }
      return keys;
    };
    // Every code that may find a key a taken record found, and what it would join: then one query for every current
    // version of a kind that carries any of them, through a temporary table of the codes.
    const wanted: {
      record: string;
      kind: string;
      version: string;
      origin: string;
      key: string;
      code: string;
      otherCode: string;
    }[] = [];
    for (const row of taken)
      for (const origin of origins)
        for (const { key, code } of keysOf(origin, row.version))
          for (const otherCode of table.codes(this.#rows, origin, key))
            if (!table.differentCodes || otherCode !== code)
              wanted.push({ ...row, origin, key, code, otherCode });
    if (wanted.length === 0) return [];
    db.exec(
      "CREATE TEMP TABLE IF NOT EXISTS matcher_code (code TEXT PRIMARY KEY) WITHOUT ROWID",
    );
    db.exec("DELETE FROM temp.matcher_code");
    const put = db.prepare(
      "INSERT OR IGNORE INTO temp.matcher_code (code) VALUES (?)",
    );
    db.transaction(() => {
      for (const { otherCode } of wanted) put.run(otherCode);
    });
    const properties = table.properties.map(() => "?").join(", ");
    const carriers = new Map<
      string,
      { record: string; version: string; kind: string }[]
    >();
    for (const row of db
      .prepare(
        `SELECT DISTINCT wanted.code, current.record, current.version, record.kind FROM temp.matcher_code wanted
         JOIN other ON other.object = wanted.code AND other.predicate IN (${properties})
         JOIN current ON current.version = other.subject
         JOIN record ON record.iri = current.record AND record.kind IN (${kinds})`,
      )
      .all(...table.properties, ...classes)) {
      const code = String(row["code"]);
      carriers.set(code, [
        ...(carriers.get(code) ?? []),
        {
          record: String(row["record"]),
          version: String(row["version"]),
          kind: String(row["kind"]),
        },
      ]);
    }
    const pairs: Pair[] = [];
    for (const {
      record,
      kind,
      version,
      origin,
      key,
      code,
      otherCode,
    } of wanted)
      for (const other of carriers.get(otherCode) ?? []) {
        if (other.record === record || other.kind !== kind) continue;
        if (
          keysOf(origin, other.version).some(
            (theirs) =>
              theirs.key === key &&
              (!table.differentCodes || theirs.code !== code),
          )
        )
          pairs.push({
            record,
            other: other.record,
            version,
            otherVersion: other.version,
            origin,
          });
      }
    return pairs;
  }

  /**
   * The pairs sharing one of the criterion's codes and one of its texts: a taken record of a rule's class and another
   * of its kind, or, for `results`, of either, grouped by code and text rather than compared two by two. Only the codes a
   * taken record carries are read, and a version the rule compares with nothing is in no pair.
   */
  #textPairs(
    criterion: Criterion,
    texts: (said: Map<string, Said[]>) => readonly string[],
    classes: readonly string[],
    said: (version: string) => Map<string, Said[]>,
    derived: Derived,
  ): Pair[] {
    const properties = criterion.properties.map(() => "?").join(", ");
    const kinds = classes.map(() => "?").join(", ");
    // In this order: SQLite else reads every record of the kind for each carrier of a code that many carry.
    const rows = this.store.db
      .prepare(
        `SELECT DISTINCT current.record, current.version, record.kind, code.object, code.datatype,
                taken.record IS NOT NULL AS taken
         FROM (SELECT DISTINCT code.object, code.datatype FROM temp.matcher_taken taken
               CROSS JOIN current ON current.record = taken.record
               CROSS JOIN other code ON code.subject = current.version AND code.predicate IN (${properties})
                              ${KEY_CLAUSES[criterion.key ?? "iri"]}) carried
         CROSS JOIN other code ON code.predicate IN (${properties}) AND code.object = carried.object
                              AND code.datatype = carried.datatype
         CROSS JOIN current ON current.version = code.subject
         CROSS JOIN record ON record.iri = current.record AND record.kind IN (${kinds})
         LEFT JOIN temp.matcher_taken taken ON taken.record = current.record`,
      )
      .all(...criterion.properties, ...criterion.properties, ...classes);
    // The records of each code, and whether a taken one is among them.
    const byCode = new Map<
      string,
      { record: string; version: string; taken: boolean }[]
    >();
    const codesTaken = new Map<string, Said>();
    for (const row of rows) {
      const kind = criterion.results === true ? "" : String(row["kind"]);
      const version = String(row["version"]);
      if (criterion.results === true && noLaboratory(said(version))) continue;
      const code = `${kind} ${String(row["datatype"])} ${String(row["object"])}`;
      const notes = byCode.get(code) ?? [];
      notes.push({
        record: String(row["record"]),
        version,
        taken: row["taken"] === 1,
      });
      byCode.set(code, notes);
      if (row["taken"] === 1)
        codesTaken.set(code, {
          object: String(row["object"]),
          datatype: String(row["datatype"]),
        });
    }
    const pairs = new Map<string, Pair>();
    for (const [code, carried] of codesTaken) {
      if (criterion.skips?.(carried, derived) === true) continue;
      const byText = new Map<
        string,
        { record: string; version: string; taken: boolean }[]
      >();
      for (const note of byCode.get(code) ?? [])
        for (const text of texts(said(note.version))) {
          const alike = byText.get(text) ?? [];
          alike.push(note);
          byText.set(text, alike);
        }
      for (const [text, alike] of byText) {
        const is = ({ version }: { version: string }): boolean =>
          criterion.oneIs?.(said(version), text) ?? true;
        const those = alike.filter(is);
        for (const mine of alike)
          if (mine.taken)
            for (const theirs of is(mine) ? alike : those)
              if (theirs.record !== mine.record)
                pairs.set(
                  `${mine.record} ${theirs.record} ${mine.version} ${theirs.version}`,
                  {
                    record: mine.record,
                    other: theirs.record,
                    version: mine.version,
                    otherVersion: theirs.version,
                  },
                );
      }
    }
    return [...pairs.values()];
  }

  /** The pairs sharing one of the criterion's codes: a taken record of a rule's class and another of its kind. */
  #candidates(criterion: Criterion, classes: readonly string[]): Pair[] {
    const properties = criterion.properties.map(() => "?").join(", ");
    const kinds = classes.map(() => "?").join(", ");
    const starts = Object.entries(criterion.codeStarts ?? {});
    const startClause = starts
      .map(() => "AND (code.predicate <> ? OR substr(code.object, 1, ?) = ?)")
      .join(" ");
    const keyClause = KEY_CLAUSES[criterion.key ?? "iri"];
    const sameProperty =
      criterion.acrossProperties === true
        ? `same.predicate IN (${properties})`
        : "same.predicate = code.predicate";
    // In this order, from the taken records: SQLite does not know how few they are, and on a large pod starts from every
    // code the pod holds instead, for a write of one record.
    const sql = `SELECT DISTINCT taken.record, theirs.record AS other, mine.version, theirs.version AS otherVersion
      FROM temp.matcher_taken taken
      CROSS JOIN record ON record.iri = taken.record AND record.kind IN (${kinds})
      CROSS JOIN current mine ON mine.record = taken.record
      CROSS JOIN other code ON code.subject = mine.version AND code.predicate IN (${properties}) ${keyClause} ${startClause}
      CROSS JOIN other same ON ${sameProperty} AND same.object = code.object AND same.datatype = code.datatype
                     AND same.subject <> mine.version
      CROSS JOIN current theirs ON theirs.version = same.subject AND theirs.record <> taken.record
      CROSS JOIN record them ON them.iri = theirs.record AND them.kind = record.kind`;
    const parameters = [
      ...classes,
      ...criterion.properties,
      ...(criterion.acrossProperties === true ? criterion.properties : []),
      ...starts.flatMap(([property, start]) => [property, start.length, start]),
    ];
    return this.store.db.prepare(sql).all(...parameters) as unknown as Pair[];
  }

  /**
   * A finding for review of a rule that files findings (R16, R17): its kind, the two records and their current
   * versions, named by its triples, unless the pod holds it (M21).
   */
  async #finding(
    record: string,
    other: string,
    rule: MatcherRule,
  ): Promise<Written[]> {
    const current = this.store.db.prepare(
      "SELECT version FROM current WHERE record = ?",
    );
    const iri = (value: string) => ({ termType: "NamedNode", value }) as const;
    const content = (subject: string): Triple[] => [
      [iri(subject), iri(`${RDF}type`), iri(`${CASCADE}FindingForReview`)],
      [iri(subject), iri(`${OA}hasBody`), iri(rule.justification)],
      [iri(subject), iri(`${OA}motivatedBy`), iri(`${OA}classifying`)],
      ...[record, other].flatMap((member): Triple[] => [
        [iri(subject), iri(`${OA}hasTarget`), iri(long(member))],
        [
          iri(subject),
          iri(`${PROV}wasDerivedFrom`),
          iri(long(String(current.get(member)?.["version"]))),
        ],
      ]),
    ];
    const name = await findingName(content(THIS_FINDING));
    const path = this.layout.place(`${CASCADE}FindingForReview`).path(name);
    if (this.#holds(path)) return [];
    return [
      this.#write(
        name,
        path,
        content(name),
        [long(record), long(other)].sort(byCodePoint),
      ),
    ];
  }

  /** One matcher judgment of a rule for a record and what it matched, and its assertion, each unless the pod holds it. */
  /**
   * A record and, of each entry among what it matched, the least it is not judged different from, or the least of them
   * all when it is judged different from each (M5). The entries are those the counting Sames make without any Same that
   * holds the record or a record that arrived after it, so a run again over the same records reaches the same star.
   */
  #star(record: string, others: readonly string[]): string[] {
    const memo = this.#run;
    const arrival = (name: string): string => {
      let at = memo.arrival.get(name);
      if (at === undefined) {
        at = String(this.#arrived.get(name)?.["arrived"] ?? "");
        memo.arrival.set(name, at);
      }
      return at;
    };
    const membersOf = (judgment: string): readonly string[] => {
      let members = memo.members.get(judgment);
      if (members === undefined) {
        members = this.#membersOf
          .all(judgment)
          .map((row) => String(row["member"]));
        memo.members.set(judgment, members);
      }
      return members;
    };
    const apart = (a: string, b: string): boolean => {
      const key = a < b ? `${a} ${b}` : `${b} ${a}`;
      let yes = memo.apart.get(key);
      if (yes === undefined) {
        yes = this.#apart.get(a, b) !== undefined;
        memo.apart.set(key, yes);
      }
      return yes;
    };
    const mine = arrival(record);
    const allowed = (judgment: string) =>
      membersOf(judgment).every(
        (member) => member !== record && arrival(member) <= mine,
      );
    const groupOf = new Map<string, number>();
    let groups = 0;
    for (const start of others) {
      if (groupOf.has(start)) continue;
      const group = groups++;
      const queue = [start];
      groupOf.set(start, group);
      while (queue.length > 0) {
        const at = queue.pop() as string;
        for (const judgment of this.#samesOf_(at)) {
          if (!allowed(judgment)) continue;
          // A Same joins each pair of its members but those currently different (same-pairs.rq).
          for (const name of membersOf(judgment)) {
            if (groupOf.has(name) || apart(at, name)) continue;
            groupOf.set(name, group);
            queue.push(name);
          }
        }
      }
    }
    const byGroup = new Map<number, string[]>();
    for (const other of others) {
      const group = groupOf.get(other) as number;
      byGroup.set(group, [...(byGroup.get(group) ?? []), other]);
    }
    const chosen = [...byGroup.values()].map((group) => {
      const sorted = group.map(long).sort(byCodePoint);
      return (
        sorted.find(
          (other) => !memo.different.has(`${record} ${short(other)}`),
        ) ?? (sorted[0] as string)
      );
    });
    return [long(record), ...chosen].sort(byCodePoint);
  }

  /**
   * Reads ahead, in one query each, what the stars of a run look up: the Sames naming the taken records and what they
   * matched, those Sames' members, and when each of them arrived. A star that reaches further reads the rest one by one.
   */
  #readNear(
    taken: readonly string[],
    matched: ReadonlyMap<
      string,
      ReadonlyMap<string, ReadonlyMap<string, readonly string[]>>
    >,
  ): void {
    const memo = this.#run;
    const near = new Set(taken);
    for (const byRule of matched.values())
      for (const byOrigin of byRule.values())
        for (const others of byOrigin.values())
          for (const other of others) near.add(other);
    const members = new Map<string, Set<string>>();
    this.#near(near);
    for (const record of near) memo.sames.set(record, []);
    for (const row of this.#nearSames.all()) {
      const [same, record, member] = [
        String(row["same"]),
        String(row["record"]),
        String(row["member"]),
      ];
      const sames = memo.sames.get(record) as string[];
      if (!sames.includes(same)) sames.push(same);
      const of = members.get(same) ?? new Set<string>();
      of.add(member);
      members.set(same, of);
    }
    for (const [same, of] of members) memo.members.set(same, [...of]);
    const arrivals = new Set(near);
    for (const of of members.values())
      for (const member of of) arrivals.add(member);
    this.#near(arrivals);
    for (const row of this.#nearArrivals.all())
      memo.arrival.set(String(row["record"]), String(row["arrived"] ?? ""));
  }

  #near(records: Iterable<string>): void {
    const { db } = this.store;
    db.exec("DELETE FROM temp.matcher_near");
    db.transaction(() => {
      for (const record of records) this.#putNear.run(record);
    });
  }

  /** The counting Sames naming a record, as the run has them: those the store holds and those the run filed since. */
  #samesOf_(record: string): readonly string[] {
    let sames = this.#run.sames.get(record);
    if (sames === undefined) {
      sames = this.#samesOf.all(record).map((row) => String(row["iri"]));
      this.#run.sames.set(record, sames);
    }
    return sames;
  }

  async #file(
    record: string,
    rule: MatcherRule,
    others: readonly string[],
    origin = "",
  ): Promise<Written[]> {
    // Those that say no and those that say yes are judged apart: a Same of both is made from versions that all said yes.
    const { negative } = this.#run;
    const no = (each: string): boolean => {
      let yes = negative.get(each);
      if (yes === undefined) {
        yes = this.#negative.get(each)?.["yes"] === 1;
        negative.set(each, yes);
      }
      return yes;
    };
    const mine = no(record);
    const unlike = others.filter((other) => no(other) !== mine);
    if (unlike.length > 0 && unlike.length < others.length)
      return [
        ...(await this.#file(
          record,
          rule,
          others.filter((other) => !unlike.includes(other)),
          origin,
        )),
        ...(await this.#file(record, rule, unlike, origin)),
      ];
    const members = this.#star(record, others);
    const current = this.#current;
    /** The version a record is judged by: the one it said yes in, where it says no beside one that says yes (M28). */
    const versionOf = (member: string) =>
      (unlike.length > 0 && no(member)
        ? this.#yesVersion.get(member)?.["version"]
        : undefined) ?? current.get(member)?.["version"];
    const used = members
      .map((member) =>
        long(
          String(
            versionOf(short(member)) ??
              this.#anyVersion.get(short(member))?.["iri"],
          ),
        ),
      )
      .concat(origin === "" ? [] : [long(origin)])
      .sort(byCodePoint);
    const name = await matcherJudgmentName({
      maker: MATCHER,
      rule: rule.term,
      justification: rule.justification,
      members,
      used,
    });
    const assertion = await matcherJudgmentAssertionName(
      this.ruleList.version,
      name,
    );
    const iri = (value: string) => ({ termType: "NamedNode", value }) as const;
    const judgment = iri(name);
    const matcher = iri(MATCHER);
    const files: Written[] = [];
    const judgmentPath = this.layout.place(`${CASCADE}Judgment`).path(name);
    if (!this.#holds(judgmentPath))
      files.push(
        this.#write(
          name,
          judgmentPath,
          [
            [judgment, iri(`${RDF}type`), iri(`${CASCADE}Judgment`)],
            [judgment, iri(`${CASCADE}verdict`), iri(`${CASCADE}Same`)],
            [judgment, iri(`${CASCADE}justification`), iri(rule.justification)],
            [judgment, iri(`${CASCADE}matcherRule`), iri(rule.term)],
            ...members.map((member): Triple => [
              judgment,
              iri(`${PROV}hadMember`),
              iri(member),
            ]),
            ...used.map((version): Triple => [
              judgment,
              iri(`${PROV}wasDerivedFrom`),
              iri(version),
            ]),
            [judgment, iri(`${PROV}wasAttributedTo`), matcher],
            [matcher, iri(`${RDF}type`), iri(`${PROV}SoftwareAgent`)],
            [
              matcher,
              iri(`${RDFS}label`),
              {
                termType: "Literal",
                value: "Cascade matcher",
                language: "",
                datatype: iri(`${XSD}string`),
              },
            ],
          ],
          members,
        ),
      );
    const assertionPath = this.layout
      .place(`${CASCADE}MatcherJudgmentAssertion`)
      .path(assertion);
    if (!this.#holds(assertionPath))
      files.push(
        this.#write(
          assertion,
          assertionPath,
          [
            [
              iri(assertion),
              iri(`${RDF}type`),
              iri(`${CASCADE}MatcherJudgmentAssertion`),
            ],
            [iri(assertion), iri(`${CASCADE}assertedJudgment`), judgment],
            [
              iri(assertion),
              iri(`${CASCADE}assertedUnderRuleListVersion`),
              iri(this.ruleList.version),
            ],
          ],
          members,
        ),
      );
    if (files.length > 0) {
      // The judgment counts now its assertion is in: a later record of the run sees it.
      const named = members.map(short);
      this.#run.members.set(short(name), named);
      for (const member of named) {
        this.#run.touched.add(member);
        const sames = this.#run.sames.get(member);
        if (sames !== undefined && !sames.includes(short(name)))
          this.#run.sames.set(member, [...sames, short(name)]);
      }
    }
    return files;
  }

  /** Whether the pod holds a file at the path, or the run has written one there. */
  #holds(path: string): boolean {
    return this.#run.pending.has(path) || this.#held.get(path) !== undefined;
  }

  /** Loads what the run wrote. */
  #flush(): void {
    const { pending } = this.#run;
    if (pending.size === 0) return;
    this.store.loadAll(pending);
    pending.clear();
  }

  #write(
    name: string,
    path: string,
    triples: Triple[],
    members: readonly string[],
  ): Written {
    // Loaded when the run ends, all in one transaction; until then the run holds what it wrote itself.
    this.#run.pending.set(path, triples);
    return {
      iri: name,
      path,
      bytes: ntriples(triples),
      triples,
      touched: [...members],
    };
  }
}
