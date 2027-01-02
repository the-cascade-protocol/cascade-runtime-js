// The reply contract as code: a model's reply held to its schema, and every fact and absence of it checked against the
// sources: the pod's rows and the calls that ran, never the model's own words. A reply about a pod points: each fact
// names an entry and a field, and what a reader sees of it (its value, date, name and source) is read from the pod. A
// reply about downloads copies what a file says, and the copy is checked. No Node; the one source that reads downloads
// from disk is `node/downloads.ts`.
import { actOf, disagreementInWords } from "./says-no.js";
import type { Ajv2020, ValidateFunction } from "ajv/dist/2020.js";
import { ajvClass } from "./ajv-class.js";
import {
  type Absence,
  type Backing,
  checkAbsence,
  checkCitation,
  type Citation,
  DATE_KINDS,
  type DateKind,
  entryFieldRows,
  entryHeld,
  type Fields,
  fieldsOf,
  type FieldRow,
  type Held,
  isoDate,
  type NamedEntry,
  namedEntries,
  ofProperty,
  relativeOf,
  withoutTimes,
  personHeld,
  podRowsSource,
  type Pointed,
  quoted,
  quoteLongEnough,
  type Ran,
  sayingYes,
  type Source,
  summary,
  type Tie,
  type Verdict,
} from "./citations.js";
import type {
  EntryFact as StoreFact,
  StoreCalls,
} from "@cascade-runtime/pod-store";

import { heldItems, type HeldItem, heldValues, withNegatives } from "./held.js";
import { type Row, type TextRow } from "./pod.js";
import {
  FACT_FIELDS,
  recordsReplySchema,
  replySchema,
} from "./reply-schema.js";

/** The field of an entry a fact about a pod rests on. */
export type FactField = (typeof FACT_FIELDS)[number];

/**
 * A fact of a reply about a pod: what an entry says in the model's words, the entry, the one field the point rests on,
 * and the source and words it rests on where it rests on one source or on text. The rest a reader sees of it is the
 * pod's (`FilledFact`).
 */
export interface PodReplyFact {
  readonly says: string;
  readonly cite: { readonly entry: string };
  readonly field: FactField;
  /**
   * A field's local name as the entry's facts give it, for a point that rests on a field no kind names (a dose, a
   * reference limit); with it the fact is held to that field, and `field` is not.
   */
  readonly property?: string;
  /** For an entry from several sources, the one whose word the point rests on, by the IRI of its record. */
  readonly source?: string;
  /** Words of the entry's text, copied exactly. */
  readonly quote?: string;
}

/** A fact of a reply about downloads: what a record says, where it is, and what it says the record holds, field by field. */
export type RecordsReplyFact = Omit<Citation, "cite"> & {
  readonly cite: Citation["cite"];
  readonly says: string;
  readonly provider: string;
};

export type ReplyFact = PodReplyFact | RecordsReplyFact;

/** Whether a fact points at a pod's entry and copies nothing, as a fact of a reply about a pod does. */
export const pointsAtEntry = (fact: ReplyFact): fact is PodReplyFact =>
  "field" in fact;

/** A model's reply to one question: the answer, its short form, and each point with its chain. */
export interface Reply {
  readonly answer: string;
  readonly short: string;
  readonly items: readonly {
    readonly n: number;
    readonly says: string;
    readonly why: string;
    readonly confidence: string;
    readonly facts?: readonly ReplyFact[];
    readonly absences?: readonly Absence[];
    readonly knowledge?: { readonly says: string; readonly guideline?: string };
    readonly links?: readonly {
      readonly from: number;
      readonly to: number;
      readonly says: string;
    }[];
  }[];
  /** Links the model states between facts of different items. */
  readonly links?: readonly {
    readonly from: { readonly item: number; readonly fact: number };
    readonly to: { readonly item: number; readonly fact: number };
    readonly says: string;
  }[];
}

/** Which contract a reply is held to: about a pod (it points), or about downloads (it cites a file and copies). */
export type ReplyContract = "pod" | "records";

let ajv: Promise<Ajv2020> | undefined;
const compiled = new Map<ReplyContract, ValidateFunction>();
/**
 * A contract's validator, compiled when a reply is first held to it, with Ajv loaded then rather than with the runtime;
 * a load that fails is tried again at the next reply.
 */
