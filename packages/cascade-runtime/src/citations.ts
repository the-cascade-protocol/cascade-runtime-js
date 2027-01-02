// The citation checker: whether a cited record says what the citation gives of it, and whether an absence, what a reply
// says the records lack, is backed by what was looked through. A citation names the field it is about (the record's value, status, code,
// name, id, a clinical date of a kind, or words it quotes), and each is compared with that field of the cited record
// only: never a reference range, an interpretation, an update time or a neighbouring record. No Node: the source of a
// citation is a parameter, and the one that reads downloads from disk is `node/downloads.ts`.

import { medicationClass } from "@cascade-runtime/pod-store/medication-status";
import type { Row } from "./pod.js";
import {
  type Act,
  actOf,
  noInShort,
  noneKnownWords,
  readsAsHad,
} from "./says-no.js";
import {
  kindsSaid,
  plainWords,
  type Sought,
  soughtOf,
  spaced,
} from "./sought.js";
import { codeStems } from "./terms.js";

/** Where a citation points: a line of a download, a FHIR resource in one, or a pod entry as a pod's rows name it. */
export type Cite =
  | { readonly file: string; readonly line: number }
  | { readonly file: string; readonly resource: string }
  | { readonly entry: string };

/**
 * What a date is, each a kind of its own: when the thing happened (`when`), started, ended, was recorded, was issued as
 * a report, was stated by who asserts it, was filed in a source's index, is planned for, or is when the thing expires.
 */
export const DATE_KINDS = [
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
export type DateKind = (typeof DATE_KINDS)[number];

/** Where a fact points and what it says the record there holds, field by field. A unit is checked only beside a value. */
export interface Citation {
  readonly cite: Cite;
  /** The record's own result: a number as a number, a coded or text result by its code or words. */
  readonly value?: string | number;
  readonly unit?: string;
  /** Its status: final, active, completed, refuted… */
  readonly status?: string;
  /** A code it carries: a LOINC, SNOMED CT, RxNorm, CVX or ICD-10 code. */
  readonly code?: string | number;
  /** Words of its name: the test, condition, drug, vaccine or procedure. */
  readonly name?: string;
  /** Its identifier in its source. */
  readonly id?: string | number;
  /** A date, YYYY-MM-DD, of the kind `dateKind` says (`DATE_KINDS`): when it happened, unless it says another. */
  readonly date?: string;
  readonly dateKind?: DateKind;
  /** Words of its text (a report's conclusion, a note, a narrative line), at least two words. */
  readonly quote?: string;
}

/** A record as the checker reads it: each kind of field's values. */
export interface Fields {
  readonly value: readonly string[];
  readonly unit: readonly string[];
  readonly status: readonly string[];
  readonly code: readonly string[];
  readonly name: readonly string[];
  readonly id: readonly string[];
  readonly when: readonly string[];
  readonly start: readonly string[];
  readonly end: readonly string[];
  readonly recorded: readonly string[];
  readonly issued: readonly string[];
  readonly stated: readonly string[];
  readonly indexed: readonly string[];
  readonly planned: readonly string[];
  readonly expires: readonly string[];
  readonly text: readonly string[];
}

export type Verdict =
  | { readonly ok: true; readonly shows?: string }
  | {
      readonly ok: false;
      readonly reason:
        | "no such record"
        | "not at that line"
        | "says otherwise"
        | "nothing to check"
        | "nothing to check against"
        | "no such field"
        | "no such source"
        | "quote too short";
      /** Each field the citation gives that the record does not hold, as `<field> <given>`. */
      readonly missing: readonly string[];
      /** For a line cited, where the file holds a record that does say it: that record's first line. */
      readonly foundAt?: readonly number[];
      /** What the cited record does say, for a reader. */
      readonly shows?: string;
    };

/** The record a citation points at, and for a line, the file's other records. */
export interface Source {
  at(cite: Cite): Promise<Pointed | undefined>;
}

export interface Pointed {
  readonly fields: Fields;
  /** Where the record is from: for a pod entry, the records its values are stated by; for a download, its file. */
  readonly source: readonly string[];
  /** For a line cited, every record of its file with the line it starts on, to say where a citation does hold. */
  readonly others?: readonly {
    readonly line: number;
    readonly fields: Fields;
  }[];
}

/** What a reply says the records lack: what it is (codes and words to look for) and what was looked through. */
export interface Absence {
  readonly what: string;
  readonly coverage: string;
  readonly match: {
    readonly codes?: readonly string[];
    readonly terms?: readonly string[];
    /** Only a record dated on or after this day (YYYY-MM-DD) would count against the absence. */
    readonly after?: string;
  };
  /** The pod arm: the tool call that looked. */
  readonly query?: (Call & { readonly call?: number }) | undefined;
  /** The records arm: the files that were looked through. */
  readonly sources?: readonly string[];
}

/** A tool call as an answer names it. */
export interface Call {
  readonly tool: string;
  readonly input: Readonly<Record<string, unknown>>;
}

/** A tool call as it ran: whether it answered, and its answer's text. */
export interface Ran extends Call {
  readonly ok: boolean;
  readonly answer: string;
  /** The number the pod command printed with the call's answer, which an absence's query may name. */
  readonly call?: number;
}

/** What a key item says must be absent, which an absence that ties to it is held to, and the kind of record it is. */
export interface Tie {
  readonly codes?: readonly string[];
  readonly terms?: readonly string[];
  readonly after?: string;
  readonly kind?: RecordKind;
}

type RecordKind =
  | "allergy"
  | "lab"
  | "observation"
  | "immunization"
  | "procedure"
  | "condition"
  | "medication";

/** The `list_entries` kind word that lists each kind of record an absence can be of. */
const WORD_OF_KIND: Readonly<Record<RecordKind, string>> = {
  allergy: "allergy",
  lab: "lab-result",
  observation: "observation",
  immunization: "immunization",
  procedure: "procedure",
  condition: "condition",
  medication: "medication",
};

/** What each term of an absence looks for. */
const soughtBy = ({ terms = [] }: Absence["match"]): Sought[] =>
  terms.filter((term) => term.trim() !== "").map(soughtOf);

/**
 * The kind word of the records an absence is about: its key item's, else the one every term of it names, "allergy" for
 * "penicillin allergy". A term that names none may be of any kind, and a code tells none: a LOINC code is a result's, an
 * observation's or a report's, an RxNorm code a medication's or an allergen's.
 */
function kindOf(match: Absence["match"], tied?: Tie) {
  if (tied?.kind !== undefined) return WORD_OF_KIND[tied.kind];
  const named = new Set(soughtBy(match).map(({ kind }) => kind));
  return named.size === 1 ? [...named][0] : undefined;
}

/** What `list_entries` takes that hides no entry; `cursor` is `whole`'s to judge. */
const HIDES_NOTHING = new Set([
  "pod",
  "kind",
  "sort",
  "order",
  "limit",
  "cursor",
]);

/**
 * Whether a list was asked for less than every entry of its kind that could be the thing: by a status, or by a name
 * that some name of the thing does not hold. The name is compared as it was sent, since the store searches for it so, in
 * the term as written and in each name read from it. A name hides a record known by its code, and one whose kind is all a
 * term says of it.
 */
function narrowed(
  input: Call["input"],
  { codes = [], terms = [] }: Absence["match"],
): boolean {
  return Object.entries(input).some(([name, value]) => {
    if (HIDES_NOTHING.has(name) || value === undefined) return false;
    if (name === "status") return value !== "all";
    if (name !== "q") return true;
    const q = String(value).toLowerCase();
    return (
      q !== "" &&
      (codes.length > 0 ||
        !terms.every((term) => {
          const { names } = soughtOf(term);
          return (
            names.length > 0 &&
            lower(term).includes(q) &&
            names.every((name) => name.includes(spaced(q)))
          );
        }))
    );
  });
}

/** The match an absence is held to: its own codes and words, and those of the key item it ties to. */
function heldTo(absence: Absence, tied?: Tie): Absence["match"] {
  const after = absence.match.after ?? tied?.after;
  return {
    codes: [...(absence.match.codes ?? []), ...(tied?.codes ?? [])],
    terms: [...(absence.match.terms ?? []), ...(tied?.terms ?? [])],
    ...(after === undefined ? {} : { after }),
  };
}

export type Backing =
  | { readonly backed: true }
  | { readonly backed: false; readonly reason: string };

type Mutable = { -readonly [K in keyof Fields]: string[] };
export const fresh = (): Mutable => ({
  value: [],
  unit: [],
  status: [],
  code: [],
  name: [],
  id: [],
  when: [],
  start: [],
  end: [],
  recorded: [],
  issued: [],
  stated: [],
  indexed: [],
  planned: [],
  expires: [],
  text: [],
});

const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

/** A date written as HL7 digits, ISO or words, as YYYY-MM-DD; undefined when it is none. */
export function isoDate(written: string): string | undefined {
  const text = written.trim();
  const digits = /^(\d{4})(\d{2})(\d{2})(?:\d{4}(?:\d{2})?)?(?!\d)/.exec(text);
  if (digits !== null) return calendar(digits[1]!, digits[2]!, digits[3]!);
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso !== null) return calendar(iso[1]!, iso[2]!, iso[3]!);
  const words = /^([A-Za-z]+)\.? (\d{1,2}), (\d{4})$/.exec(text);
  if (words === null) return undefined;
  const at = MONTHS.findIndex((month) =>
    month.startsWith(words[1]!.toLowerCase().slice(0, 3)),
  );
  return at < 0
    ? undefined
    : calendar(
        words[3]!,
        String(at + 1).padStart(2, "0"),
        words[2]!.padStart(2, "0"),
      );
}