async function validator(contract: ReplyContract): Promise<ValidateFunction> {
  if (ajv === undefined) {
    const load = ajvClass().then(
      (Ajv2020) =>
        new Ajv2020({
          allErrors: true,
          strict: false,
          formats: { date: /^\d{4}-\d{2}-\d{2}$/ },
        }),
    );
    ajv = load;
    load.catch(() => {
      if (ajv === load) ajv = undefined;
    });
  }
  const made = await ajv;
  let validate = compiled.get(contract);
  if (validate === undefined) {
    validate = made.compile(
      contract === "pod" ? replySchema : recordsReplySchema,
    );
    compiled.set(contract, validate);
  }
  return validate;
}

/**
 * A reply with every item numbered: an item's own `n` is kept, one without is numbered by its place, from 1. The one
 * place a reply's numbering is decided; every reader loads a reply through it.
 */
export function numberedReply(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  const { items } = value as { items?: unknown };
  if (!Array.isArray(items)) return value;
  return {
    ...value,
    items: items.map((item: unknown, at) =>
      typeof item === "object" && item !== null && !("n" in item)
        ? { n: at + 1, ...item }
        : item,
    ),
  };
}

/** The numbers more than one item of a valid reply carries, as error lines. */
function repeatedNumbers(reply: unknown): string[] {
  const seen = new Set<number>();
  const repeated = new Set<number>();
  for (const item of (numberedReply(reply) as { items: { n: number }[] }).items)
    (seen.has(item.n) ? repeated : seen).add(item.n);
  return [...repeated].map(
    (n) =>
      `/items more than one item has n ${n} (an item without n is numbered by its place)`,
  );
}

/** What a reply about a pod must be that its schema, kept to what structured output takes, cannot say. */
function beyondItsSchema(reply: Reply): string[] {
  const errors: string[] = [];
  const at = (path: string, message: string) =>
    errors.push(`${path} ${message}`);
  if (reply.answer.trim() === "")
    at("/answer", "must NOT have fewer than 1 characters");
  if (reply.short.trim() === "")
    at("/short", "must NOT have fewer than 1 characters");
  if (reply.items.length > 10) at("/items", "must NOT have more than 10 items");
  reply.items.forEach((item, i) => {
    if (item.n !== undefined && item.n < 1) at(`/items/${i}/n`, "must be >= 1");
    if (item.says.trim() === "")
      at(`/items/${i}/says`, "must NOT have fewer than 1 characters");
    (item.absences ?? []).forEach((absence, j) => {
      if (Object.keys(absence.match).length === 0)
        at(
          `/items/${i}/absences/${j}/match`,
          "must NOT have fewer than 1 properties",
        );
      const call = absence.query?.call;
      if (call !== undefined && call < 1)
        at(`/items/${i}/absences/${j}/query/call`, "must be >= 1");
    });
    (item.links ?? []).forEach((link, j) => {
      if (link.from < 0 || link.to < 0)
        at(`/items/${i}/links/${j}`, "must name facts from 0");
    });
  });
  (reply.links ?? []).forEach((link, j) => {
    if (
      link.from.item < 1 ||
      link.to.item < 1 ||
      link.from.fact < 0 ||
      link.to.fact < 0
    )
      at(`/links/${j}`, "must name items from 1 and facts from 0");
  });
  return errors;
}

/** The contract's errors for `value`, one line each; empty when it is a reply. A reply is about a pod unless said. */
export async function replyErrors(
  value: unknown,
  contract: ReplyContract = "pod",
): Promise<string[]> {
  const validate = await validator(contract);
  if (!validate(value))
    return (validate.errors ?? []).map(
      (error) => `${error.instancePath || "/"} ${error.message ?? ""}`,
    );
  return [
    ...(contract === "pod" ? beyondItsSchema(value as Reply) : []),
    ...repeatedNumbers(value),
  ];
}

/**
 * What reads a pod for the checks, from the pod's store: every value each entry shows, each with the record that states
 * it, and what the profiles counted as the subject's say.
 */
export interface PodFacts {
  facts(): Promise<readonly StoreFact[]>;
  person(): Promise<readonly StoreFact[]>;
  /** What the records of an entry disagree on, as `entry` gives it; left out by a source that cannot tell. */
  disagreements?(entry: string): Promise<readonly string[]>;
}

/** The checks' reads of a store: its `allFacts` and `personFacts`, each read once. */
export function podFactsOf(
  store: Pick<StoreCalls, "allFacts" | "personFacts"> &
    Partial<Pick<StoreCalls, "entry">>,
): PodFacts {
  let facts: Promise<readonly StoreFact[]> | undefined;
  let person: Promise<readonly StoreFact[]> | undefined;
  return {
    facts: () => (facts ??= Promise.resolve().then(() => store.allFacts())),
    person: () =>
      (person ??= Promise.resolve().then(() => store.personFacts())),
    disagreements: async (entry) => store.entry?.(entry)?.disagreements ?? [],
  };
}

/** A store fact as a row of the fields the checks read: the field, value and its label, part and the record it is `from`. */
const factRow = ({
  entry,
  field,
  value,
  valueLabel,
  record,
  lead,
  part,
  node,
}: StoreFact) => ({
  entry,
  field,
  value,
  ...(valueLabel === undefined ? {} : { valueLabel }),
  from: record,
  lead: String(lead),
  ...(part === undefined ? {} : { part }),
  ...(node === undefined ? {} : { node }),
});

function podEntryAsked(pod: PodFacts) {
  let all: Promise<readonly TextRow[]> | undefined;
  return () =>
    (all ??= pod.facts().then((facts) => facts.map(factRow) as TextRow[]));
}

/** The store's facts of the entry a cite names, as rows: each field, its value and the record it is from. */
export function podEntryRows(pod: PodFacts) {
  const entryRows = podEntryAsked(pod);
  return async (cited: string) => {
    const rows = (await entryRows()).filter((row) => row.entry === cited);
    return rows.length === 0 ? undefined : rows;
  };
}

/**
 * The person, who has no entry and is cited by the subject's IRI: one row whose columns are the fields the subject's
 * profiles state, each cell its values, each behind the record that states it. A value on a node has its part in the
 * column's name, `contactParty/name/givenName`, so a contact party's is never read as the person's.
 */