/** A real calendar day in a plausible range, as YYYY-MM-DD; a number that only looks like one (a code) is none. */
function calendar(
  year: string,
  month: string,
  day: string,
): string | undefined {
  const at = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return Number(year) >= 1900 &&
    Number(year) <= 2100 &&
    at.getUTCFullYear() === Number(year) &&
    at.getUTCMonth() === Number(month) - 1 &&
    at.getUTCDate() === Number(day)
    ? `${year}-${month}-${day}`
    : undefined;
}

const lower = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");
const NUMBER = /^-?\d+(?:\.\d+)?$/;
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The statuses of a record its source withdrew, as a citation may word them. */
const REFUTED = /^(?:refuted|ruled[- ]out|stated[- ]absent)$/;
const codeOf = (written: string) => lower(written).split(/[/#]/).pop() ?? "";

/** Whether a value holds `want` as whole words, not as a fragment of a word. */
function wholeWords(want: string): (value: string) => boolean {
  const before = /^\w/.test(want) ? "(?<!\\w)" : "";
  const after = /\w$/.test(want) ? "(?!\\w)" : "";
  const whole = new RegExp(`${before}${escaped(want)}${after}`);
  return (value) => whole.test(lower(value));
}

/** Whether the record's values of one kind of field hold the given one, compared as that kind. */
function holds(
  kind: keyof Fields,
  given: string,
  values: readonly string[],
): boolean {
  const want = lower(given);
  switch (kind) {
    case "value":
      return values.some((value) =>
        NUMBER.test(want) && NUMBER.test(value.trim())
          ? Number(want) === Number(value)
          : lower(value) === want ||
            (want.length >= 3 &&
              new RegExp(`(^|\\W)${escaped(want)}($|\\W)`).test(lower(value))),
      );
    case "unit":
    case "id":
      return values.some((value) => lower(value) === want);
    case "status": {
      const refuted = values.some((value) => REFUTED.test(codeOf(value)));
      const said = (value: string) =>
        REFUTED.test(codeOf(value)) ? "refuted" : codeOf(value);
      return refuted
        ? REFUTED.test(codeOf(want))
        : values.some((value) => said(value) === said(want));
    }
    case "code":
      return values.some((value) => codeOf(value) === codeOf(want));
    case "name":
      return want.length >= 3 && values.some(wholeWords(want));
    case "text":
      return values.some(wholeWords(want));
    default:
      return values.some((value) => isoDate(value) === isoDate(given));
  }
}

/** Each field the citation gives, the kind of field it is checked against, and how a reader sees it. */
function wantedOf(citation: Citation): [keyof Fields, string, string][] {
  const wanted: [keyof Fields, string, string][] = [];
  if (citation.value !== undefined) {
    wanted.push(["value", String(citation.value), `value ${citation.value}`]);
    if (citation.unit !== undefined)
      wanted.push(["unit", citation.unit, `unit ${citation.unit}`]);
  }
  for (const kind of ["status", "code", "name", "id"] as const) {
    const given = citation[kind];
    if (given !== undefined)
      wanted.push([kind, String(given), `${kind} ${given}`]);
  }
  if (citation.date !== undefined && isoDate(citation.date) !== undefined) {
    const kind = citation.dateKind ?? "when";
    wanted.push([
      kind,
      citation.date,
      `${kind === "when" ? "date" : kind} ${citation.date}`,
    ]);
  }
  if (
    citation.quote !== undefined &&
    citation.quote.trim().split(/\s+/).length >= 2
  )
    wanted.push(["text", citation.quote, `quote ${citation.quote}`]);
  return wanted;
}

/** What a record says, in one line a reader can check by eye. */
export function summary(fields: Fields): string {
  const parts: string[] = [];
  if (fields.name.length > 0) parts.push(fields.name[0]!);
  if (fields.value.length > 0)
    parts.push(
      `value ${fields.value.slice(0, 2).join(" / ")}${fields.unit[0] ? ` ${fields.unit[0]}` : ""}`,
    );
  if (fields.status.length > 0)
    parts.push(`status ${[...new Set(fields.status)].slice(0, 2).join(", ")}`);
  const dated = (label: string, values: readonly string[]) => {
    const day = values.map(isoDate).find(Boolean);
    if (day !== undefined) parts.push(`${label} ${day}`);
  };
  dated("on", fields.when);
  dated("ended", fields.end);
  if (parts.length === 0 && fields.text.length > 0)
    parts.push(lower(fields.text[0]!).slice(0, 160));
  return parts.join(" · ");
}

/** Whether a citation points at a record whose own fields say what the citation gives. */
export async function checkCitation(
  citation: Citation,
  source: Source,
): Promise<Verdict> {
  const wanted = wantedOf(citation);
  if (wanted.length === 0)
    return { ok: false, reason: "nothing to check", missing: [] };
  const pointed = await source.at(citation.cite);
  if (pointed === undefined)
    return { ok: false, reason: "no such record", missing: [] };
  const shows = summary(pointed.fields);
  const missing = wanted
    .filter(([kind, given]) => !holds(kind, given, pointed.fields[kind]))
    .map(([, , label]) => label);
  if (missing.length === 0) return { ok: true, shows };
  const foundAt = (pointed.others ?? [])
    .filter(({ fields }) =>
      wanted.every(([kind, given]) => holds(kind, given, fields[kind])),
    )
    .map(({ line }) => line);
  return foundAt.length > 0
    ? { ok: false, reason: "not at that line", missing, foundAt, shows }
    : { ok: false, reason: "says otherwise", missing, shows };
}

function sameInput(a: unknown, b: unknown): boolean {
  if (
    typeof a !== "object" ||
    a === null ||
    typeof b !== "object" ||
    b === null
  )
    return a === b;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) =>
      sameInput(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
      ),
    )
  );
}