export function podPersonRows(pod: PodFacts) {
  let all: Promise<readonly Row[]> | undefined;
  return () =>
    (all ??= pod.person().then((facts) => {
      if (facts.length === 0) return [];
      const row: Record<string, string | string[]> = {
        subject: facts[0]!.entry,
      };
      for (const { field, value, record, part } of facts) {
        const local = field.split(/[#/]/).pop() ?? field;
        const name = part === undefined ? local : `${part}/${local}`;
        const cell = row[name];
        row[name] = [
          ...(Array.isArray(cell) ? cell : []),
          `${record} ${value}`,
        ];
      }
      return [row as unknown as Row];
    }));
}

/**
 * What `checkReply` reads, which says the contract a reply is held to: the pod for a reply about a pod, the downloads
 * for one about downloads; and the calls that ran and what an absence is held to beyond its own words.
 */
export type ReplyChecking = ReplyCheckingBeyondSources &
  (
    | {
        /** Reads the pod's store: the reply is about the pod, and each fact is read from the entry it names. */
        readonly pod: PodFacts;
        readonly files?: undefined;
      }
    | {
        readonly pod?: undefined;
        /** Where a citation of a file and line or resource is read, such as `downloadsSource(folder)`: the reply is about downloads. */
        readonly files: Source;
      }
  );

/**
 * What `checkCopiedReply` reads: the pod's facts, for a reply written before facts pointed, which copies what an
 * entry says and cites the entry by its IRI. Only the evals harness checks a recorded run's answer this way.
 */
export type CopiedReplyChecking = ReplyCheckingBeyondSources & {
  readonly pod: PodFacts;
  readonly files?: undefined;
};

interface ReplyCheckingBeyondSources {
  /** The tool calls that produced the reply, which an absence's query names. */
  readonly ran: readonly Ran[];
  /** What an absence is also held to: the codes, words, kind and date of what must be absent. */
  readonly tie?: (absence: Absence) => Tie | undefined;
  /** Backs an absence otherwise than by the calls that ran, as a reply about files does: by the files looked through. */
  readonly backing?: (
    absence: Absence,
    tie: Tie | undefined,
  ) => Backing | Promise<Backing>;
}

/** The record a citation pointed at: its own fields and where it is from. */
export type CitedRecord = Pick<Pointed, "fields" | "source">;

/**
 * What the pod holds of the entry a fact about a pod names, as a reader is shown it: never the model's words. Of the
 * named source only, when the fact names one; each part present only when the entry holds it.
 */
export interface FilledFact {
  /** The entry, by its IRI; the person, by its subject IRI. */
  readonly entry: string;
  /** Its name: the test, condition, drug, vaccine, procedure or document. */
  readonly label?: string;
  /** Its own result, with its unit. */
  readonly value?: string;
  /** Its day, YYYY-MM-DD: of the kind the fact names when it names a date, else when it happened. */
  readonly date?: string;
  readonly dateKind?: DateKind;
  /**
   * What the pod holds of the field the fact names, as it holds it: each item is one field of the entry or one part of
   * it, with the sources that state exactly this. `heldInWords` words an item for a person. Where a record it is from
   * says no (do not take, none known, not done, disproven…), that statement comes first, whatever field the fact names.
   * Of an entry a person joined such a record to one that says yes in, it is there only when the fact's `source` names it.
   */
  readonly held: readonly HeldItem[];
  /** The sources they are from, each by the IRI of the record that states it. */
  readonly sources: readonly string[];
  /**
   * What the records of the entry disagree on, in words: "One record says do not take". Show it beside the fact, whatever
   * the reply says and whatever the verdict. Left out when there is nothing.
   */
  readonly disagreementsInWords?: readonly string[];
}

/** A fact, its verdict, the record it cited when there is one, and for a fact about a pod, what the pod holds of it. */
export interface CheckedFact {
  readonly fact: ReplyFact;
  readonly verdict: Verdict;
  readonly record?: CitedRecord;
  readonly filled?: FilledFact;
}

/** An absence and whether what it says was looked through backs it. */
export interface CheckedAbsence {
  readonly absence: Absence;
  readonly backing: Backing;
}

/** An item of a reply by its number, with each of its facts and absences checked. */
export interface CheckedItem {
  readonly n: number;
  readonly facts: readonly CheckedFact[];
  readonly absences: readonly CheckedAbsence[];
}

/** A reply checked: the contract's errors (and nothing else when there are any), or the reply numbered and its items checked. */
export interface CheckedReply {
  readonly errors: readonly string[];
  readonly reply?: Reply;
  readonly items: readonly CheckedItem[];
}

/** The citation a fact about downloads makes, without its words: what the checker compares with the record. */
const citationOf = ({
  says: _says,
  provider: _provider,
  ...citation
}: RecordsReplyFact): Citation => citation;

/** The kind of field each field a fact may name is checked as. */
const KIND: Readonly<Record<FactField, keyof Fields>> = {
  value: "value",
  status: "status",
  code: "code",
  name: "name",
  id: "id",
  date: "when",
  start: "start",
  end: "end",
  recorded: "recorded",
  issued: "issued",
  stated: "stated",
  indexed: "indexed",
  planned: "planned",
  expires: "expires",
  text: "text",
};

const once = <T>(values: readonly T[]) => [...new Set(values)];

/**
 * A fact about a pod against what the pod holds of its entry: the named source is one of the entry's, the named field
 * is held (by that source, when one is named; a value of the entry as a whole is every source's), and a quote is words
 * of its text. A fact that names a `property` is held to that field, with the part beneath it if it links one, in
 * place of its kind. What it holds comes back filled, for a reader, whatever the verdict.
 */
function pointedAt(
  fact: PodReplyFact,
  entry: string,
  held: readonly Held[],
  rows: readonly FieldRow[] = [],
): Omit<CheckedFact, "fact"> {
  // A source is named by the record that states a value, its IRI as the store's `entry` gives its members.
  const namedBy = (record: string | undefined) => record;
  const sourceOf = ({ record }: { record?: string }) => record;
  const named = fact.source;
  const known =
    named === undefined ||
    held.some((it) => sourceOf(it) === named) ||
    rows.some((it) => sourceOf(it) === named);
  const ofNamed = (it: { record?: string }) =>
    named === undefined ||
    !known ||
    it.record === undefined ||
    sourceOf(it) === named;
  const theirs = held.filter(ofNamed);
  const fields = fieldsOf(theirs);
  const kind = KIND[fact.field];
  // A planned time is never the date of anything done, whichever property a fact names.
  const done = kind !== "planned" && DATE_KINDS.includes(kind as DateKind);
  const ofField =
    fact.property === undefined
      ? undefined
      : ofProperty(
          withoutTimes(
            rows.filter(ofNamed),
            (property) => done && property === "plannedTime",
          ),
          fact.property.split(/[#/:]/).pop() ?? "",
        );
  const whose = once(ofField?.flatMap((it) => sourceOf(it) ?? []) ?? []);
  const relative = relativeOf(rows);
  const items = withNegatives(
    ofField === undefined
      ? heldValues(theirs, kind, namedBy)
      : heldItems(ofField, namedBy),
    rows.filter(ofNamed),
    namedBy,
  );
  // What says no is held whatever the fact names, so whether the field itself is held is asked of its own values.
  const holdsField =
    ofField === undefined
      ? theirs.some((it) => it.kind === kind)
      : ofField.length > 0;
  const values =
    relative === undefined ? items : items.map((it) => ({ ...it, relative }));
  const value = fields.value[0];
  const dateKind = DATE_KINDS.includes(kind as DateKind)
    ? (kind as DateKind)
    : DATE_KINDS.find((each) => fields[each].some((it) => isoDate(it)));
  const date =
    dateKind === undefined
      ? undefined
      : fields[dateKind].map(isoDate).find(Boolean);
  const filled: FilledFact = {
    entry,
    // A source that does not state the relationship still states a relative's value.
    ...((fields.name[0] ?? relative) === undefined
      ? {}
      : { label: (fields.name[0] ?? relative)! }),
    ...(value === undefined
      ? {}
      : {
          value:
            fields.unit[0] === undefined ? value : `${value} ${fields.unit[0]}`,
        }),
    ...(date === undefined ? {} : { date, dateKind: dateKind! }),
    held: values,
    // Sources are record IRIs, so IRI order.
    sources: (ofField === undefined
      ? once(theirs.flatMap((it) => sourceOf(it) ?? []))
      : whose
    ).sort(),
  };
  const shows = summary(fields);
  const verdict: Verdict = !known
    ? {
        ok: false,
        reason: "no such source",
        missing: [`source ${named}`],
        shows,
      }
    : !holdsField
      ? {
          ok: false,
          reason: "no such field",
          missing: [
            [
              fact.property ?? fact.field,
              named === undefined ? "" : `from ${named}`,
            ]
              .filter(Boolean)
              .join(" "),
          ],
          shows,
        }
      : fact.quote !== undefined && !quoted(fact.quote, fields.text)
        ? {
            ok: false,
            reason: "says otherwise",
            missing: [`quote ${fact.quote}`],
            shows,
          }
        : fact.quote !== undefined && !quoteLongEnough(fact.quote, fields.text)
          ? {
              ok: false,
              reason: "quote too short",
              missing: [`quote ${fact.quote}`],
              shows,
            }
          : fact.field === "text" && fact.quote === undefined
            ? {
                ok: false,
                reason: "nothing to check",
                missing: ["quote"],
                shows,
              }
            : { ok: true, shows };
  return {
    verdict,
    record: {
      fields,
      source: once(theirs.flatMap(({ record }) => record ?? [])),
    },
    filled,
  };
}

/**
 * Holds a reply to its contract, then every fact to the record it names and every absence to what was looked through.
 * A reply about a pod (`pod` given) is held to the contract that points, and each fact comes back filled from the pod;
 * one about downloads (`files` given) to the contract that copies. A reply that breaks its contract is checked for nothing.
 */
export function checkReply(
  value: unknown,
  checking: ReplyChecking,
): Promise<CheckedReply> {
  return checkReplyUnder(value, checking, false);
}

/**
 * Holds a recorded run's answer, written before facts pointed, to the contract that copies, each fact read against the
 * pod's rows. Not exported from the package's index: an app's reply points.
 */
export function checkCopiedReply(
  value: unknown,
  checking: CopiedReplyChecking,
): Promise<CheckedReply> {
  return checkReplyUnder(value, checking, true);
}

async function checkReplyUnder(
  value: unknown,
  checking: ReplyChecking | CopiedReplyChecking,
  copied: boolean,
): Promise<CheckedReply> {
  const { pod, ran, files, tie, backing } = checking;
  if (pod === undefined && files === undefined)
    throw new Error(
      "checkReply needs `pod` (a reply about a pod) or `files` (a reply about downloads); it was given neither",
    );
  const copies = copied || pod === undefined;
  const errors = await replyErrors(value, copies ? "records" : "pod");
  if (errors.length > 0) return { errors, items: [] };
  const reply = numberedReply(value) as Reply;
  const entryRows = pod === undefined ? undefined : podEntryAsked(pod);
  const rowsOf = pod === undefined ? undefined : podEntryRows(pod);
  const entries =
    pod === undefined || !copies
      ? undefined
      : podRowsSource(rowsOf!, podPersonRows(pod));
  const person = pod === undefined ? undefined : podPersonRows(pod);
  const pointed: Pointed[] = [];
  const watching = (source: Source): Source => ({
    async at(cite) {
      const found = await source.at(cite);
      if (found !== undefined) pointed.push(found);
      return found;
    },
  });
  const checkFact = async (
    fact: ReplyFact,
  ): Promise<Omit<CheckedFact, "fact">> => {
    const checked = await checkFields(fact);
    if (checked.filled === undefined || pod?.disagreements === undefined)
      return checked;
    const words = await pod.disagreements(checked.filled.entry);
    const act =
      words.length === 0
        ? undefined
        : actOf(entryFieldRows((await rowsOf?.(checked.filled.entry)) ?? []));
    return words.length === 0
      ? checked
      : {
          ...checked,
          filled: {
            ...checked.filled,
            disagreementsInWords: words.map((word) =>
              disagreementInWords(word, act),
            ),
          },
        };
  };
  const checkFields = async (
    fact: ReplyFact,
  ): Promise<Omit<CheckedFact, "fact">> => {
    if (pointsAtEntry(fact) && rowsOf !== undefined && person !== undefined) {
      const cited = fact.cite.entry;
      const all = await rowsOf(cited);
      // What a joined record that says no states is shown of that record alone, when the fact names it.
      const rows =
        all === undefined || all.some(({ from }) => from === fact.source)
          ? all
          : sayingYes(all);
      const who =
        rows === undefined
          ? (await person()).find((row) => row.subject === cited)
          : undefined;
      if (rows === undefined && who === undefined)
        return {
          verdict: {
            ok: false,
            reason: "no such record",
            missing: [`entry ${cited}`],
          },
        };
      if (rows === undefined) return pointedAt(fact, cited, personHeld(who!));
      const of = (of: PodReplyFact, its: readonly TextRow[]) =>
        pointedAt(
          of,
          its[0]!.entry ?? cited,
          entryHeld(its),
          entryFieldRows(its),
        );
      const checked = of(fact, rows);
      const { verdict } = checked;
      if (verdict.ok || rows === all || fact.source !== undefined)
        return checked;
      // What only the record left out states is refused by naming that record, a quote of it too short to take as well.
      const states = (source: string) => {
        const { verdict: its } = of({ ...fact, source }, all!);
        return its.ok || its.reason === "quote too short";
      };
      const left = once(all!.flatMap(({ from }) => from ?? [])).find(
        (source) => !rows.some(({ from }) => from === source) && states(source),
      );
      return left === undefined
        ? checked
        : {
            ...checked,
            verdict: {
              ...verdict,
              missing: [
                ...verdict.missing,
                `"source": "${left}", the record that says it`,
              ],
            },
          };
    }
    const source = pointsAtEntry(fact)
      ? undefined
      : "entry" in fact.cite
        ? entries
        : files;
    if (source === undefined)
      return {
        verdict: {
          ok: false,
          reason: "nothing to check against",
          missing: [],
        },
      };
    pointed.length = 0;
    const verdict = await checkCitation(
      citationOf(fact as RecordsReplyFact),
      watching(source),
    );
    return {
      verdict,
      ...(pointed[0] === undefined
        ? {}
        : {
            record: { fields: pointed[0].fields, source: pointed[0].source },
          }),
    };
  };
  let named: Promise<readonly NamedEntry[]> | undefined;
  const items: CheckedItem[] = [];
  for (const point of reply.items) {
    const facts: CheckedFact[] = [];
    for (const fact of point.facts ?? [])
      facts.push({ fact, ...(await checkFact(fact)) });
    const absences: CheckedAbsence[] = [];
    for (const absence of point.absences ?? []) {
      const tied = tie?.(absence);
      absences.push({
        absence,
        backing:
          backing === undefined
            ? checkAbsence(
                absence,
                ran,
                tied,
                await (named ??= Promise.resolve(entryRows?.() ?? []).then(
                  namedEntries,
                )),
              )
            : await backing(absence, tied),
      });
    }
    items.push({ n: point.n, facts, absences });
  }
  return { errors: [], reply, items };
}