/** A code without the system or the IRI it is written with, as every form of it holds it. */
const bareCode = (code: string) =>
  lower(code)
    .split(/[/#]/)
    .pop()!
    .replace(/^[a-z][a-z0-9]*:/, "");

/** Whether `text` mentions any of an absence's codes (as a whole code) or words. */
export function mentions(text: string, match: Absence["match"]): boolean {
  const said = text.toLowerCase();
  return (
    (match.codes ?? []).some((code) =>
      new RegExp(`(^|[^\\w.-])${escaped(bareCode(code))}($|[^\\w-])`).test(
        said,
      ),
    ) ||
    (match.terms ?? []).some(
      (term) => term.trim() !== "" && said.includes(term.toLowerCase()),
    )
  );
}

/** The latest date a text writes, as YYYY-MM-DD; undefined when it writes none. */
function latestDate(text: string): string | undefined {
  const days = [
    ...text.matchAll(/\b\d{4}-\d{2}-\d{2}|\b\d{8}(?:\d{4}(?:\d{2})?)?(?!\d)/g),
    ...text.matchAll(WORDED_DATE),
  ]
    .map(([whole]) => isoDate(whole))
    .filter((day): day is string => day !== undefined);
  return [...days, ...partialDates(text)].sort().pop();
}

/** The last day of each partial date a text writes (a C-CDA value of YYYY or YYYYMM, an ISO YYYY-MM): it is the whole period, so it may be any day of it. */
function partialDates(text: string): string[] {
  const periods = [
    ...[
      ...text.matchAll(
        /<(?:\w+:)?(?:effectiveTime|time|low|high|center)\b[^>]*?\bvalue="(\d{4})(\d{2})?"/g,
      ),
    ].map(([, year, month]) => [year!, month] as const),
    ...[
      ...text.matchAll(
        /(?<![\d-])(19\d\d|20\d\d|2100)-(0[1-9]|1[0-2])(?![\d-])/g,
      ),
    ].map(([, year, month]) => [year!, month] as const),
  ];
  return periods.flatMap(([year, month]) => {
    if (Number(year) < 1900 || Number(year) > 2100) return [];
    if (month === undefined) return [`${year}-12-31`];
    if (Number(month) < 1 || Number(month) > 12) return [];
    const last = new Date(Date.UTC(Number(year), Number(month), 0));
    return [`${year}-${month}-${String(last.getUTCDate()).padStart(2, "0")}`];
  });
}

/** Whether something mentioning the absence counts against it: it is dated on or after its day, or has no date. */
const countsAgainst = (
  text: string,
  match: Absence["match"],
  dated: string = text,
) => {
  if (!mentions(text, match)) return false;
  if (match.after === undefined) return true;
  const latest = latestDate(dated);
  return latest === undefined || latest >= match.after;
};

/** A status that withdraws a record: what it says was not so, so it is no presence. */
const RETRACTED =
  /^(refuted|ruled[- ]out|stated[- ]absent|entered-in-error|nullified|negated)$/i;

/** A record without what says when it was written or retrieved, not when the clinical thing happened: FHIR meta, a C-CDA author, informant or authenticator. */
function clinicalText(fragment: string, json: boolean): string {
  if (!json)
    return fragment.replace(
      /<((?:\w+:)?(?:author|informant|dataEnterer|authenticator|legalAuthenticator))\b[^>]*>[\s\S]*?<\/\1>/g,
      "",
    );
  try {
    return JSON.stringify(
      JSON.parse(fragment, (key, value: unknown) =>
        key === "meta" ? undefined : value,
      ),
    );
  } catch {
    return fragment;
  }
}

/** The fields of a pod row that say where it came from, not what it records: a retrieval date is not the record's. */
const PROVENANCE = new Set(["id", "entry", "sources"]);

/** An entry as the pod's facts tell it, for what a list's row leaves out: the name each of its records gives it. */
export interface NamedEntry {
  readonly entry: string;
  /** The kinds whose entries are named by its field: a dispense's name is a medication's. */
  readonly kinds: readonly string[];
  readonly names: readonly string[];
  readonly codes: readonly string[];
  readonly negative: boolean;
  /** The last day its facts write. */
  readonly latest?: string;
}

/** The kind words of the entries whose name a field is. */
const NAMES: Readonly<Record<string, readonly string[]>> = {
  allergenName: ["allergy"],
  conditionName: ["condition"],
  drugName: ["medication", "dispense"],
  vaccineName: ["immunization"],
  procedureName: ["procedure"],
  testName: ["lab-result", "observation"],
};

/**
 * Each entry of a pod's facts by the names and codes its records give it, those that say no left out of one that says
 * yes. A family history is none: it says nothing of the person.
 */
export function namedEntries(
  facts: readonly Readonly<Record<string, string>>[],
): NamedEntry[] {
  const byEntry = new Map<string, Readonly<Record<string, string>>[]>();
  for (const row of facts) {
    const had = byEntry.get(row.entry!);
    if (had === undefined) byEntry.set(row.entry!, [row]);
    else had.push(row);
  }
  return [...byEntry].flatMap(([entry, all]) => {
    if (relativeOf(entryFieldRows(all)) !== undefined) return [];
    const rows = sayingYes(all);
    const held = entryHeld(rows);
    const names = held.filter((it) => it.kind === "name");
    const latest = latestDate(rows.map(({ value }) => value).join("\n"));
    return {
      entry,
      kinds: names.flatMap(({ name }) => NAMES[name ?? ""] ?? []),
      names: names.map(({ value }) => value),
      codes: held.flatMap(({ kind, value }) => (kind === "code" ? value : [])),
      negative: negativesOf(entryFieldRows(rows)).length > 0,
      ...(latest === undefined ? {} : { latest }),
    };
  });
}

/** What of a list tells against an absence: an entry the person has, or one that says no and names the thing. */
type Against = "held" | "says no" | undefined;

/**
 * What a list's rows hold of what an absence says is not there. Each row is read alone, without the fields that say where
 * it came from, and with the names and codes its entry's other records give it (`pod`). A code is found on an entry of
 * any kind. Each term is judged by its own kind: one that names a kind by entries of it, and by those of another whose
 * name says it ("Allergy to peanut", a condition); one that names none by every entry; one that is only a kind's word is
 * held by any entry of it the person has. A search by name is asked for what is like the thing, so every entry it returns
 * that the person has counts. An entry of the pod that the list did not show is judged the same way, by what its facts
 * say, so a thing listed under another kind or another record's name is found.
 */
function rowsHold(
  call: Ran,
  match: Absence["match"],
  pod: readonly NamedEntry[],
): Against {
  const sought = soughtBy(match);
  const q = String(call.input["q"] ?? "").toLowerCase();
  const named = new Map(pod.map((it) => [it.entry, it]));
  const judged = (
    row: Record<string, unknown>,
    known: NamedEntry | undefined,
    terms: readonly Sought[],
    searched: boolean,
  ): Against => {
    const own = Object.fromEntries(
      Object.entries(row).filter(([name]) => !PROVENANCE.has(name)),
    );
    const written = JSON.stringify(own);
    const latest = latestDate(written);
    if (
      match.after !== undefined &&
      latest !== undefined &&
      latest < match.after
    )
      return undefined;
    const no = own["negative"] === true;
    // An older run's rows say it by their status alone.
    if (!no && RETRACTED.test(String(own["status"] ?? ""))) return undefined;
    if (!no && searched) return "held";
    const against = no ? "says no" : "held";
    const codes = [written, ...(known?.codes ?? [])].join("\n");
    if (mentions(codes, { codes: match.codes ?? [] })) return against;
    const kind = own["kind"];
    const said = kindsSaid([own["name"], ...(known?.names ?? [])].join("\n"));
    const itsOwn = terms.filter(
      ({ among }) =>
        among.length === 0 ||
        typeof kind !== "string" ||
        among.some((it) => it === kind || said.has(it)),
    );
    if (itsOwn.length === 0) return undefined;
    if (!no && mentions(written, { terms: match.terms ?? [] })) return "held";
    const text = plainWords([written, ...(known?.names ?? [])].join("\n"));
    return itsOwn.some(({ among, names }) =>
      names.length > 0
        ? names.some((name) => text.includes(name))
        : !no &&
          (typeof kind === "string"
            ? among.length > 0
            : among.some((it) => kindsSaid(written).has(it))),
    )
      ? against
      : undefined;
  };
  const rows = listOf(call.answer) ?? [];
  const found = rows.map((row) => {
    const own = (row ?? {}) as Record<string, unknown>;
    return judged(own, named.get(String(own["id"])), sought, q !== "");
  });
  const listed = new Set(
    rows.map((row) => (row as { id?: unknown } | null)?.id),
  );
  const asked = call.input["kind"];
  for (const it of pod) {
    if (listed.has(it.entry)) continue;
    const askedOf = asked === undefined || it.kinds.includes(String(asked));
    found.push(
      judged(
        {
          // The list shows every entry of its own kind, so one it left out is of the other its name may be of.
          kind: it.kinds.find((kind) => kind !== asked) ?? it.kinds[0] ?? "",
          date: it.latest,
          ...(it.negative ? { negative: true } : {}),
        },
        it,
        // A term that names no kind is of the kind the list was asked for.
        askedOf ? sought : sought.filter(({ among }) => among.length > 0),
        q !== "" &&
          askedOf &&
          it.names.some((name) => name.toLowerCase().includes(q)),
      ),
    );
  }
  return found.find((it) => it === "held") ?? found.find((it) => it);
}

/** Whether a document holds what an absence says is not there: any of its records, or, with no date bound, its text; a withdrawn record holds nothing. */
function documentHolds(text: string, match: Absence["match"]): boolean {
  const json = /^\s*[{[]/.test(text);
  const records = json ? jsonRecords(text) : ccdaRecords(text);
  const withdrawn = records.filter((it) =>
    it.fields.status.some((status) => RETRACTED.test(status)),
  );
  if (match.after === undefined) {
    let kept = "";
    let at = 0;
    for (const { from, to } of withdrawn.sort((x, y) => x.from - y.from)) {
      if (from < at) continue;
      kept += text.slice(at, from);
      at = to;
    }
    return mentions(kept + text.slice(at), match);
  }
  const live = records.filter((it) => !withdrawn.includes(it));
  return records.length === 0
    ? countsAgainst(text, match)
    : live.some((it) => {
        const fragment = text.slice(it.from, it.to);
        return countsAgainst(fragment, match, clinicalText(fragment, json));
      });
}

const lookedFor = ({ match: { codes = [], terms = [] } }: Absence) =>
  [...codes, ...terms].some((it) => it.trim() !== "");

/**
 * Whether an answer holds every row there is: a page asked from a `cursor` or with a `next` was cut short, and so was
 * one with fewer rows than its total.
 */
function whole(call: Ran): boolean {
  const cursor = call.input["cursor"];
  if (cursor !== undefined && cursor !== null) return false;
  try {
    const value = JSON.parse(call.answer) as {
      total?: unknown;
      rows?: unknown;
      next?: unknown;
    };
    if (value.next !== undefined && value.next !== null) return false;
    return !(
      typeof value.total === "number" &&
      Array.isArray(value.rows) &&
      value.total > value.rows.length
    );
  } catch {
    return true;
  }
}

/** The rows of an answer that is a list; undefined for an error, one entry or words that are no JSON. */
function listOf(answer: string): readonly unknown[] | undefined {
  try {
    const { rows, items = rows } = (JSON.parse(answer) ?? {}) as {
      rows?: unknown;
      items?: unknown;
    };
    return Array.isArray(items) ? items : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The calls an absence's query names: those of its tool and input, and when it names a call by number, only that
 * call, which must be one of them. A number the log does not hold for that query names nothing; it never widens to
 * the other calls.
 */
export function callsFor<T extends Call & { readonly call?: number }>(
  calls: readonly T[],
  query: Call & { readonly call?: number },
): T[] {
  return calls.filter(
    (it) =>
      it.tool === query.tool &&
      sameInput(it.input, query.input) &&
      (query.call === undefined || it.call === query.call),
  );
}

/**
 * Whether a pod's absence is backed: it says what it looks for and what it covered, and its query would have listed the
 * thing had the pod held it. That is a `list_entries` of every kind, or of the kind the absence is known to be about,
 * that nothing narrowed, that ran and answered (a refusal backs nothing) with nothing that matches, whole, not cut at a
 * row limit. No other tool lists the entries, and no family history says anything of the person. An entry that says no
 * and names the thing backs none either: it is what the records say of it, and is cited as a fact.
 *
 * `pod` is what the pod's facts say of its entries (`namedEntries`), or null when the caller has none. With null only the
 * list's own rows are checked: not the names and codes a joined entry's other records give it, nor an entry the list did
 * not show because it is of another kind ("Allergy to shellfish", a condition, beside the list of allergies).
 */
export function checkAbsence(
  absence: Absence,
  ran: readonly Ran[],
  tied: Tie | undefined,
  pod: readonly NamedEntry[] | null,
): Backing {
  const { query } = absence;
  const match = heldTo(absence, tied);
  const no = (reason: string): Backing => ({ backed: false, reason });
  if (!lookedFor(absence)) return no("nothing to look for");
  if (absence.coverage.trim() === "") return no("no coverage");
  if (query === undefined) return no("no query");
  const asked = query.input["kind"];
  const about = kindOf(match, tied);
  if (query.tool !== "list_entries" || (asked !== undefined && asked !== about))
    return no(
      `not a list that would show it: ask list_entries with no "kind", or with ${
        about === undefined
          ? 'the kind every one of "terms" names ("penicillin allergy" names allergy)'
          : `"kind": "${about}"`
      }`,
    );
  if (narrowed(query.input, match)) return no("query narrowed");
  const calls = callsFor(ran, query);
  if (calls.length === 0)
    return no(query.call === undefined ? "query not run" : "no such call");
  const answered = calls.filter((call) => call.ok && listOf(call.answer));
  if (answered.length === 0) return no("query refused");
  const against = answered.map((call) => rowsHold(call, match, pod ?? []));
  if (against.includes("held")) return no("query found it");
  if (against.includes("says no"))
    return no(
      'an entry with "negative": true names it: cite that entry as a fact, with field "status"',
    );
  return answered.some(whole) ? { backed: true } : no("query cut short");
}

/**
 * Whether a records absence is backed: it says what it looks for and what it covered, names its sources, each was
 * read (`downloads.read`), and none of them holds what it says is absent.
 */
export async function checkRecordsAbsence(
  absence: Absence,
  downloads: {
    /** Every file that could hold what is absent. */
    readonly files: readonly string[];
    /** The files that were read. */
    readonly read: readonly string[];
    /** A file's text. */
    readonly text: (file: string) => Promise<string>;
  },
  tied?: Tie,
): Promise<Backing> {
  const { files, read, text } = downloads;
  const match = heldTo(absence, tied);
  if (!lookedFor(absence))
    return { backed: false, reason: "nothing to look for" };
  if (absence.coverage.trim() === "")
    return { backed: false, reason: "no coverage" };
  const sources = absence.sources ?? files;
  const left = files.filter((file) => !sources.includes(file));
  if (left.length > 0)
    return { backed: false, reason: `sources leave out: ${left.join(", ")}` };
  const unread = sources.filter((file) => !read.includes(file));
  if (unread.length > 0)
    return { backed: false, reason: `source not read: ${unread.join(", ")}` };
  const holding: string[] = [];
  for (const file of sources)
    if (documentHolds(await text(file), match)) holding.push(file);
  return holding.length > 0
    ? { backed: false, reason: `records hold it: ${holding.join(", ")}` }
    : { backed: true };
}

// ---- Reading records ----------------------------------------------------------------------------------------------

export const asArray = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : value === undefined ? [] : [value];
const str = (value: unknown) =>
  typeof value === "string" ||
  typeof value === "number" ||
  typeof value === "boolean"
    ? String(value)
    : undefined;
const push = (into: string[], value: unknown) => {
  const text = str(value);
  if (text !== undefined) into.push(text);
};

/** The short name of a code system, as system:code writes it, by how a FHIR coding (its URL) or a C-CDA code (its OID) names it. */
const SYSTEMS: Readonly<Record<string, string>> = {
  "http://loinc.org": "loinc",
  "2.16.840.1.113883.6.1": "loinc",
  [`${new URL(codeStems.SNOMEDCT).origin}/sct`]: "snomed",
  "2.16.840.1.113883.6.96": "snomed",
  "http://www.nlm.nih.gov/research/umls/rxnorm": "rxnorm",
  "2.16.840.1.113883.6.88": "rxnorm",
  "http://hl7.org/fhir/sid/cvx": "cvx",
  "2.16.840.1.113883.12.292": "cvx",
  "http://hl7.org/fhir/sid/icd-10-cm": "icd10cm",
  "2.16.840.1.113883.6.90": "icd10cm",
  "http://www.ama-assn.org/go/cpt": "cpt",
  "2.16.840.1.113883.6.12": "cpt",
};

/**
 * A code, and beside it system:code when the record names its system, so a citation may give
 * either; a system the record does not name, or one not listed, gives no second form.
 */
function pushCode(into: string[], code: unknown, system: unknown): void {
  push(into, code);
  const bare = str(code);
  const name = SYSTEMS[(str(system) ?? "").replace(/\/$/, "")];
  if (bare !== undefined && name !== undefined) into.push(`${name}:${bare}`);
}

/** A pod's code IRI as system:code; undefined for a value that is no code IRI. */
export function shownCode(iri: string): string | undefined {
  const plain = iri.replace(/^https:/, "http:");
  for (const [name, stem] of Object.entries(codeStems)) {
    const prefix = stem.replace(/^https:/, "http:");
    if (!plain.startsWith(prefix)) continue;
    const code = plain.slice(prefix.length);
    if (code === "" || code.includes("/")) return undefined;
    const own = /\/codes\/([^/]+)\/$/.exec(stem)?.[1];
    return `${own ?? SHOWN_AS[name] ?? name.toLowerCase()}:${code}`;
  }
  return undefined;
}

/** The short name of a code system whose stem does not end in its name. */
const SHOWN_AS: Readonly<Record<string, string>> = { SNOMEDCT: "snomed" };

/** A CodeableConcept's codes into `code`, and its text and displays into each of `kinds`. */
function concept(
  into: Mutable,
  kinds: readonly ("value" | "name" | "status")[],
  value: unknown,
): void {
  const { text, coding } = (value ?? {}) as {
    text?: unknown;
    coding?: unknown;
  };
  for (const kind of kinds) push(into[kind], text);
  for (const one of asArray(coding)) {
    const { code, display, system } = one as {
      code?: unknown;
      display?: unknown;
      system?: unknown;
    };
    pushCode(into.code, code, system);
    for (const kind of kinds) {
      push(into[kind], display);
      if (kind !== "name") push(into[kind], code);
    }
  }
}

/** HL7's extension for when a condition was first asserted, which R4's Condition has no element for. */
const ASSERTED_DATE =
  "http://hl7.org/fhir/StructureDefinition/condition-assertedDate";

/** A FHIR resource's fields: its value[x], status, codes, names, ids, clinical dates and text; never meta or ranges. */
export function fhirFields(r: Record<string, unknown>): Fields {
  const f = fresh();
  const values = (holder: Record<string, unknown>) => {
    const { value, unit, code } = (holder.valueQuantity ?? {}) as Record<
      string,
      unknown
    >;
    push(f.value, value);
    push(f.unit, unit);
    push(f.unit, code);
    if (holder.valueCodeableConcept !== undefined)
      concept(f, ["value"], holder.valueCodeableConcept);
    for (const key of [
      "valueString",
      "valueBoolean",
      "valueInteger",
      "valueDateTime",
    ])
      push(f.value, holder[key]);
  };
  values(r);
  for (const component of asArray(r.component))
    values(component as Record<string, unknown>);
  push(f.status, r.status);
  for (const key of ["clinicalStatus", "verificationStatus"])
    concept(f, ["status"], r[key]);
  for (const key of ["code", "medicationCodeableConcept", "vaccineCode"])
    concept(f, ["name"], r[key]);
  for (const name of asArray(r.name)) {
    const { text, family, given } = (name ?? {}) as Record<string, unknown>;
    for (const part of [text, family, ...asArray(given)]) push(f.name, part);
    const whole = [...asArray(given), family]
      .map(str)
      .filter(Boolean)
      .join(" ");
    if (whole !== "") f.name.push(whole);
  }
  push(f.id, r.id);
  push(f.value, r.gender);
  push(f.value, r.deceasedBoolean);
  push(f.end, r.deceasedDateTime);
  for (const identifier of asArray(r.identifier))
    push(f.id, (identifier as { value?: unknown }).value);
  for (const key of [
    "effectiveDateTime",
    "performedDateTime",
    "occurrenceDateTime",
    "onsetDateTime",
    "authoredOn",
    "birthDate",
  ])
    push(f.when, r[key]);
  push(f.start, r.onsetDateTime);
  const period = (value: unknown) =>
    (value ?? {}) as { start?: unknown; end?: unknown };
  for (const key of ["effectivePeriod", "performedPeriod", "onsetPeriod"]) {
    const { start, end } = period(r[key]);
    push(f.when, start);
    push(f.start, start);
    push(f.end, end);
  }
  push(f.end, r.abatementDateTime);
  push(f.expires, r.expirationDate);
  push(f.end, period(r.abatementPeriod).end);
  // Each of these is its own kind of date: `authoredOn` is when a request was written (`when`, above), and a request's
  // validity period is when it may be dispensed, neither a time the medicine was taken nor the time it was recorded.
  push(f.recorded, r.recordedDate);
  push(f.recorded, r.recorded);
  push(f.issued, r.issued);
  push(f.stated, r.dateAsserted);
  for (const one of asArray(r.extension)) {
    const { url, valueDateTime } = (one ?? {}) as Record<string, unknown>;
    if (url === ASSERTED_DATE) push(f.stated, valueDateTime);
  }
  if (r.resourceType === "DocumentReference") push(f.indexed, r.date);
  push(f.text, r.conclusion);
  push(f.text, r.valueString);
  push(f.text, r.description);
  push(f.text, r.patientInstruction);
  for (const key of ["dosageInstruction", "dosage"])
    for (const dose of asArray(r[key])) {
      const { text, patientInstruction } = (dose ?? {}) as Record<
        string,
        unknown
      >;
      push(f.text, text);
      push(f.text, patientInstruction);
    }
  for (const reaction of asArray(r.reaction)) {
    const { description, note } = (reaction ?? {}) as Record<string, unknown>;
    push(f.text, description);
    for (const one of asArray(note))
      push(f.text, (one as { text?: unknown }).text);
  }
  for (const note of asArray(r.note))
    push(f.text, (note as { text?: unknown }).text);
  const div = str((r.text as { div?: unknown } | undefined)?.div);
  if (div !== undefined) f.text.push(div.replace(/<[^>]+>/g, " "));
  return f;
}

const attribute = (tag: string, name: string) =>
  new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

/** HL7 v3 ActMood's intent, plan and request moods, and appointment: an act in one is planned, not done. */
const PLANNED_MOODS = /^(INT|RQO|PRP|ARQ|PRMS|APT)$/;
/** C-CDA's Immunization Activity and Planned Immunization Activity. */
const IMMUNIZATION =
  /<(?:\w+:)?templateId\b[^>]*\broot="2\.16\.840\.1\.113883\.10\.20\.22\.4\.(?:52|120)"/;

/** Whether a visit's own status is held, which C-CDA on FHIR reads as planned: "intent to execute has been suspended". */
const heldVisit = (xml: string): boolean =>
  /<(?:\w+:)?statusCode\b[^>]*\bcode="held"/.test(
    xml.split(/<(?:\w+:)?entryRelationship\b/, 1)[0]!,
  );

/** Whether a record's element is a procedure, a visit or an immunization in a planned mood, or a held visit. */
function plannedAct(xml: string): boolean {
  const open = /^<(?:\w+:)?(\w+)\b[^>]*>/.exec(xml);
  if (open?.[1] === "encounter" && heldVisit(xml)) return true;
  return (
    open !== null &&
    PLANNED_MOODS.test(attribute(open[0], "moodCode") ?? "") &&
    (open[1] === "procedure" ||
      open[1] === "encounter" ||
      (open[1] === "substanceAdministration" && IMMUNIZATION.test(xml)))
  );
}

/** A C-CDA entry's fields, its reference ranges left out: value, unit, statusCode, codes, names, ids, times, text. */
function ccdaFields(xml: string): Fields {
  const f = fresh();
  const own = xml.replace(
    /<(\w+:)?referenceRange\b[\s\S]*?<\/(\w+:)?referenceRange>/g,
    "",
  );
  const tags = (name: string) =>
    [...own.matchAll(new RegExp(`<(?:\\w+:)?(?:${name})\\b[^>]*>`, "g"))].map(
      ([tag]) => tag,
    );
  for (const tag of tags("value")) {
    for (const name of ["value", "code", "displayName"])
      push(f.value, attribute(tag, name));
    push(f.unit, attribute(tag, "unit"));
  }
  for (const [, text] of own.matchAll(
    /<(?:\w+:)?value\b[^>]*>([^<]+)<\/(?:\w+:)?value>/g,
  ))
    f.value.push(text!.trim());
  for (const tag of tags("statusCode")) push(f.status, attribute(tag, "code"));
  if (attribute(/^<[^>]*>/.exec(own)?.[0] ?? "", "negationInd") === "true")
    f.status.push("negated");
  for (const tag of tags("code|translation"))
    pushCode(f.code, attribute(tag, "code"), attribute(tag, "codeSystem"));
  for (const tag of tags("\\w+")) push(f.name, attribute(tag, "displayName"));
  for (const [, text] of own.matchAll(
    /<(?:\w+:)?(?:originalText|name)\b[^>]*>([^<]+)</g,
  ))
    f.name.push(text!.trim());
  for (const tag of tags("id")) push(f.id, attribute(tag, "extension"));
  // A planned act's times are when it is meant to happen, not when anything was done or ran.
  const planned = plannedAct(own);
  for (const tag of tags("effectiveTime|birthTime"))
    push(planned ? f.planned : f.when, attribute(tag, "value"));
  for (const tag of tags("low")) {
    push(planned ? f.planned : f.when, attribute(tag, "value"));
    if (!planned) push(f.start, attribute(tag, "value"));
  }
  for (const tag of tags("high"))
    push(planned ? f.planned : f.end, attribute(tag, "value"));
  for (const [, time] of own.matchAll(AUTHOR_TIME)) push(f.recorded, time);
  for (const [, text] of own.matchAll(
    /<(?:\w+:)?text\b[^>]*>([\s\S]*?)<\/(?:\w+:)?text>/g,
  ))
    f.text.push(text!.replace(/<[^>]+>/g, " "));
  return f;
}

/** The time an author of a C-CDA entry or document wrote it. */
const AUTHOR_TIME =
  /<(?:\w+:)?author\b[^>]*>(?:\s*<(?:\w+:)?(?!time\b)\w+\b[^>]*\/>)*\s*<(?:\w+:)?time\b[^>]*\bvalue="([^"]*)"/g;

/** The author time of a C-CDA document's header, which every entry without an author of its own takes. */
function documentTime(xml: string): string | undefined {
  const body = xml.search(/<(?:\w+:)?(?:component|structuredBody)\b/);
  return [
    ...(body < 0 ? xml : xml.slice(0, body)).matchAll(AUTHOR_TIME),
  ][0]?.[1];
}

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};
const plain = (xml: string) =>
  xml
    .replace(/<[^>]+>/g, " ")
    .replace(
      /&(amp|lt|gt|quot|apos);/g,
      (_all, name: string) => ENTITIES[name] ?? "",
    )
    .replace(/\s+/g, " ")
    .trim();

const WORDED_DATE =
  /\b(?:January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}, \d{4}|\b\d{4}-\d{2}-\d{2}\b/g;
/**
 * What ends the words before "ruled out" when the clause does not say it was: a negator or a modal, then at most
 * "not", "yet", "have", "has", "had", "be", "been" or "to".
 */
const NOT_RULED_OUT =
  /(?:\b(?:not|never|yet|cannot|unable to|should|must|needs? to|to|could|can|may|might|will|would)|n't)(?:\s+(?:not|yet|have|has|had|be|been|to))*\s*$/i;
const STATUS_WORDS =
  /\b(active|completed|stopped|discontinued|inactive|aborted|expired|resolved|final|refuted|ruled out|cancelled|nullified|entered[- ]in[- ]error)\b/gi;

/**
 * A line of a document's narrative, a table row or a list item: its cells (a cell holding one number, with or without
 * a unit, is a value; a range is not), its words, the dates it writes (from or started, a start; stopped, discontinued
 * or ended, an end), its status words and its id.
 */
function narrativeFields(xml: string): Fields {
  const f = fresh();
  const text = plain(xml);
  f.text.push(text);
  const cells = [
    ...xml.matchAll(/<(?:\w+:)?td\b[^>]*>([\s\S]*?)<\/(?:\w+:)?td>/g),
  ].map(([, cell]) => plain(cell!));
  for (const cell of cells) {
    f.name.push(cell);
    const number = /^(-?\d+(?:\.\d+)?)(?:\s+([^\s(]+))?(?:\s*\(.*\))?$/.exec(
      cell,
    );
    if (number !== null) {
      f.value.push(number[1]!);
      if (number[2] !== undefined) f.unit.push(number[2]);
    } else if (!/\d\s*-\s*\d/.test(cell))
      f.value.push(cell.replace(/\s*\(.*\)$/, ""));
  }
  for (const [, content] of xml.matchAll(
    /<(?:\w+:)?content\b[^>]*>([\s\S]*?)<\/(?:\w+:)?content>/g,
  ))
    f.name.push(plain(content!));
  if (cells.length === 0) {
    f.name.push(text);
    // A result written as prose ("eGFR (CKD-EPI 2021) 61 mL/min/{1.73_m2}, reference >=60 …"): the numbers with a unit
    // before its reference range are its value; the range and the dates after it are not.
    const result = text.split(/\breference\b/i)[0]!;
    for (const [, number, unit] of result.matchAll(
      /(?<![\w.])(-?\d+(?:\.\d+)?)\s+([A-Za-z%[{][^\s,;()]*)/g,
    )) {
      if (
        /^(January|February|March|April|May|June|July|August|September|October|November|December)$/.test(
          unit!,
        )
      )
        continue;
      f.value.push(number!);
      f.unit.push(unit!);
    }
  }
  for (const match of text.matchAll(WORDED_DATE)) {
    f.when.push(match[0]);
    const before = text
      .slice(Math.max(0, match.index - 24), match.index)
      .toLowerCase();
    if (/(from|started|since|start date)\s*$/.test(before))
      f.start.push(match[0]);
    if (
      /(stopped|discontinued|ended|until|expired|end date)\s*(on\s*)?$/.test(
        before,
      )
    )
      f.end.push(match[0]);
    if (
      /(?<![\w-])(?<!\b(?:not|never|no)\s+)(reported|recorded|documented)\s*(on\s*)?,?\s*$/.test(
        before,
      )
    )
      f.recorded.push(match[0]);
  }
  for (const segment of cells.length > 0 ? cells : [text])
    for (const match of segment.matchAll(STATUS_WORDS)) {
      const before = segment.slice(0, match.index).split(/[;.]/).pop()!;
      const after = segment.slice(match.index + match[0].length);
      if (
        (/^ruled out$/i.test(match[0])
          ? NOT_RULED_OUT.test(before)
          : /\b(not|no|never|without)\b/i.test(before)) ||
        /^[\s:?\-(=]*(none|no|not|nil|n\/a|false)(?!\w)/i.test(after)
      )
        continue;
      f.status.push(match[0].toLowerCase().replace(/[- ]/g, "-"));
    }
  const id = /\sID="([^"]+)"/.exec(xml)?.[1];
  if (id !== undefined) f.id.push(id);
  return f;
}

/** The elements of a narrative a line of it is: a table row, a list item, a paragraph. */
const NARRATIVE_ELEMENTS = new Set(["tr", "item", "paragraph"]);

/** The elements a C-CDA entry is, when an entry or an organizer's component holds them. */
const RECORD_ELEMENTS = new Set([
  "observation",
  "substanceAdministration",
  "procedure",
  "act",
  "encounter",
  "supply",
]);

export interface Span {
  readonly from: number;
  readonly to: number;
  readonly fields: Fields;
}

/** The line, from 1, of the character at `offset`, given each line's start. */
export function lineAt(starts: readonly number[], offset: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (starts[mid]! <= offset) low = mid;
    else high = mid - 1;
  }
  return low + 1;
}

/** A C-CDA document's records: each entry's act, and each result of an organizer, with its span. */
export function ccdaRecords(xml: string): Span[] {
  const spans: Span[] = [];
  const written = documentTime(xml);
  const recorded = (fields: Fields): Fields =>
    fields.recorded.length > 0 || written === undefined
      ? fields
      : { ...fields, recorded: [written] };
  const stack: {
    name: string;
    from: number;
    record: boolean;
    narrative: boolean;
  }[] = [];
  for (const match of xml.matchAll(
    /<!--[\s\S]*?-->|<(\/?)(?:\w+:)?(\w+)\b[^>]*?(\/?)>/g,
  )) {
    const [whole, closing, name, selfClosing] = match;
    if (name === undefined || whole.startsWith("<?")) continue;
    if (closing === "/") {
      const open = stack.pop();
      if (open?.record === true || open?.narrative === true) {
        const to = match.index + whole.length;
        const fragment = xml.slice(open.from, to);
        spans.push({
          from: open.from,
          to,
          fields: recorded(
            open.record ? ccdaFields(fragment) : narrativeFields(fragment),
          ),
        });
      }
      continue;
    }
    if (selfClosing === "/") continue;
    const parent = stack[stack.length - 1]?.name;
    stack.push({
      name,
      from: match.index,
      record:
        ((RECORD_ELEMENTS.has(name) &&
          (parent === "entry" || parent === "component")) ||
          name === "patientRole") &&
        !stack.some((it) => it.record),
      narrative:
        NARRATIVE_ELEMENTS.has(name) &&
        !stack.some((it) => it.record || it.narrative),
    });
  }
  return spans;
}

/** A JSON file's FHIR resources, each with its span: the objects that carry a resourceType other than Bundle. */
export function jsonRecords(text: string): Span[] {
  const spans: Span[] = [];
  const stack: number[] = [];
  let inString = false;
  for (let at = 0; at < text.length; at++) {
    const char = text[at];
    if (inString) {
      if (char === "\\") at++;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") stack.push(at);
    else if (char === "}") {
      const from = stack.pop();
      if (from === undefined) continue;
      const body = text.slice(from, at + 1);
      if (!body.includes('"resourceType"')) continue;
      try {
        const value = JSON.parse(body) as Record<string, unknown>;
        if (
          typeof value.resourceType === "string" &&
          value.resourceType !== "Bundle"
        )
          spans.push({ from, to: at + 1, fields: fhirFields(value) });
      } catch {
        // not a whole object
      }
    }
  }
  return spans;
}

/** Whether a download holds any record (a FHIR resource, a C-CDA entry or narrative line): a file that could hold what an absence says is not there. */
export function holdsRecords(text: string): boolean {
  return (
    (/^\s*[{[]/.test(text) ? jsonRecords(text) : ccdaRecords(text)).length > 0
  );
}

/** The key of a pod field in `POD_FIELDS`: its local name in the vocabulary's namespace, its prefixed name in Dublin Core or PAV (`dct:issued`). */
function podFieldKey(field: string): string {
  const local = field.split(/[#/:]/).pop() ?? "";
  if (/^(?:dct:|http:\/\/purl\.org\/dc\/terms\/)/.test(field))
    return `dct:${local}`;
  if (/^(?:pav:|http:\/\/purl\.org\/pav\/)/.test(field)) return `pav:${local}`;
  return local;
}

/** The kind of field each pod field is, by its key (`podFieldKey`). */
export const POD_FIELDS: Readonly<Record<string, readonly (keyof Fields)[]>> = {
  resultValueText: ["value"],
  resultValueBoolean: ["value"],
  resultValueDateTime: ["value"],
  resultValueTimeOfDay: ["value"],
  resultValuePeriodStart: ["value"],
  resultValuePeriodEnd: ["value"],
  resultInterpretationText: ["text"],
  observationMethodText: ["text"],
  observationMethodCode: ["code"],
  observationMethodCodeInOtherSystem: ["code"],
  bodySiteText: ["text"],
  bodySiteCode: ["code"],
  bodySiteCodeInOtherSystem: ["code"],
  specimenTypeText: ["name"],
  specimenTypeCode: ["code"],
  specimenTypeCodeInOtherSystem: ["code"],
  specimenCollectedTime: ["when"],
  resultUnitText: ["unit"],
  clinicalStatus: ["status"],
  verificationStatus: ["status"],
  workflowStatus: ["status"],
  prescribedOrReported: ["status"],
  testCode: ["code"],
  conditionCode: ["code"],
  procedureCode: ["code"],
  rxNormCode: ["code"],
  ndcCode: ["code"],
  vaccineCode: ["code"],
  allergenCode: ["code"],
  noneKnownCode: ["code"],
  testName: ["name"],
  conditionName: ["name"],
  drugName: ["name"],
  procedureName: ["name"],
  encounterTypeName: ["name"],
  encounterTypeCode: ["code"],
  encounterPeriodStart: ["when", "start"],
  encounterPeriodEnd: ["end"],
  vaccineName: ["name"],
  allergenName: ["name"],
  resultClinicallyRelevantTime: ["when"],
  procedureDate: ["when"],
  vaccinationOccurrenceTime: ["when"],
  onsetDate: ["when", "start"],
  prescriptionWrittenDate: ["when"],
  medicationUseTime: ["when"],
  assertedDate: ["stated"],
  recordedDate: ["recorded"],
  plannedTime: ["planned"],
  procedureEndDate: ["end"],
  resultClinicallyRelevantEndTime: ["end"],
  reportEffectiveEndTime: ["end"],
  documentServicePeriodEnd: ["end"],
  medicationUseStartDate: ["when", "start"],
  medicationUseEndDate: ["end"],
  abatementDate: ["end"],
  vaccineExpirationDate: ["expires"],
  vaccinationReactionDate: ["when"],
  reportName: ["name"],
  reportCode: ["code"],
  reportCodeInOtherSystem: ["code"],
  reportConclusionCode: ["code"],
  reportEffectiveTime: ["when"],
  "dct:issued": ["issued"],
  reportConclusion: ["text"],
  noteOrDocumentTypeCode: ["code"],
  noteOrDocumentTypeCodeInOtherSystem: ["code"],
  noteOrDocumentTypeName: ["name"],
  noteOrDocumentTitle: ["name"],
  noteOrDocumentDate: ["when"],
  noteOrDocumentIndexedDate: ["indexed"],
  noteOrDocumentDescription: ["text"],
  addedNoteText: ["text"],
  narrativeText: ["text"],
  reactionManifestationText: ["text"],
  reactionManifestationCode: ["code"],
  reactionManifestationCodeInOtherSystem: ["code"],
  reactionDescription: ["text"],
  allergenCodeInOtherSystem: ["code"],
  geneSymbol: ["name"],
  medicationCodeInOtherSystem: ["code"],
  userSelectedCode: ["code"],
  dispensePreparedTime: ["when"],
  dispenseHandedOverTime: ["when"],
  clinvarVariationId: ["id"],
  hgvsCodingDnaExpression: ["code"],
  variantInterpretationDate: ["when"],
  dateOfBirth: ["when"],
  dateOfDeath: ["end"],
  administrativeGender: ["value"],
  deceased: ["value"],
  relationshipToSubjectText: ["name"],
};

/** The values on a part that are still what the record says of the entry, by part and key: a dosage's words. */
const PART_FIELDS: Readonly<Record<string, readonly (keyof Fields)[]>> = {
  "structuredDosage/dosageText": ["text"],
  "batch/batchExpirationDate": ["expires"],
};

const MEMBER_PREFIX = /^(urn:uuid:\S+) /;

/** A value a pod holds of an entry or of the person: the kind of field it is, and the record that states it, if one does. */
export interface Held {
  readonly kind: keyof Fields;
  readonly value: string;
  /** The field it is the value of, and its label when the fact gives one; none for a form of a value made only to be matched. */
  readonly name?: string;
  readonly label?: string;
  /** The member record that states it; none for a value of the entry as a whole, such as a merged result. */
  readonly record?: string;
}

/** The statements by which records of an entry say no (`saysNo`), each with its record: a value on a part is none. */
export const negativesOf = (rows: readonly FieldRow[]): FieldRow[] =>
  rows.filter((row) => row.part === undefined && noInShort(row) !== undefined);

/**
 * An entry's facts as it is read whole: where any of its records says yes, without those of a record that says no, which
 * a person joined to it. What such a record says is read by naming it.
 */
export function sayingYes<T extends Readonly<Record<string, string>>>(
  rows: readonly T[],
): readonly T[] {
  const no = new Set(
    negativesOf(entryFieldRows(rows)).map(({ record }) => record),
  );
  const saysNo = ({ from }: T) =>
    from !== undefined && from !== "" && no.has(from);
  return no.size > 0 &&
    rows.some(
      (row) => row.from !== undefined && row.from !== "" && !saysNo(row),
    )
    ? rows.filter((row) => !saysNo(row))
    : rows;
}

/**
 * The status `entries` words for a record that says no by the statement `row`, of all its record states: a request that
 * a medicine not be taken and a proposal have the class of rule L1, which is never that of their own status but when entered in error.
 */
function entryStatus(
  row: FieldRow,
  own: readonly FieldRow[],
): string | undefined {
  if (row.name === "statedAbsent") return "stated-absent";
  if (row.of !== undefined) return undefined;
  if (row.name !== "doNotPerform" && row.name !== "medicationRequestIntent")
    return undefined;
  return medicationClass(
    (property) =>
      own.find(
        ({ name, record, part }) =>
          part === undefined &&
          record === row.record &&
          `cascade:${name}` === property,
      )?.value,
  );
}

/**
 * What an entry's facts (the store's `allFacts` rows of it) hold, value by value. A record that says no says so first
 * among its statuses, and none of the others says the person has the thing. A value on a part (a dose, a reference bound) is
 * of that part, never of the entry: it is held under no kind, however its field is named, unless `PART_FIELDS` names it.
 */
export function entryHeld(
  rows: readonly Readonly<Record<string, string>>[],
): Held[] {
  const own = entryFieldRows(rows);
  const negatives = negativesOf(own);
  const negative = new Set(negatives.map(({ record }) => record));
  const held: Held[] = negatives.flatMap((row): Held[] => {
    const by = row.record === undefined ? {} : { record: row.record };
    const none = noneKnownWords(row);
    const status = entryStatus(row, own);
    return [
      { kind: "status", value: noInShort(row)!, ...by },
      ...(status === undefined
        ? []
        : [{ kind: "status", value: status, ...by } as const]),
      ...(none === undefined
        ? []
        : [{ kind: "name", value: none, ...by } as const]),
    ];
  });
  // A cancelled visit keeps the period its source gave, which is no time anything took place.
  const calledOff = new Set(
    rows.flatMap((row) =>
      podFieldKey(row.field ?? "") === "workflowStatus" &&
      row.value === "cancelled"
        ? [row.from]
        : [],
    ),
  );
  for (const row of rows) {
    const name = (row.field ?? "").split(/[#/:]/).pop() ?? "";
    if (row.value === undefined) continue;
    if (name.startsWith("encounterPeriod") && calledOff.has(row.from)) continue;
    const value = row.value;
    const key = podFieldKey(row.field ?? "");
    const by =
      row.from === undefined || row.from === "" ? {} : { record: row.from };
    if (readsAsHad({ name, value }) && negative.has(by.record)) continue;
    const shownAs = {
      name,
      ...(row.valueLabel === undefined || row.valueLabel === ""
        ? {}
        : { label: row.valueLabel }),
    };
    const kinds =
      row.part === undefined || row.part === ""
        ? POD_FIELDS[key]
        : PART_FIELDS[`${row.part}/${key}`];
    for (const kind of kinds ?? []) {
      held.push({ kind, value, ...shownAs, ...by });
      const shown = kind === "code" ? shownCode(value) : undefined;
      if (shown !== undefined) held.push({ kind: "code", value: shown, ...by });
    }
  }
  // A relationship stated by code alone still names whose values these are.
  const relative = relativeOf(own);
  if (relative !== undefined && !held.some((it) => it.kind === "name"))
    held.push({
      kind: "name",
      name: "relationshipToSubject",
      value: relative,
    });
  return held;
}

/** The fields that among a pod's entries only a family history states. */
const OF_A_RELATIVE = new Set([
  "familyHistoryStatus",
  "familyMemberCondition",
  "relationshipToSubject",
  "relationshipToSubjectText",
  "dateOfBirth",
  "dateOfDeath",
  "deceased",
  "administrativeGender",
]);

/**
 * Whose an entry's values are, when it is a family history: the relationship in words, else the label of its code, else
 * "A relative"; undefined for any other entry, whose values are the person's.
 */
export function relativeOf(rows: readonly FieldRow[]): string | undefined {
  const own = rows.filter((row) => row.part === undefined);
  if (!own.some((row) => OF_A_RELATIVE.has(row.name))) return undefined;
  return (
    own.find((row) => row.name === "relationshipToSubjectText")?.value ??
    own.find((row) => row.name === "relationshipToSubject" && row.label)
      ?.label ??
    "A relative"
  );
}

/** A fact of an entry: a field's local name and value, the part it sits on if it sits on one, and the record that states it. */
export interface FieldRow {
  readonly name: string;
  readonly value: string;
  /** The way to the part from the member's values, as the fact's `part` writes it. */
  readonly part?: string;
  /** The IRI of the node the fact is on, when it is on one: two parts of one way are two nodes. */
  readonly node?: string;
  readonly record?: string;
  /** The fact's `valueLabel`, when the value has one. */
  readonly label?: string;
  /** What a request not to do it is of, when its record is no medicine's. */
  readonly of?: Act;
}

/**
 * The rows without the times `left` leaves out, each asked by its property's local name: the property's own rows, and
 * those of the node that pads one of its times.
 */
export function withoutTimes(
  rows: readonly FieldRow[],
  left: (property: string, record: string | undefined) => boolean,
): FieldRow[] {
  const nodeOf = (row: FieldRow) =>
    `${row.record ?? ""}\n${row.node ?? row.part}`;
  const padding = new Set(
    rows.flatMap((row) =>
      row.name === "paddedDateTimeProperty" &&
      left(row.value.split(/[#/:]/).pop()!, row.record)
        ? [nodeOf(row)]
        : [],
    ),
  );
  return rows.filter(
    (row) =>
      !left(row.name, row.record) &&
      !(row.part !== undefined && padding.has(nodeOf(row))),
  );
}

/** An entry's facts by field name, whatever the field is, but a cancelled visit's period, as `entryHeld` leaves it. */
export function entryFieldRows(
  rows: readonly Readonly<Record<string, string>>[],
): FieldRow[] {
  const all: FieldRow[] = rows.flatMap((row) =>
    row.value === undefined
      ? []
      : [
          {
            name: (row.field ?? "").split(/[#/:]/).pop() ?? "",
            value: row.value,
            ...(row.valueLabel === undefined || row.valueLabel === ""
              ? {}
              : { label: row.valueLabel }),
            ...(row.part === undefined || row.part === ""
              ? {}
              : { part: row.part }),
            ...(row.node === undefined || row.node === ""
              ? {}
              : { node: row.node }),
            ...(row.from === undefined || row.from === ""
              ? {}
              : { record: row.from }),
          },
        ],
  );
  const calledOff = new Set(
    all.flatMap((row) =>
      row.name === "workflowStatus" && row.value === "cancelled"
        ? [row.record]
        : [],
    ),
  );
  return withoutTimes(
    all.map((row) => {
      const of =
        row.name === "doNotPerform"
          ? actOf(all.filter(({ record }) => record === row.record))
          : undefined;
      return of === undefined ? row : { ...row, of };
    }),
    (property, record) =>
      property.startsWith("encounterPeriod") && calledOff.has(record),
  );
}

/**
 * The rows a fact that names `property` rests on: the rows of that field, and for a field that links a part, every row
 * of the part beneath it (its own link rows leave no row of their own). A part is beneath a link when the way to it
 * begins with the link's own way, so a reader needs no node IRI. A field that sits on a part is read with the whole of
 * the part it sits on, from its top, so a dosage is never shown as one of its fields.
 */
export function ofProperty(
  rows: readonly FieldRow[],
  property: string,
): FieldRow[] {
  // A part is beneath a way in a record when it is the way or begins with it, ended by a slash.
  const at = (record: string | undefined, way: string) =>
    `${record ?? ""}\n${way}`;
  const wayOf = (row: FieldRow) =>
    `${row.part === undefined ? "" : `${row.part}/`}${row.name}`;
  const prefixes = (part: string) => [
    part,
    ...[...part].flatMap((char, i) => (char === "/" ? [part.slice(0, i)] : [])),
  ];
  const top = (row: FieldRow) => at(row.record, row.part!.split("/")[0]!);
  const beneath = new Set(
    rows.flatMap(({ part, record }) =>
      part === undefined ? [] : prefixes(part).map((way) => at(record, way)),
    ),
  );
  const links = (row: FieldRow) => beneath.has(at(row.record, wayOf(row)));
  const named = rows.filter((row) => row.name === property);
  const linked = new Set(named.map((it) => at(it.record, wayOf(it))));
  const wholes = new Set(
    named.filter((row) => row.part !== undefined).map(top),
  );
  return rows.filter(
    (row) =>
      !links(row) &&
      (row.name === property ||
        (row.part !== undefined &&
          (prefixes(row.part).some((way) => linked.has(at(row.record, way))) ||
            wholes.has(top(row))))),
  );
}

/** What the person's row of the store's `personFacts` holds: each part of a column is "<record> <value>". */
export function personHeld(row: Row): Held[] {
  const held: Held[] = [];
  for (const [column, cell] of Object.entries(row))
    for (const part of [cell].flat()) {
      const value = part.replace(MEMBER_PREFIX, "");
      const record = MEMBER_PREFIX.exec(part)?.[1];
      if (value !== "")
        for (const kind of POD_FIELDS[column] ?? [])
          held.push({
            kind,
            value,
            name: column,
            ...(record === undefined ? {} : { record }),
          });
    }
  return held;
}

/** The fields the values `held` give, by kind. */
export function fieldsOf(held: readonly Held[]): Fields {
  const fields = fresh();
  for (const { kind, value } of held) fields[kind].push(value);
  return fields;
}

/** Whether `quote` is words of one of `texts`, whole words, as a quote's check reads it. */
export const quoted = (quote: string, texts: readonly string[]): boolean =>
  quote.trim() !== "" && holds("text", quote, texts);

/** The fewest words a quote shows anything with, unless the text it is found in is shorter. */
const QUOTE_WORDS = 3;
const wordsIn = (text: string) => text.match(/\S+/g)?.length ?? 0;

/** Whether a quote found in one of `texts` is three words, or all of a text of fewer. */
export const quoteLongEnough = (
  quote: string,
  texts: readonly string[],
): boolean =>
  texts.some(
    (text) =>
      quoted(quote, [text]) &&
      wordsIn(quote) >= Math.min(QUOTE_WORDS, wordsIn(text)),
  );

/**
 * A pod's entries, each read by `rowsOf` as rows of a field and its value; undefined for an entry there is not. The
 * person has no entry: `personRows` gives the person's row, and a cite of its subject IRI is checked against its
 * own columns, each value being "<source record> <value>" joined by "; ".
 */
export function podRowsSource(
  rowsOf: (
    entry: string,
  ) => Promise<readonly Readonly<Record<string, string>>[] | undefined>,
  personRows?: () => Promise<readonly Row[]>,
): Source {
  return {
    async at(cite) {
      if (!("entry" in cite)) return undefined;
      const rows = sayingYes((await rowsOf(cite.entry)) ?? []);
      if (rows.length === 0) {
        const who = (await personRows?.())?.find(
          (row) => row.subject === cite.entry,
        );
        if (who === undefined) return undefined;
        return {
          fields: fieldsOf(personHeld(who)),
          source: [
            ...new Set(
              Object.values(who).flatMap((cell) =>
                [cell]
                  .flat()
                  .flatMap((part) => MEMBER_PREFIX.exec(part)?.[1] ?? []),
              ),
            ),
          ],
        };
      }
      return {
        fields: fieldsOf(entryHeld(rows)),
        source: [
          ...new Set(
            rows.flatMap(({ from }) =>
              from === undefined || from === "" ? [] : [from],
            ),
          ),
        ],
      };
    },
  };
}
