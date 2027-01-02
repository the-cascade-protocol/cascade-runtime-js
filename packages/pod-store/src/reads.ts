import {
  type Database,
  type DatabaseRow,
  observedAsOfBasis,
  type ListedName,
  pickedName,
  referenceWritten,
  type ReferenceMarker,
} from "@cascade-runtime/runtime";
import { AdapterGaps, type DocumentGaps } from "./adapter-gaps.js";
import { CurrentRevisions } from "./current.js";
import { type DisagreementWord, Disagreements } from "./disagreements.js";
import { instantKey } from "./instant.js";
import { negativeRecord, statesNegative } from "./negatives.js";
import {
  type OrganizationShown,
  PersonDetails,
  type ProfileShown,
} from "./person-details.js";
import { heldBackProfiles, unansweredProfiles } from "./profiles.js";
import { IS_SAID_BEFORE, markSaidBefore } from "./said-before.js";
import { ShortReferences } from "./short-references.js";
import { PUT_IN } from "./current.js";
import { TAKING_VERDICTS } from "./taking-answers.js";
import { long, short } from "./terms.js";
import { fromCursor, oneOf, type Page, pageLimit, toCursor } from "./paging.js";
import { Refusal } from "@cascade-runtime/runtime/refusal";

/**
 * The reads of #1124 that need nothing derived beyond what this file works out itself: a record with its history,
 * the imports, the subject, and what waits on the person. Each takes what a caller asks for and answers plain rows;
 * IRIs come back whole.
 */

/** The word a call names a kind of record by, for each class of record. */
export const KINDS: Readonly<Record<string, string>> = {
  "cascade:AllergyOrIntolerance": "allergy",
  "cascade:ProblemOrDiagnosis": "condition",
  "cascade:PrescribedOrReportedMedication": "medication",
  "cascade:LaboratoryTestResult": "lab-result",
  "cascade:Observation": "observation",
  "cascade:Vaccination": "immunization",
  "cascade:MedicalProcedure": "procedure",
  "cascade:GeneticVariantFinding": "variant",
  "cascade:VariantInterpretation": "variant-interpretation",
  "cascade:DiagnosticReport": "report",
  "cascade:ClinicalNoteOrDocument": "note",
  "cascade:MedicationDispense": "dispense",
  "cascade:Specimen": "specimen",
  "cascade:FamilyMemberHistory": "family-history",
  "cascade:HealthcareEncounter": "encounter",
  "cascade:HealthcarePractitioner": "practitioner",
  "cascade:PatientProfile": "patient-profile",
  "cascade:Organization": "organization",
  "cascade:RelatedPerson": "related-person",
  "cascade:Server": "server",
};

export interface Revision {
  readonly id: string;
  /** Its reference, `revision:id`. */
  readonly ref?: string;
  readonly version: string | null;
  /** The reference of its version. */
  readonly versionRef?: string;
  /** When the pod wrote it (prov:generatedAtTime). */
  readonly written: string | null;
  /** When its source says the record last changed (pav:lastUpdateOn). */
  readonly sourceChanged: string | null;
  /** When its source is taken to have said its state (cascade:observedAsOf): a ranking key, not a time to show. */
  readonly observedAsOf: string | null;
  /** What `observedAsOf` was read from, the skos:notation of its concept of cascade:ObservedAsOfBases. */
  readonly observedAsOfBasis: string | null;
  /**
   * When a source was last seen to give its state (cascade:lastObservedAsOf), what the current revision is chosen by:
   * its own time, or a later one of an arrival that repeated it. Only of a revision in the running for current, and
   * left out when a person discounted every such time.
   */
  readonly lastObservedAsOf?: string;
  /** What `lastObservedAsOf` was read from, or where it is left out, what the revision's time was. */
  readonly lastObservedAsOfBasis?: string;
  /** The documents it was read from. */
  readonly documents: readonly string[];
  /** The documents' references, in the same order. */
  readonly documentRefs?: readonly string[];
  /** The acts that wrote it: an import, an entry session, a connect. */
  readonly acts: readonly string[];
  /** The heads of its record it saw when it was written. */
  readonly follows: readonly string[];
}

export interface JudgmentRef {
  readonly id: string;
  readonly ref?: string;
  readonly verdict: string | null;
  readonly by: string | null;
  readonly at: string | null;
  /** False once an act withdrew it or a judgment replaced it. */
  readonly stands: boolean;
  /** The member it is from, for a judgment that has one (a link: the record or note given for, or about, the others). */
  readonly from?: string;
  readonly fromRef?: string;
  /** The revision a Before puts earlier, of the two it names, for a judgment that has one. */
  readonly earlier?: string;
  readonly earlierRef?: string;
  /** Every member it names, as references, so a Before's later revision, or an Erroneous over a revision, reads apart; left out unless each has one. */
  readonly members?: readonly string[];
}

export interface RecordRead {
  readonly id: string;
  /** Its reference, `kind@r:id`. */
  readonly ref?: string;
  readonly kind: string;
  readonly sourceRecordId: string | null;
  /** Its revisions no other revision of it follows. One, unless two writers revised it apart. */
  readonly heads: readonly string[];
  /** Its current revision and that revision's version (C2); null when none of its revisions is left. */
  readonly current: {
    readonly revision: string;
    /** The reference of the revision, `revision:id`. */
    readonly revisionRef?: string;
    readonly version: string;
    /** The reference of the version, `kind@v:id`. */
    readonly versionRef?: string;
  } | null;
  /** The entry it is in; null for a kind that has no entries. */
  readonly entry: string | null;
  /** The reference of that entry, `kind@e:id`. */
  readonly entryRef?: string;
  /** Every revision, in the order the pod wrote them; left out unless asked for. */
  readonly revisions?: readonly Revision[];
  /** What a patient profile's current version says of the person; none for a record left out. */
  readonly profile?: ProfileShown;
  /** What an organization's current version says of it; none for a record left out. */
  readonly organization?: OrganizationShown;
  /** The judgments naming it as a member, oldest first. */
  readonly judgments: readonly JudgmentRef[];
  /** What the adapter reported of it in each document it was read from; only when asked for. */
  readonly adapterGaps?: readonly DocumentGaps[];
}

/** What `record` gives beside the rest when `include` names it. */
export const RECORD_INCLUDES = ["identifiers", "adapterGaps"] as const;
export type RecordInclude = (typeof RECORD_INCLUDES)[number];

export interface ImportRow {
  readonly id: string;
  readonly kind: "import" | "entry";
  readonly started: string | null;
  readonly label: string | null;
  /** The adapter that converted it, by its plan's label; none for an entry session. */
  readonly adapter: string | null;
  readonly documents: readonly string[];
  /** The documents' references, in the same order. */
  readonly documentRefs?: readonly string[];
  /** Records it began. */
  readonly added: number;
  /** Records it gave a new revision of one they already had. */
  readonly changed: number;
  /** Whom it is for (M2c): the person's standing ImportedFor of it, the latest made; null when none stands. */
  readonly importedFor: ImportedFor | null;
}

/** Whom an import is for: the standing naming of it, by its reference, and the person it names, by theirs. */
export interface ImportedFor {
  readonly judgment: string;
  readonly person: string;
}

/** Who did or said something, by name: "the patient" for the subject; null where the pod names it nowhere. */
export interface Agent {
  readonly id: string;
  readonly name: string | null;
}

/** What a writer is, as its class in the pod says; null where the pod gives it none. */
export type WriterKind = "organization" | "software" | "person";

/** Who wrote a record's current revision: an agent, and what kind it is. */
export interface Writer extends Agent {
  readonly kind: WriterKind | null;
}

/** A model that proposed an act: its IRI, and the text of its label and of its version when it states them. */
export interface Proposer {
  readonly id: string;
  readonly label: string | null;
  readonly version: string | null;
}

/**
 * One write call, as `GET /audit` lists it from its audit record (U1). The person and the app are as the app declared
 * them: nothing in it is authenticated.
 */
export interface AuditRow {
  readonly id: string;
  /** When the runtime recorded the call, by its own clock, as the record states it. */
  readonly recorded: string;
  readonly action:
    "enter" | "judge" | "annotate" | "retract" | "import" | "connect";
  readonly outcome: "succeeded" | "refused";
  readonly refusedBecause: string | null;
  /** The person the call was made for; null for a call made for no one. */
  readonly requestedBy: Agent | null;
  /** The app that made the call, by its package URL. */
  readonly app: string;
  /** The runtime that recorded it. */
  readonly observer: string;
  /** What it wrote, each once; none for a refused call. */
  readonly entities: readonly string[];
  /** The id the call carried, if it carried one. */
  readonly callId: string | null;
  readonly requestBodyDigest: string;
}

/** One act that changed the pod, as `GET /activity` lists it. */
export interface ActivityRow {
  readonly id: string;
  readonly kind:
    | "import"
    | "entry"
    | "connect"
    | "sync"
    | "matcher"
    | "migration"
    | "judgment"
    | "note"
    | "retraction";
  /**
   * When it started, or for a judgment or a note when it was generated, as the pod states it; null for an entry, a
   * judgment, a note or a retraction that says no one knows the day it was said.
   */
  readonly started: string | null;
  /** Its own label in the pod. */
  readonly label: string | null;
  /** For an import, the adapter that converted it, by its plan's label. */
  readonly adapter: string | null;
  /** Whether a model proposed it (an association in cascade:ModelProposerRole). */
  readonly proposedByModel: boolean;
  /** The model that proposed it, by its IRI, its label and its version, as that association's agent states them. */
  readonly proposedBy: Proposer | null;
  readonly saidBy: readonly Agent[];
  readonly writtenDownBy: readonly Agent[];
  /** The records it revised; for a judgment or a note, the records it names; for a retraction, what it took back. */
  readonly records: number;
  /**
   * For a matcher run, the act whose records it took, none at an open or a recheck; for a release's retraction, the
   * migration that adopted the release.
   */
  readonly cause: string | null;
}

/** One message of a conversation, as `GET /conversations/{conversation}/messages` lists it, with every IRI whole. */
export interface MessageRow {
  readonly conversation: string;
  /** Its place in the conversation, a count from 1. */
  readonly position: number;
  readonly message: string;
  /** When it was generated, as the message states it. */
  readonly at: string;
  readonly saidBy: string;
  /** "the patient" for the subject, else the text of the speaker's label; null where it has none. */
  readonly saidByName: string | null;
  /** The part the speaker said it in, never the one who wrote it down; null where its act names none. */
  readonly role: string | null;
  readonly byAIModel: boolean;
  /** The speaker's version, where it states one. */
  readonly version: string | null;
  readonly kind: string | null;
  readonly words: string;
  /** Each record or note its words cite. */
  readonly cited: readonly string[];
}

/** One conversation, as `GET /conversations` lists it. */
export interface ConversationRow {
  readonly conversation: string;
  readonly messages: number;
  /** The time of its first message by position, and of its last. */
  readonly firstAt: string;
  readonly lastAt: string;
  /** Each one who said a message of it, once. */
  readonly tookPart: readonly string[];
}

/** A message a thing was made from, as `GET /made-from-messages` lists it. */
export interface MadeFromRow {
  readonly thing: string;
  readonly kind: "record" | "judgment" | "note";
  readonly message: string;
  readonly conversation: string;
  readonly position: number;
  readonly words: string;
}

/** A statement an AI model took part in, as `GET /ai-involvement` lists it. */
export interface AiInvolvementRow {
  readonly thing: string;
  readonly kind: "message" | "record" | "judgment" | "note";
  /** `cascade:AIGenerated` or `cascade:AIAssisted`, whole. */
  readonly involvement: string;
  readonly model: string;
}

export interface NotCarried {
  readonly document: string;
  /** The place in the source's schema, as the adapter counted it. */
  readonly place: string;
  readonly count: number;
  /** Where the first of them stands in the document. */
  readonly first: string | null;
}

export interface ImportRead extends ImportRow {
  readonly records: readonly {
    readonly record: string;
    /** The record's reference. */
    readonly ref?: string;
    readonly kind: string;
    readonly revision: string;
    /** The revision's reference, `revision:id`. */
    readonly revisionRef?: string;
    readonly arrived: "added" | "changed";
  }[];
  readonly notCarried: readonly NotCarried[];
  /** What the adapter reported of each document it used: nothing of it is filed for a person, as `findings` are. */
  readonly adapterGaps: readonly DocumentGaps[];
  /** Findings filed on what it wrote. */
  readonly findings: readonly string[];
}

export type { Page } from "./paging.js";

export interface Profile {
  readonly id: string;
  /** The profile's reference, `patient-profile:id`. */
  readonly ref?: string;
  /** Counted as the subject's: a standing About, and no standing NotAbout by a person (M2, M2a). */
  readonly counted: boolean;
  /** The name of its current version that is the person's, as `pickedName` reads it (M2b); null where no one name is. */
  readonly name: string | null;
  /** Each name of its current version, where none of them is the person's one name. */
  readonly names?: readonly ListedName[];
  /** The date of birth its current version holds, as its source wrote it. */
  readonly birthDate: string | null;
  readonly judgments: readonly JudgmentRef[];
}

export interface Subject {
  readonly id: string;
  /** The reference of the person, `person:id`. */
  readonly ref?: string;
  readonly name: string | null;
  readonly profiles: readonly Profile[];
}

/** How much the pod holds of one kind. */
export interface KindCount {
  readonly kind: string;
  /** Records of the kind. */
  readonly records: number;
  /** Of them, those with a current version (C2): a record with nothing left has none. */
  readonly current: number;
  /** Entries of the kind; none for a kind that has no entries. */
  readonly entries: number;
  /** With `by`, the value of each word it names of the row's entries, on the kinds the word is of. */
  readonly class?: string;
  readonly conditionStatus?: string;
  readonly entered?: boolean;
  readonly noneKnown?: boolean;
}

/** A record no entry holds, with the reason it is left out and what that reason rests on, when it has one. */
export interface LeftOut {
  readonly record: string;
  /** The record's reference. */
  readonly ref?: string;
  /** A cascade:LeftOutReasons concept. */
  readonly reason: string;
  /** The judgment that named the record or its import erroneous, or the patient profile it names. */
  readonly because?: string;
  /** The reference of what it rests on, where that has one. */
  readonly becauseRef?: string;
}

/** One thing that waits on the person, of one kind. */
export interface ReviewItem {
  readonly kind:
    | "clock-behind"
    | "source-went-back"
    | "withdrawn-by-another"
    | "replaced-by-another"
    | "changed-since-judged"
    | "profile-unanswered"
    | "profile-held-back"
    | "no-longer-joined"
    | "possibly-same-medication"
    | "different-result-values"
    | "different-result-units"
    | "criticality-disagrees"
    | "severity-disagrees"
    | "directions-differ"
    | "taking-answers-differ"
    | DisagreementWord
    | "judged-different-still-joined"
    | "dates-cannot-tell"
    | "joined-on-one-day"
    | "befores-form-a-cycle"
    | "observed-later"
    | "no-basis"
    | "reference-clash";
  /**
   * The finding, judgment, record or entry it is about; for a `reference-clash`, the reference two things share (its kind,
   * marker and id); for a `no-stop-date`, the source whose list gives no stop date, one item for each (C6h).
   */
  readonly about: string;
  /** The reference of what it is about, where that has one. */
  readonly aboutRef?: string;
  /** What it names, each with what it is. */
  readonly names: readonly ReviewName[];
  /** For a patient profile, how many records' current versions name it. */
  readonly records?: number;
  /**
   * Of a `profile-unanswered` item whose profile is a patient profile, the two bodies of `judge` that answer it, without
   * the `id` a screen adds. None where the pod has no one subject, and where the item's reference is not a patient-profile: one,
   * which `judge` takes no About over.
   */
  readonly answers?: {
    readonly isMe: ProfileAnswer<"about">;
    readonly notMe: ProfileAnswer<"notAbout">;
  };
  /**
   * For a `no-longer-joined` pair whose Same a release withdrew, the release: the rule list version that declared the
   * Same's rule wrong (N15). None for a pair whose Same lapsed.
   */
  readonly release?: string;
}

/** A body of `judge` that says a patient profile is, or is not, the pod's subject's. */
export interface ProfileAnswer<Verdict extends "about" | "notAbout"> {
  readonly verdict: Verdict;
  readonly subject: string;
  readonly members: string[];
}

/** A thing a review item names: a record, a revision of one, or a patient profile (of a `profile-*` item). */
export interface ReviewName {
  readonly iri: string;
  /** The reference of what it names, where that has one. */
  readonly ref?: string;
  readonly is: "record" | "revision" | "profile" | "other";
}

/** A review item as `review` finds it, before each name is said to be what it is. */
type Listed = Omit<ReviewItem, "names"> & { readonly names: readonly string[] };

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const text = (row: DatabaseRow, column: string): string | null => {
  const value = row[column];
  return value === null || value === undefined ? null : String(value);
};
const iri = (row: DatabaseRow, column: string): string | null => {
  const value = text(row, column);
  return value === null ? null : long(value);
};
/** `{ [key]: reference }` of a thing that has one, else nothing. */
const refd = (
  key: string,
  reference: string | undefined,
): Record<string, string> =>
  reference === undefined ? {} : { [key]: reference };
/** `{ documentRefs }` of documents that all have a reference, else nothing. */
const refsOf = (
  references: ShortReferences,
  documents: readonly string[],
): { documentRefs?: string[] } => {
  const refs = documents.map((each) => references.of(long(each)));
  return refs.length > 0 && refs.every((each) => each !== undefined)
    ? { documentRefs: refs as string[] }
    : {};
};
const list = (rows: DatabaseRow[], column: string): string[] =>
  rows.map((row) => long(String(row[column])));

/** A cursor's sort key as strings, refused when it does not hold `length` of them. */
function keyOf(
  cursor: string,
  query: Readonly<Record<string, unknown>>,
  length: number,
): string[] {
  const key = fromCursor(cursor, query);
  if (key.length !== length || !key.every((each) => typeof each === "string"))
    throw new Refusal(`not a cursor: ${cursor}`);
  return key as string[];
}

function compareKeys(a: readonly string[], b: readonly string[]): number {
  for (let at = 0; at < a.length; at++) {
    const x = a[at] ?? "";
    const y = b[at] ?? "";
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** A value a version states, with its datatype (`''` for an IRI). */
interface Said {
  readonly object: string;
  readonly datatype: string;
}

/** A condition's period, as the matcher's rule R8 reads it, and whether its end is unknown. */
interface Period {
  readonly from: string;
  readonly to: string;
  readonly open: boolean;
}

/** The days a date covers: a year or a month as its first and last day, else its day. */
function daysOf({ object, datatype }: Said): [string, string] {
  if (datatype === "xsd:gYear")
    return [`${object.slice(0, 4)}-01-01`, `${object.slice(0, 4)}-12-31`];
  if (datatype === "xsd:gYearMonth")
    return [`${object.slice(0, 7)}-01`, `${object.slice(0, 7)}-31`];
  return [object.slice(0, 10), object.slice(0, 10)];
}

/**
 * A condition's period from its onset, abatement and clinical status, or none without an onset: it ends at its
 * abatement when that is a date ending on or after its onset begins; else it keeps going when its status is active,
 * recurrence or relapse; else its end is unknown, and it is taken to end with its onset.
 */
function conditionPeriod(
  said: Readonly<Record<string, Said>>,
): Period | undefined {
  const onset = said["cascade:onsetDate"];
  if (onset === undefined) return undefined;
  const [from, onsetTo] = daysOf(onset);
  const end = said["cascade:abatementDate"];
  const endTo =
    end !== undefined &&
    ["xsd:date", "xsd:dateTime", "xsd:gYearMonth", "xsd:gYear"].includes(
      end.datatype,
    )
      ? daysOf(end)[1]
      : "";
  const ends = endTo !== "" && endTo >= from;
  const keepsGoing = ["active", "recurrence", "relapse"].includes(
    said["cascade:clinicalStatus"]?.object ?? "",
  );
  return {
    from,
    to: ends ? endTo : keepsGoing ? "9999-12-31" : onsetTo,
    open: !ends && !keepsGoing,
  };
}

/** Whether a judgment stands: neither withdrawn nor replaced by a judgment that stands (the derived `taken_back`). */
const STANDS = (judgment: string): string =>
  `NOT EXISTS (SELECT 1 FROM taken_back WHERE taken_back.judgment = ${judgment})`;

const IS_PERSON = (agent: string): string =>
  `EXISTS (SELECT 1 FROM is_a WHERE subject = ${agent} AND class = 'prov:Person')`;

/** Whether a clinical record is not the subject's (M2c): it has no current version, or `not_the_subjects` lists it. */
const NOT_THE_SUBJECTS = (record: string): string =>
  `(NOT EXISTS (SELECT 1 FROM current WHERE current.record = ${record})
    OR ${record} IN (SELECT record FROM not_the_subjects))`;

/** Whether a judgment names a clinical record that is not the subject's: an item of it stands only while none is. */
const NAMES_A_STRANGER = (judgment: string): string =>
  `EXISTS (SELECT 1 FROM judgment_member stranger
           JOIN record ON record.iri = stranger.member
           JOIN record_kind ON record_kind.class = record.kind AND record_kind.clinical = 1
             AND record_kind.class <> 'cascade:HealthcarePractitioner'
           WHERE stranger.judgment = ${judgment} AND ${NOT_THE_SUBJECTS("stranger.member")})`;

/**
 * The two tables of a `WITH` clause: `made(thing, kind, act)`, a record by the act that generated a revision of it, a
 * judgment or a note by the act that generated it; `used(act, thing)`, what an act used. A note has no table, and an act
 * no file gave a class or a participant has no row, so what such an act used is in `other`.
 */
const MADE_AND_USED = `
  used AS (SELECT activity AS act, used AS thing FROM activity_used
           UNION SELECT subject, object FROM other WHERE predicate = 'prov:used'),
  made AS (
    SELECT r.record AS thing, 'record' AS kind, ra.activity AS act
      FROM revision r JOIN revision_activity ra ON ra.revision = r.iri WHERE r.record IS NOT NULL
    UNION SELECT judgment, 'judgment', activity FROM judgment_activity
    UNION SELECT note.subject, 'note', gen.object FROM is_a note
      JOIN other gen ON gen.subject = note.subject AND gen.predicate = 'prov:wasGeneratedBy'
      WHERE note.class = 'oa:Annotation'
        AND EXISTS (SELECT 1 FROM other why WHERE why.subject = note.subject AND why.predicate = 'oa:motivatedBy'))`;

/** Whether a matcher judgment is withdrawn: a release retracted an assertion of it, and every one is retracted (N15). */
const WITHDRAWN = (judgment: string): string =>
  `(EXISTS (SELECT 1 FROM matcher_assertion wa JOIN activity_invalidated wi ON wi.thing = wa.iri
            JOIN activity_used wu ON wu.activity = wi.activity WHERE wa.judgment = ${judgment})
    AND NOT EXISTS (SELECT 1 FROM matcher_assertion wk WHERE wk.judgment = ${judgment}
                    AND NOT EXISTS (SELECT 1 FROM activity_invalidated WHERE thing = wk.iri)))`;

const DATE_TIME = "http://www.w3.org/2001/XMLSchema#dateTime";

/**
 * The acts that say no one knows when they were (cascade:ValueAbsentForReason of their time): few, and looked up once, from
 * the property the reason is for.
 */
const UNDATED_ACTS = `undated(act) AS MATERIALIZED (
           SELECT why.subject FROM other of_time INDEXED BY other_value
           CROSS JOIN other why INDEXED BY other_value ON why.predicate = 'cascade:valueAbsentForReason' AND why.object = of_time.subject
           WHERE of_time.predicate = 'cascade:absentValueProperty'
             AND of_time.object IN ('prov:startedAtTime', 'prov:generatedAtTime'))`;

/** One revision of a record: the version it carries, the documents it was read from, and whether it is current. */
interface RevisionRead {
  readonly revision: string;
  readonly version: string | null;
  readonly documents: readonly string[];
  readonly current: boolean;
}

/**
 * One member of an entry, by its current revision, that revision's version and the documents it was read from. Members
 * are given in order: the lead, then the member that would lead the rest without it, and so on.
 */
export interface MemberRead {
  readonly record: string;
  readonly revision: string | null;
  readonly version: string | null;
  /** Present, as `true`, only on a member whose current version makes a negative statement (M26): it says no, whatever its entry says. */
  readonly negative?: true;
  /** When a source was last seen to give its current state, as `Revision` has it. */
  readonly lastObservedAsOf?: string;
  readonly lastObservedAsOfBasis?: string;
  readonly documents: readonly string[];
  /** The documents' references, in the same order. */
  readonly documentRefs?: readonly string[];
}

/** `lastObservedAsOf` and its basis, as the store holds them: each left out where there is none. */
function lastObserved(
  observed: unknown,
  basis: unknown,
): Pick<MemberRead, "lastObservedAsOf" | "lastObservedAsOfBasis"> {
  const word =
    typeof basis === "string" ? observedAsOfBasis(long(basis)) : undefined;
  return {
    ...(typeof observed === "string" ? { lastObservedAsOf: observed } : {}),
    ...(word === undefined ? {} : { lastObservedAsOfBasis: word }),
  };
}

export class Reads {
  readonly #revisionRows;
  readonly #subjects;
  readonly #members;
  readonly #membersMany;
  readonly #references;
  readonly #details;
  readonly #gaps;
  #ladders: CurrentRevisions | undefined;

  constructor(readonly db: Database) {
    this.#details = new PersonDetails(db);
    this.#references = new ShortReferences(db);
    this.#gaps = new AdapterGaps(db, this.#references);
    this.#subjects = db.prepare(
      "SELECT subject FROM is_a WHERE class = 'cascade:Subject' LIMIT 2",
    );
    this.#revisionRows = db.prepare(
      `SELECT revision.iri AS revision, revision.version, current.revision IS NOT NULL AS current,
              json_group_array(read.document) FILTER (WHERE read.document IS NOT NULL) AS documents
       FROM revision
       LEFT JOIN current ON current.record = revision.record AND current.revision = revision.iri
       LEFT JOIN revision_document read ON read.revision = revision.iri
       WHERE revision.record = ?
       GROUP BY revision.iri ORDER BY revision.iri`,
    );
    this.#members = db.prepare(
      `SELECT member.record, member.negative, current.revision, current.version, current.observed, current.observed_basis,
              json_group_array(read.document) FILTER (WHERE read.document IS NOT NULL) AS documents
       FROM entry_member member
       LEFT JOIN current ON current.record = member.record
       LEFT JOIN revision_document read ON read.revision = current.revision
       WHERE member.entry = ?
       GROUP BY member.record ORDER BY member.place`,
    );
    this.#membersMany = db.prepare(
      `SELECT member.entry, member.record, member.negative, current.revision, current.version, current.observed, current.observed_basis,
              json_group_array(read.document) FILTER (WHERE read.document IS NOT NULL) AS documents
       FROM json_each(?) wanted
       CROSS JOIN entry_member member ON member.entry = wanted.value
       LEFT JOIN current ON current.record = member.record
       LEFT JOIN revision_document read ON read.revision = current.revision
       GROUP BY member.entry, member.record ORDER BY member.entry, member.place`,
    );
  }

  /** The ladder over the store's rows, its statements made once: it holds nothing between two reads. */
  #ladder(): CurrentRevisions {
    return (this.#ladders ??= new CurrentRevisions(this.db));
  }

  /** The judgments naming a thing, or a revision of it, as a member, each once. */
  #judgments(member: string): JudgmentRef[] {
    const key = short(member);
    const members = this.db.prepare(
      "SELECT member FROM judgment_member WHERE judgment = ?",
    );
    return this.db
      .prepare(
        `SELECT j.iri, j.verdict, j.attributed_to, j.generated_at, j.from_member, j.earlier_member, ${STANDS("j.iri")} AS stands
         FROM judgment j
         WHERE j.iri IN (
           SELECT judgment FROM judgment_member WHERE member = ?
           UNION
           SELECT m.judgment FROM revision r JOIN judgment_member m ON m.member = r.iri WHERE r.record = ?)
         ORDER BY j.generated_at_instant, j.iri`,
      )
      .all(key, key)
      .map((row) => {
        const from = iri(row, "from_member");
        const earlier = iri(row, "earlier_member");
        const refs = members
          .all(short(String(row["iri"])))
          .map((each) => long(String(each["member"])))
          .sort()
          .map((each) => this.#references.of(each));
        return {
          id: long(String(row["iri"])),
          ...refd("ref", this.#references.of(long(String(row["iri"])))),
          verdict: iri(row, "verdict"),
          by: iri(row, "attributed_to"),
          at: text(row, "generated_at"),
          stands: Number(row["stands"]) === 1,
          ...(from === null
            ? {}
            : { from, ...refd("fromRef", this.#references.of(from)) }),
          ...(earlier === null
            ? {}
            : { earlier, ...refd("earlierRef", this.#references.of(earlier)) }),
          ...(refs.length > 0 && refs.every((each) => each !== undefined)
            ? { members: refs as string[] }
            : {}),
        };
      });
  }

  /**
   * `GET /records/{id}`: the record, its heads, the judgments naming it and, asked for, its every revision; of a patient
   * profile or an organization what its current version says, its identifiers only when `include` names them; and what
   * its adapter reported of it, when `include` names `adapterGaps`.
   */
  record(
    id: string,
    {
      history = false,
      include = [],
    }: { history?: boolean; readonly include?: readonly RecordInclude[] } = {},
  ): RecordRead | undefined {
    if (
      !Array.isArray(include) ||
      include.some((each: RecordInclude) => !RECORD_INCLUDES.includes(each)) ||
      new Set(include).size < include.length
    )
      throw new Refusal(
        'include takes a list of what to give beside the rest, each once: "identifiers", the identifiers of a patient profile or an organization, and "adapterGaps", what the adapter reported of the record and did not write',
      );
    const asked: readonly RecordInclude[] = include;
    const read = this.#record(id, history, true, asked.includes("identifiers"));
    return read === undefined || !asked.includes("adapterGaps")
      ? read
      : { ...read, adapterGaps: this.#gaps.ofRecord(read.id) };
  }

  /** A record as `record` gives it, with its references only when `refs`. */
  #record(
    id: string,
    history: boolean,
    refs: boolean,
    identifiers = false,
  ): RecordRead | undefined {
    const key = short(id);
    const row = this.db
      .prepare(
        `SELECT kind, source_record_id, current.revision, current.version,
           (SELECT entry FROM entry_member WHERE entry_member.record = record.iri) AS entry
         FROM record LEFT JOIN current ON current.record = record.iri WHERE iri = ?`,
      )
      .get(key);
    if (row === undefined) return undefined;
    const heads = list(
      this.db
        .prepare(
          `SELECT iri FROM revision r WHERE record = ? AND NOT EXISTS (
             SELECT 1 FROM revision_follows f JOIN revision later ON later.iri = f.revision
             WHERE f.earlier = r.iri AND later.record = r.record)
           ORDER BY iri`,
        )
        .all(key),
      "iri",
    );
    const refOf = (name: string | null) =>
      !refs || name === null ? undefined : this.#references.of(long(name));
    const version =
      row["version"] === null || row["version"] === undefined
        ? null
        : long(String(row["version"]));
    return {
      id: long(key),
      ...refd("ref", refOf(key)),
      kind: KINDS[String(row["kind"])] ?? long(String(row["kind"])),
      sourceRecordId: text(row, "source_record_id"),
      heads,
      current:
        row["revision"] === null || row["revision"] === undefined
          ? null
          : {
              revision: long(String(row["revision"])),
              ...refd("revisionRef", refOf(String(row["revision"]))),
              version: long(String(row["version"])),
              ...refd("versionRef", refOf(version)),
            },
      entry: text(row, "entry"),
      ...refd("entryRef", refOf(text(row, "entry"))),
      ...(history ? { revisions: this.#revisions(key, refs) } : {}),
      ...this.#said(key, String(row["kind"]), version, identifiers),
      judgments: refs
        ? this.#judgments(key)
        : this.#judgments(key).map(({ ref: _, ...each }) => each),
    };
  }

  /** What the version says of its person or organization, unless a judgment leaves the record out. */
  #said(
    record: string,
    kind: string,
    version: string | null,
    identifiers: boolean,
  ): Pick<RecordRead, "profile" | "organization"> {
    if (
      version === null ||
      (kind !== "cascade:PatientProfile" && kind !== "cascade:Organization") ||
      this.leftOutRecord(record)
    )
      return {};
    const key = short(version);
    return kind === "cascade:PatientProfile"
      ? { profile: this.#details.profile(key, identifiers) }
      : { organization: this.#details.organization(key, identifiers) };
  }

  /** Whether `left_out` lists the record: of a profile or an organization, that a judgment calls it erroneous. */
  leftOutRecord(record: string): boolean {
    return (
      this.db
        .prepare("SELECT 1 FROM left_out WHERE record = ? LIMIT 1")
        .get(short(record)) !== undefined
    );
  }

  #revisions(record: string, refs: boolean): Revision[] {
    const many = (sql: string, revision: string): string[] =>
      list(this.db.prepare(sql).all(revision), "o");
    const running = new Map(
      this.#ladder()
        .candidates(record)
        .map((each) => [each.iri, each]),
    );
    return this.db
      .prepare(
        `SELECT iri, version, generated_at, source_changed, observed_as_of, observed_as_of_basis FROM revision
         WHERE record = ? ORDER BY generated_at_instant, iri`,
      )
      .all(record)
      .map((row) => {
        const revision = String(row["iri"]);
        const named = many(
          "SELECT document AS o FROM revision_document WHERE revision = ? ORDER BY document",
          revision,
        );
        const documents = {
          documents: named,
          ...(refs ? refsOf(this.#references, named) : {}),
        };
        return {
          id: long(revision),
          ...(refs ? refd("ref", this.#references.of(long(revision))) : {}),
          version: iri(row, "version"),
          ...(refs
            ? refd("versionRef", this.#references.of(iri(row, "version") ?? ""))
            : {}),
          written: text(row, "generated_at"),
          sourceChanged: text(row, "source_changed"),
          observedAsOf: text(row, "observed_as_of"),
          observedAsOfBasis:
            observedAsOfBasis(long(text(row, "observed_as_of_basis") ?? "")) ??
            null,
          ...lastObserved(
            running.get(revision)?.observed,
            running.get(revision)?.basis,
          ),
          ...documents,
          acts: many(
            "SELECT activity AS o FROM revision_activity WHERE revision = ? ORDER BY activity",
            revision,
          ),
          follows: many(
            "SELECT earlier AS o FROM revision_follows WHERE revision = ? ORDER BY earlier",
            revision,
          ),
        };
      });
  }

  static readonly #IMPORT_ROWS = `
    SELECT a.iri, a.started_at, a.started_at_instant, a.label,
      EXISTS (SELECT 1 FROM is_a WHERE subject = a.iri AND class = 'cascade:DocumentImport') AS is_import,
      (SELECT o.object FROM activity_association aa JOIN association s ON s.iri = aa.association
         JOIN other o ON o.subject = s.plan AND o.predicate = 'rdfs:label'
       WHERE aa.activity = a.iri ORDER BY o.object LIMIT 1) AS adapter,
      (SELECT count(DISTINCT r.record) FROM revision_activity ra JOIN revision r ON r.iri = ra.revision
       WHERE ra.activity = a.iri AND NOT EXISTS (SELECT 1 FROM revision_follows WHERE revision = r.iri)) AS added,
      (SELECT count(DISTINCT r.record) FROM revision_activity ra JOIN revision r ON r.iri = ra.revision
       WHERE ra.activity = a.iri AND EXISTS (SELECT 1 FROM revision_follows WHERE revision = r.iri)) AS changed,
      (SELECT j.iri || ' ' || j.about FROM judgment_member m
         JOIN counting_judgment j ON j.iri = m.judgment AND j.verdict = 'cascade:ImportedFor'
       WHERE m.member = a.iri AND j.about IS NOT NULL
       ORDER BY j.generated_at_instant DESC, j.iri LIMIT 1) AS imported_for
    FROM activity a
    WHERE EXISTS (SELECT 1 FROM is_a WHERE subject = a.iri
                  AND class IN ('cascade:DocumentImport', 'cascade:HandEntrySession'))`;

  #importRow(row: DatabaseRow): ImportRow {
    const act = String(row["iri"]);
    const documents = list(
      this.db
        .prepare(
          `SELECT used FROM activity_used WHERE activity = ?
           AND used NOT IN (SELECT iri FROM message) ORDER BY used`,
        )
        .all(act),
      "used",
    );
    return {
      id: long(act),
      kind: Number(row["is_import"]) === 1 ? "import" : "entry",
      started: text(row, "started_at"),
      label: text(row, "label"),
      adapter: text(row, "adapter"),
      documents,
      ...refsOf(this.#references, documents),
      added: Number(row["added"]),
      changed: Number(row["changed"]),
      importedFor: this.#importedFor(row["imported_for"]),
    };
  }

  /** The standing naming of an import and the person it names, by their references; null when none stands. */
  #importedFor(named: unknown): ImportedFor | null {
    if (typeof named !== "string") return null;
    const [judgment = "", person = ""] = named.split(" ").map(long);
    return {
      judgment: this.#references.of(judgment) ?? judgment,
      person: this.#references.of(person) ?? person,
    };
  }

  /**
   * The clinical folder, regenerated from the store: for each kind, a file `<kind>.json` holding every record of it as
   * `record` gives it, in IRI order. Derived and never the source of anything; written again whenever asked.
   */
  clinical(): Map<string, RecordRead[]> {
    const files = new Map<string, RecordRead[]>();
    for (const row of this.db
      .prepare("SELECT iri FROM record WHERE kind IS NOT NULL ORDER BY iri")
      .all()) {
      const read = this.#record(String(row["iri"]), false, false);
      if (read === undefined) continue;
      const name = `${read.kind.replace(/[^a-z0-9-]/gi, "-")}.json`;
      files.set(name, [...(files.get(name) ?? []), read]);
    }
    return files;
  }

  /** `GET /counts`: for each kind the pod holds, its records, those with a current version, and its entries. */
  counts(): KindCount[] {
    return this.db
      .prepare(
        `SELECT record.kind, count(*) AS records, count(current.record) AS current,
           count(DISTINCT entry_member.entry) AS entries
         FROM record LEFT JOIN current ON current.record = record.iri
         LEFT JOIN entry_member ON entry_member.record = record.iri
         WHERE record.kind IS NOT NULL GROUP BY record.kind`,
      )
      .all()
      .map((row) => ({
        kind: KINDS[String(row["kind"])] ?? long(String(row["kind"])),
        records: Number(row["records"]),
        current: Number(row["current"]),
        entries: Number(row["entries"]),
      }))
      .sort((a, b) => a.kind.localeCompare(b.kind));
  }

  /**
   * `GET /imports`: each import and entry session, oldest first or with `order: "desc"` newest first, `limit` at a time.
   * With `since`, those put into the pod at or after it: one that started then, or an entry written then though it was said
   * on an earlier day or on one no one knows.
   */
  imports({
    since,
    order,
    limit: asked,
    cursor,
  }: {
    since?: string;
    order?: "asc" | "desc";
    limit?: number;
    cursor?: string;
  } = {}): Page<ImportRow> {
    const limit = pageLimit(asked);
    const descending = oneOf("order", order, ["asc", "desc"]) === "desc";
    const query = { since, order: descending ? "desc" : "asc" };
    const after = cursor === undefined ? undefined : keyOf(cursor, query, 2);
    const direction = descending ? "DESC" : "ASC";
    const rows = this.db
      .prepare(
        `${Reads.#IMPORT_ROWS}
         AND (? IS NULL OR a.started_at_instant >= ?
              OR EXISTS (SELECT 1 FROM is_a entry WHERE entry.subject = a.iri AND entry.class = 'cascade:HandEntrySession')
                 AND EXISTS (SELECT 1 FROM revision_activity wrote JOIN revision ON revision.iri = wrote.revision
                             WHERE wrote.activity = a.iri AND revision.generated_at_instant >= ?))
         AND (? IS NULL OR (coalesce(a.started_at_instant, ''), a.iri) ${descending ? "<" : ">"} (?, ?))
         ORDER BY coalesce(a.started_at_instant, '') ${direction}, a.iri ${direction} LIMIT ?`,
      )
      .all(
        since ?? null,
        since ?? null,
        since ?? null,
        after?.[0] ?? null,
        after?.[0] ?? null,
        after?.[1] ?? null,
        limit + 1,
      );
    const items = rows.slice(0, limit).map((row) => this.#importRow(row));
    const last = rows[limit - 1];
    return rows.length > limit && last !== undefined
      ? {
          items,
          next: toCursor(query, [
            String(last["started_at_instant"] ?? ""),
            String(last["iri"]),
          ]),
        }
      : { items };
  }

  /**
   * `GET /activity`: every act that changed the pod, oldest first, `limit` at a time (the vocabulary's
   * queries/reads/activity.rq). An import, entry session, connect, sync, matcher run or rule list version migration is
   * one from when it started, a row for each of those classes it has; a judgment, note or question from when it was
   * generated, said by whom it is attributed to; a retraction, an act that took something back, from when it started,
   * said by whom it is associated with. A release's retraction, which has no time and no one (N15), is listed from when
   * the earliest migration it was informed by started, said by the release, with that migration as its cause; the
   * migration's own file says the retraction was informed by it, so that statement is in `other`. An
   * import is said by whoever each document it used is attributed to, a matcher
   * run by the Cascade matcher, any other act by its author; each is written down by its recorder, if it names one.
   * At one instant an act with no cause comes before one with a cause, so a matcher run comes after the act it took.
   * What was said on a day no one knows comes before every act with a time.
   */
  activity({
    limit: asked,
    cursor,
  }: { limit?: number; cursor?: string } = {}): Page<ActivityRow> {
    const limit = pageLimit(asked);
    const causeOf = this.db.prepare(
      "SELECT earlier FROM activity_informed_by WHERE activity = ? ORDER BY earlier LIMIT 1",
    );
    const acts = this.db
      .prepare(
        `WITH kinds(class, kind) AS (VALUES ('cascade:DocumentImport', 'import'), ('cascade:HandEntrySession', 'entry'),
           ('cascade:ConnectToServer', 'connect'), ('cascade:SyncFromAnotherWriter', 'sync'),
           ('cascade:MatcherRun', 'matcher'), ('cascade:RuleListVersionMigration', 'migration')),
         ${UNDATED_ACTS},
         migrated(retraction, migration, started_at, started_at_instant) AS (
           SELECT informed.activity, m.iri, m.started_at, m.started_at_instant
           FROM (SELECT activity, earlier FROM activity_informed_by
                 UNION SELECT subject, object FROM other WHERE predicate = 'prov:wasInformedBy' AND datatype = '')
                informed
           JOIN is_a mi ON mi.subject = informed.earlier AND mi.class = 'cascade:RuleListVersionMigration'
           JOIN activity m ON m.iri = informed.earlier AND m.started_at IS NOT NULL)
         SELECT a.iri, kinds.kind, a.started_at AS started, a.started_at_instant AS instant, a.label,
           NULL AS release, NULL AS migration
         FROM activity a JOIN is_a i ON i.subject = a.iri JOIN kinds ON kinds.class = i.class
         WHERE a.started_at IS NOT NULL
         UNION ALL
         SELECT j.iri, 'judgment', j.generated_at, j.generated_at_instant, NULL, NULL, NULL FROM judgment j
         WHERE j.generated_at IS NOT NULL AND j.attributed_to IS NOT NULL
         UNION ALL
         SELECT n.subject, 'note', t.object, t.datatype, NULL, NULL, NULL FROM is_a n
         JOIN other t ON t.subject = n.subject AND t.predicate = 'prov:generatedAtTime'
         WHERE n.class = 'oa:Annotation'
           AND EXISTS (SELECT 1 FROM other WHERE subject = n.subject AND predicate = 'prov:wasAttributedTo')
         UNION ALL
         SELECT a.iri, 'retraction', a.started_at, a.started_at_instant, a.label, NULL, NULL FROM activity a
         WHERE a.started_at IS NOT NULL
           AND EXISTS (SELECT 1 FROM activity_invalidated WHERE activity = a.iri)
           AND EXISTS (SELECT 1 FROM activity_agent WHERE activity = a.iri)
         UNION ALL
         SELECT a.iri, kinds.kind, NULL, NULL, a.label, NULL, NULL FROM undated CROSS JOIN activity a ON a.iri = undated.act
         JOIN is_a i ON i.subject = a.iri JOIN kinds ON kinds.class = i.class
         WHERE a.started_at IS NULL
         UNION ALL
         SELECT a.iri, 'retraction', NULL, NULL, a.label, NULL, NULL FROM undated CROSS JOIN activity a ON a.iri = undated.act
         WHERE a.started_at IS NULL
           AND EXISTS (SELECT 1 FROM activity_invalidated WHERE activity = a.iri)
           AND EXISTS (SELECT 1 FROM activity_agent WHERE activity = a.iri)
         UNION ALL
         SELECT j.iri, 'judgment', NULL, NULL, NULL, NULL, NULL FROM undated CROSS JOIN judgment j ON j.iri = undated.act
         WHERE j.generated_at IS NULL AND j.attributed_to IS NOT NULL
         UNION ALL
         SELECT n.subject, 'note', NULL, NULL, NULL, NULL, NULL FROM undated
         CROSS JOIN is_a n ON n.subject = undated.act AND n.class = 'oa:Annotation'
         WHERE NOT EXISTS (SELECT 1 FROM other WHERE subject = n.subject AND predicate = 'prov:generatedAtTime')
           AND EXISTS (SELECT 1 FROM other WHERE subject = n.subject AND predicate = 'prov:wasAttributedTo')
         UNION ALL
         SELECT DISTINCT taken.activity, 'retraction', m.started_at, m.started_at_instant, NULL, used.used, m.migration
         FROM activity_invalidated taken
         JOIN activity_used used ON used.activity = taken.activity
         JOIN migrated m ON m.retraction = taken.activity
         WHERE NOT EXISTS (
           SELECT 1 FROM migrated e
           WHERE e.retraction = m.retraction
             AND (e.started_at_instant < m.started_at_instant
                  OR (e.started_at_instant = m.started_at_instant AND e.migration < m.migration)))`,
      )
      .all()
      .map((row) => {
        const act = String(row["iri"]);
        const kind = String(row["kind"]) as ActivityRow["kind"];
        const started = text(row, "started");
        const cause =
          kind === "matcher"
            ? text(causeOf.get(act) ?? {}, "earlier")
            : text(row, "migration");
        // A note's time is in `other`, with its datatype in the column an act's instant is in.
        const instant =
          started === null
            ? ""
            : kind === "note"
              ? (instantKey(started, long(String(row["instant"]))) ?? started)
              : String(row["instant"] ?? started);
        return {
          act,
          kind,
          started,
          label: text(row, "label"),
          release: text(row, "release"),
          cause,
          key: [instant, cause === null ? "0" : "1", act, kind],
        };
      })
      .sort((a, b) => compareKeys(a.key, b.key));
    const after = cursor === undefined ? undefined : keyOf(cursor, {}, 4);
    const left =
      after === undefined
        ? acts
        : acts.filter((one) => compareKeys(one.key, after) > 0);
    const page = left.slice(0, limit);
    const items = page.map((one) =>
      this.#activityRow(
        one.act,
        one.kind,
        one.started,
        one.label,
        one.cause === null ? null : long(one.cause),
        one.release,
      ),
    );
    const last = page[page.length - 1];
    return left.length > limit && last !== undefined
      ? { items, next: toCursor({}, last.key) }
      : { items };
  }

  #activityRow(
    act: string,
    kind: ActivityRow["kind"],
    started: string | null,
    label: string | null,
    cause: string | null,
    release: string | null,
  ): ActivityRow {
    const agents = (sql: string, ...values: string[]): Agent[] =>
      this.db
        .prepare(sql)
        .all(...values)
        .map((row) => String(row["agent"]))
        .filter((each, at, all) => all.indexOf(each) === at)
        .map((agent) => this.#agent(agent));
    const roled = (activity: string, role: string): Agent[] =>
      agents(
        `SELECT s.agent FROM activity_association aa JOIN association s ON s.iri = aa.association
         JOIN association_role r ON r.association = s.iri
         WHERE aa.activity = ? AND r.role = ? AND s.agent IS NOT NULL ORDER BY s.agent`,
        activity,
        role,
      );
    const proposedIn = (activity: string): boolean =>
      this.db
        .prepare(
          `SELECT 1 FROM activity_association aa JOIN association_role r ON r.association = aa.association
           WHERE aa.activity = ? AND r.role = 'cascade:ModelProposerRole'`,
        )
        .get(activity) !== undefined;
    const proposerIn = (activities: readonly string[]): Proposer | null => {
      if (activities.length === 0) return null;
      const model = this.db
        .prepare(
          `SELECT s.agent FROM activity_association aa JOIN association s ON s.iri = aa.association
           JOIN association_role r ON r.association = s.iri
           WHERE aa.activity IN (${activities.map(() => "?").join(", ")}) AND r.role = 'cascade:ModelProposerRole'
             AND s.agent IS NOT NULL
           ORDER BY s.agent LIMIT 1`,
        )
        .get(...activities);
      if (model === undefined) return null;
      const agent = String(model["agent"]);
      // A model that states more than one label or version is named by the one whose text sorts first.
      const first = (column: string, predicate: string): string | null =>
        text(
          this.db
            .prepare(
              `SELECT MIN(v) AS v FROM (
                 SELECT ${column} AS v FROM agent WHERE iri = ?
                 UNION ALL SELECT object FROM other WHERE subject = ? AND predicate = ?)`,
            )
            .get(agent, agent, predicate) ?? {},
          "v",
        );
      return {
        id: long(agent),
        label: first("label", "rdfs:label"),
        version: first("version", "pav:version"),
      };
    };
    const count = (sql: string): number =>
      Number(this.db.prepare(sql).get(act)?.["n"] ?? 0);
    if (kind === "judgment" || kind === "note") {
      // What generated it: an entry session, or an act the file names only by what took part in it.
      const generated = this.db
        .prepare(
          kind === "judgment"
            ? "SELECT activity AS act FROM judgment_activity WHERE judgment = ? ORDER BY activity"
            : "SELECT object AS act FROM other WHERE subject = ? AND predicate = 'prov:wasGeneratedBy' ORDER BY object",
        )
        .all(act)
        .map((row) => String(row["act"]));
      return {
        id: long(act),
        kind,
        started,
        label: text(
          this.db
            .prepare(
              "SELECT object FROM other WHERE subject = ? AND predicate = 'rdfs:label' ORDER BY object LIMIT 1",
            )
            .get(act) ?? {},
          "object",
        ),
        adapter: null,
        proposedByModel: generated.some(proposedIn),
        proposedBy: proposerIn(generated),
        saidBy:
          kind === "judgment"
            ? agents(
                "SELECT attributed_to AS agent FROM judgment WHERE iri = ?",
                act,
              )
            : agents(
                "SELECT object AS agent FROM other WHERE subject = ? AND predicate = 'prov:wasAttributedTo' ORDER BY object",
                act,
              ),
        writtenDownBy: generated.flatMap((one) =>
          roled(one, "cascade:EntererRole"),
        ),
        records: count(
          kind === "judgment"
            ? "SELECT count(DISTINCT member) AS n FROM judgment_member WHERE judgment = ?"
            : "SELECT count(DISTINCT object) AS n FROM other WHERE subject = ? AND predicate = 'oa:hasTarget'",
        ),
        cause: null,
      };
    }
    return {
      id: long(act),
      kind,
      started,
      label,
      adapter:
        kind === "import"
          ? text(
              this.db
                .prepare(
                  `SELECT o.object FROM activity_association aa JOIN association s ON s.iri = aa.association
                   JOIN other o ON o.subject = s.plan AND o.predicate = 'rdfs:label'
                   WHERE aa.activity = ? ORDER BY o.object LIMIT 1`,
                )
                .get(act) ?? {},
              "object",
            )
          : null,
      proposedByModel: proposedIn(act),
      proposedBy: proposerIn([act]),
      saidBy:
        kind === "import"
          ? // A document no revision came from is not in `document`: what it is attributed to is in `other`.
            agents(
              `SELECT d.agent FROM activity_used u JOIN document_attributed_to d ON d.document = u.used
               WHERE u.activity = ?
               UNION SELECT o.object FROM activity_used u
               JOIN other o ON o.subject = u.used AND o.predicate = 'prov:wasAttributedTo'
               WHERE u.activity = ? ORDER BY 1`,
              act,
              act,
            )
          : kind === "matcher"
            ? [this.#agent("cascade:CascadeMatcher")]
            : release !== null
              ? [this.#agent(release)]
              : kind === "retraction"
                ? agents(
                    "SELECT agent FROM activity_agent WHERE activity = ? ORDER BY agent",
                    act,
                  )
                : roled(act, "cascade:AuthorRole"),
      writtenDownBy:
        kind === "matcher" ? [] : roled(act, "cascade:EntererRole"),
      records: count(
        kind === "retraction"
          ? "SELECT count(DISTINCT thing) AS n FROM activity_invalidated WHERE activity = ?"
          : `SELECT count(DISTINCT r.record) AS n FROM revision_activity ra JOIN revision r ON r.iri = ra.revision
             WHERE ra.activity = ?`,
      ),
      cause,
    };
  }

  /**
   * `GET /audit`: each write call made on the pod, newest first, then by record, `limit` at a time (the vocabulary's
   * queries/reads/audit.rq). The person it was made for is named "the patient" for the subject, else by their label,
   * else by the name their record's current version gives. With `callId`, only the calls that carried that id: no
   * operation's input, the runtime asks it to tell a retry.
   */
  audit({
    limit: asked,
    cursor,
    callId,
  }: {
    limit?: number;
    cursor?: string;
    callId?: string;
  } = {}): Page<AuditRow> {
    const limit = pageLimit(asked);
    const query = callId === undefined ? {} : { callId };
    const after = cursor === undefined ? undefined : keyOf(cursor, query, 2);
    const call = callId === undefined ? null : short(callId);
    const rows = this.db
      .prepare(
        `SELECT a.*, coalesce(a.recorded_instant, '') AS instant,
           (SELECT json_group_array(entity) FROM (SELECT entity FROM write_audit_entity
            WHERE audit = a.iri ORDER BY entity)) AS entities
         FROM write_audit_record a
         WHERE ${call === null ? "1" : "a.call_id = ?"}
           AND (? IS NULL OR coalesce(a.recorded_instant, '') < ?
             OR (coalesce(a.recorded_instant, '') = ? AND a.iri > ?))
         ORDER BY instant DESC, a.iri LIMIT ?`,
      )
      .all(
        ...(call === null ? [] : [call]),
        after?.[0] ?? null,
        after?.[0] ?? null,
        after?.[0] ?? null,
        after?.[1] ?? null,
        limit + 1,
      );
    const words = (term: string | null): string =>
      (term ?? "").replace(/^cascade:/, "").replace(/WriteCall$/, "");
    const items = rows.slice(0, limit).map((row): AuditRow => {
      const person = text(row, "requesting_person");
      return {
        id: long(String(row["iri"])),
        recorded: text(row, "recorded") ?? "",
        action: words(text(row, "action")).toLowerCase() as AuditRow["action"],
        outcome:
          text(row, "outcome") === "cascade:WriteCallRefused"
            ? "refused"
            : "succeeded",
        refusedBecause: text(row, "refused_because"),
        requestedBy: person === null ? null : this.#person(person),
        app: iri(row, "app") ?? "",
        observer: iri(row, "observer") ?? "",
        entities: (JSON.parse(String(row["entities"] ?? "[]")) as string[]).map(
          long,
        ),
        callId: iri(row, "call_id"),
        requestBodyDigest: iri(row, "request_body_digest") ?? "",
      };
    });
    const last = rows[limit - 1];
    return rows.length > limit && last !== undefined
      ? {
          items,
          next: toCursor(query, [String(last["instant"]), String(last["iri"])]),
        }
      : { items };
  }

  /**
   * `GET /conversations/{conversation}/messages`: the conversation's messages in the order of their positions, each
   * once, with the records and notes its words cite (the vocabulary's queries/reads/messages.rq). A message that lacks
   * a position, a time, a speaker or words is not one the query reads. Where the act that generated a message names
   * its speaker in more than one part, the one whose name sorts first is the part.
   */
  messages(conversation: string): MessageRow[] {
    const cited = this.db.prepare(
      "SELECT cited FROM message_reference WHERE message = ? ORDER BY cited",
    );
    const speakers = new Map<
      string,
      { label: string | null; version: string | null }
    >();
    const speaking = (speaker: string) => {
      const known = speakers.get(speaker);
      if (known !== undefined) return known;
      const stated = {
        label: this.#stated(speaker, "label", "rdfs:label"),
        version: this.#stated(speaker, "version", "pav:version"),
      };
      speakers.set(speaker, stated);
      return stated;
    };
    return this.db
      .prepare(
        `SELECT m.iri, m.conversation, m.position, m.generated_at, m.said_by, m.words, m.kind,
           EXISTS (SELECT 1 FROM is_a WHERE subject = m.said_by AND class = 'cascade:Subject') AS patient,
           EXISTS (SELECT 1 FROM is_a WHERE subject = m.said_by AND class = 'cascade:AIModel') AS model,
           (SELECT MIN(r.role) FROM association_role r
            WHERE r.association IN (SELECT aa.association FROM message_activity ma
                                      JOIN activity_association aa ON aa.activity = ma.activity
                                    WHERE ma.message = m.iri)
              AND (SELECT s.agent FROM association s WHERE s.iri = r.association) = m.said_by
              AND r.role <> 'cascade:EntererRole') AS role
         FROM message m
         WHERE m.conversation = ? AND m.position IS NOT NULL AND m.generated_at IS NOT NULL
           AND m.said_by IS NOT NULL AND m.words IS NOT NULL
         ORDER BY m.position, m.iri`,
      )
      .all(short(conversation))
      .map((row) => {
        const speaker = String(row["said_by"]);
        const { label, version } = speaking(speaker);
        return {
          conversation: long(String(row["conversation"])),
          position: Number(row["position"]),
          message: long(String(row["iri"])),
          at: String(row["generated_at"]),
          saidBy: long(speaker),
          saidByName: Number(row["patient"]) === 1 ? "the patient" : label,
          role: iri(row, "role"),
          byAIModel: Number(row["model"]) === 1,
          version,
          kind: iri(row, "kind"),
          words: String(row["words"]),
          cited: list(cited.all(String(row["iri"])), "cited"),
        };
      });
  }

  /** What the pod states of an agent in a column of `agent`, else in `other`: the text that sorts first where it states more than one. */
  #stated(agent: string, column: string, predicate: string): string | null {
    return text(
      this.db
        .prepare(
          `SELECT coalesce((SELECT ${column} FROM agent WHERE iri = ?),
                           (SELECT MIN(object) FROM other WHERE subject = ? AND predicate = ?)) AS v`,
        )
        .get(agent, agent, predicate) ?? {},
      "v",
    );
  }

  /**
   * `GET /conversations`: each conversation the pod holds a message of, the newest last message first: how many
   * messages it holds, the times of its first and last by position, and who said them (queries/reads/conversations.rq).
   */
  conversations(): ConversationRow[] {
    const said = this.db.prepare(
      `SELECT DISTINCT said_by FROM message WHERE conversation = ? AND said_by IS NOT NULL ORDER BY said_by`,
    );
    return this.db
      .prepare(
        `WITH counted AS (
           SELECT conversation, count(*) AS messages, min(position) AS first, max(position) AS last
           FROM message WHERE conversation IS NOT NULL AND position IS NOT NULL GROUP BY conversation)
         SELECT c.conversation, c.messages, f.generated_at AS first_at, l.generated_at AS last_at
         FROM counted c
         JOIN message f ON f.conversation = c.conversation AND f.position = c.first AND f.generated_at IS NOT NULL
         JOIN message l ON l.conversation = c.conversation AND l.position = c.last AND l.generated_at IS NOT NULL
         ORDER BY coalesce(l.generated_at_instant, '') DESC, c.conversation`,
      )
      .all()
      .flatMap((row) => {
        const tookPart = list(said.all(String(row["conversation"])), "said_by");
        return tookPart.length === 0
          ? []
          : [
              {
                conversation: long(String(row["conversation"])),
                messages: Number(row["messages"]),
                firstAt: String(row["first_at"]),
                lastAt: String(row["last_at"]),
                tookPart,
              },
            ];
      });
  }

  /**
   * `GET /made-from-messages`: what was written because of a conversation, a row for each thing and each message the
   * act that wrote it used (queries/reads/made-from-messages.rq). With `thing`, only the messages that record, judgment
   * or note was made from; with `message`, only what was made from that message.
   */
  madeFromMessages({
    thing,
    message,
  }: { thing?: string; message?: string } = {}): MadeFromRow[] {
    const only = [thing, message].map((each) =>
      each === undefined ? null : short(each),
    );
    return this.db
      .prepare(
        `WITH ${MADE_AND_USED}
         SELECT DISTINCT made.thing, made.kind, m.iri AS message, m.conversation, m.position, m.words
         FROM made JOIN used ON used.act = made.act JOIN message m ON m.iri = used.thing
         WHERE m.conversation IS NOT NULL AND m.position IS NOT NULL AND m.words IS NOT NULL
           AND (? IS NULL OR made.thing = ?) AND (? IS NULL OR m.iri = ?)
         ORDER BY made.thing, m.conversation, m.position, m.iri`,
      )
      .all(only[0], only[0], only[1], only[1])
      .map((row) => ({
        thing: long(String(row["thing"])),
        kind: String(row["kind"]) as MadeFromRow["kind"],
        message: long(String(row["message"])),
        conversation: long(String(row["conversation"])),
        position: Number(row["position"]),
        words: String(row["words"]),
      }));
  }

  /**
   * `GET /ai-involvement`: each statement an AI model took part in, a row for each model (queries/reads/ai-involvement.rq).
   * A message is generated by the model that said it. A record, judgment or note is generated by a model that is the
   * author of the act that made it, and assisted by one that took part in it as its informant, its proposer or its
   * enterer where no model is its author. With `thing`, only that statement.
   */
  aiInvolvement({ thing }: { thing?: string } = {}): AiInvolvementRow[] {
    return this.db
      .prepare(
        `WITH ${MADE_AND_USED}
         SELECT DISTINCT thing, kind, involvement, model FROM (
           SELECT m.iri AS thing, 'message' AS kind, 'cascade:AIGenerated' AS involvement, m.said_by AS model
           FROM message m JOIN is_a ai ON ai.subject = m.said_by AND ai.class = 'cascade:AIModel'
           UNION ALL
           SELECT made.thing, made.kind,
             CASE WHEN r.role = 'cascade:AuthorRole' THEN 'cascade:AIGenerated' ELSE 'cascade:AIAssisted' END,
             s.agent
           FROM made
           JOIN activity_association aa ON aa.activity = made.act
           JOIN association s ON s.iri = aa.association
           JOIN association_role r ON r.association = s.iri
           JOIN is_a ai ON ai.subject = s.agent AND ai.class = 'cascade:AIModel'
           WHERE r.role IN ('cascade:AuthorRole', 'cascade:InformantRole', 'cascade:ModelProposerRole', 'cascade:EntererRole')
             AND EXISTS (SELECT 1 FROM activity_association own
                         JOIN association_role wrote ON wrote.association = own.association
                         JOIN association maker ON maker.iri = own.association
                         JOIN is_a model ON model.subject = maker.agent AND model.class = 'cascade:AIModel'
                         WHERE own.activity = made.act AND wrote.role = 'cascade:AuthorRole')
                 = (r.role = 'cascade:AuthorRole'))
         WHERE (? IS NULL OR thing = ?)
         ORDER BY thing, model`,
      )
      .all(...Array(2).fill(thing === undefined ? null : short(thing)))
      .map((row) => ({
        thing: long(String(row["thing"])),
        kind: String(row["kind"]) as AiInvolvementRow["kind"],
        involvement: long(String(row["involvement"])),
        model: long(String(row["model"])),
      }));
  }

  /** The classes the pod says the thing named `name` is, each by its full name (`http://www.w3.org/ns/oa#Annotation`); none for a name with no type. */
  classesOf(name: string): string[] {
    return list(
      this.db
        .prepare("SELECT class FROM is_a WHERE subject = ? ORDER BY class")
        .all(short(name)),
      "class",
    );
  }

  /** The label and the version, as the text each states, that the pod holds for the agent `name`; none for a name that is no agent of the pod. */
  modelOf(
    name: string,
  ): { label: string | null; version: string | null } | undefined {
    const row = this.db
      .prepare("SELECT label, version FROM agent WHERE iri = ?")
      .get(short(name));
    return row === undefined
      ? undefined
      : { label: text(row, "label"), version: text(row, "version") };
  }

  /**
   * The judgments of one of `verdicts` that `author` made over exactly `members` and that stand: no other judgment
   * replaced one, or only one an act took back. What one said now replaces: the latest, and each that was put in with the
   * day it was said. Or with `by`, an `xsd:dateTime`, what one said then does: each said on a known day no later, since no
   * one knows that one of an unknown day was said before it. The latest first.
   */
  standingJudgments(
    verdicts: readonly string[],
    author: string,
    members: readonly string[],
    by?: string,
  ): string[] {
    return this.db
      .prepare(
        `SELECT judgment.iri, ${PUT_IN} AS put_in FROM judgment
         WHERE judgment.verdict IN (${verdicts.map(() => "?").join(", ")}) AND judgment.attributed_to = ?
           AND judgment.iri NOT IN (SELECT judgment FROM taken_back)
           AND (SELECT coalesce(group_concat(member, ' '), '') FROM
                  (SELECT member FROM judgment_member WHERE judgment = judgment.iri ORDER BY member)) = ?
           ${by === undefined ? "" : "AND judgment.generated_at_instant <= ?"}
         ORDER BY coalesce(judgment.generated_at_instant, '') DESC, judgment.iri`,
      )
      .all(
        ...verdicts.map(short),
        short(author),
        members.map(short).sort().join(" "),
        ...(by === undefined ? [] : [instantKey(by, DATE_TIME)]),
      )
      .filter((row, n) => by !== undefined || n === 0 || row["put_in"] === 1)
      .map((row) => long(String(row["iri"])));
  }

  /** Each person the pod holds, by IRI: its subject and each related person, in code unit order. */
  people(): string[] {
    return list(
      this.db
        .prepare(
          `SELECT DISTINCT subject FROM is_a WHERE class IN ('cascade:Subject', 'cascade:RelatedPerson')
           ORDER BY subject`,
        )
        .all(),
      "subject",
    );
  }

  /** A person by name: the patient, for the subject; else their label; else the name their record's current version gives. */
  #person(person: string): Agent {
    const row =
      this.db
        .prepare(
          `SELECT EXISTS (SELECT 1 FROM is_a WHERE subject = ? AND class = 'cascade:Subject') AS subject,
             coalesce((SELECT label FROM agent WHERE iri = ?),
               (SELECT object FROM other WHERE subject = ? AND predicate = 'rdfs:label' ORDER BY object LIMIT 1))
               AS label,
             (SELECT o.object FROM current c JOIN other o ON o.subject = c.version AND o.predicate = 'foaf:name'
              WHERE c.record = ? ORDER BY o.object LIMIT 1) AS named`,
        )
        .get(person, person, person, person) ?? {};
    return {
      id: long(person),
      name:
        Number(row["subject"]) === 1
          ? "the patient"
          : (text(row, "label") ?? text(row, "named")),
    };
  }

  /**
   * An agent by its name: the patient, for the subject; else its label; else, for a record such as a hospital's
   * organization, the name its current version gives; else, for a version of a reference series such as a release,
   * its series' label and its pav:version ("Matcher rules 0b").
   */
  #agent(agent: string): Agent {
    const row =
      this.db
        .prepare(
          `SELECT EXISTS (SELECT 1 FROM is_a WHERE subject = ? AND class = 'cascade:Subject') AS subject,
             (SELECT label FROM agent WHERE iri = ?) AS label,
             (SELECT o.object FROM current c JOIN other o ON o.subject = c.version AND o.predicate = 'foaf:name'
              WHERE c.record = ? ORDER BY o.object LIMIT 1) AS named,
             (SELECT series.object || ' ' || number.object FROM version
              JOIN other number ON number.subject = version.iri AND number.predicate = 'pav:version'
              JOIN other series ON series.subject = version.record AND series.predicate = 'rdfs:label'
              WHERE version.iri = ? ORDER BY 1 LIMIT 1) AS versioned`,
        )
        .get(agent, agent, agent, agent) ?? {};
    return {
      id: long(agent),
      name:
        Number(row["subject"]) === 1
          ? "the patient"
          : (text(row, "label") ??
            text(row, "named") ??
            text(row, "versioned")),
    };
  }

  /** `GET /imports/{id}`: one import with every record it wrote, what it did not carry, what its adapter reported, and its findings. */
  import(id: string): ImportRead | undefined {
    const act = short(id);
    const row = this.db.prepare(`${Reads.#IMPORT_ROWS} AND a.iri = ?`).get(act);
    if (row === undefined) return undefined;
    const records = this.db
      .prepare(
        `SELECT r.record, rec.kind, r.iri AS revision,
           EXISTS (SELECT 1 FROM revision_follows WHERE revision = r.iri) AS changed
         FROM revision_activity ra JOIN revision r ON r.iri = ra.revision
         LEFT JOIN record rec ON rec.iri = r.record
         WHERE ra.activity = ? ORDER BY r.record, r.iri`,
      )
      .all(act)
      .map((each) => ({
        record: long(String(each["record"])),
        // The answer's schema takes no organization's reference here.
        ...(each["kind"] === "cascade:Organization"
          ? {}
          : refd("ref", this.#references.of(long(String(each["record"]))))),
        kind: KINDS[String(each["kind"])] ?? String(each["kind"]),
        revision: long(String(each["revision"])),
        ...refd(
          "revisionRef",
          this.#references.of(long(String(each["revision"]))),
        ),
        arrived:
          Number(each["changed"]) === 1
            ? ("changed" as const)
            : ("added" as const),
      }));
    // A place not carried is an annotation the layout has no table for: its statements are in `other`.
    const notCarried = this.db
      .prepare(
        `SELECT src.object AS document, place.object AS place, cnt.object AS count, coalesce(s.value, val.object) AS first
         FROM other body
         JOIN other tgt ON tgt.subject = body.subject AND tgt.predicate = 'oa:hasTarget'
         JOIN other src ON src.subject = tgt.object AND src.predicate = 'oa:hasSource'
         JOIN activity_used u ON u.used = src.object AND u.activity = ?
         JOIN other place ON place.subject = body.subject AND place.predicate = 'cascade:placeInSourceSchema'
         JOIN other cnt ON cnt.subject = body.subject AND cnt.predicate = 'cascade:occurrenceCount'
         LEFT JOIN other sel ON sel.subject = tgt.object AND sel.predicate = 'oa:hasSelector'
         LEFT JOIN selector s ON s.iri = sel.object
         LEFT JOIN other val ON val.subject = sel.object AND val.predicate = 'rdf:value'
         WHERE body.predicate = 'oa:hasBody' AND body.object = 'cascade:SourcePlaceNotCarried'
         ORDER BY src.object, CAST(cnt.object AS INTEGER) DESC, place.object`,
      )
      .all(act)
      .map((each) => ({
        document: long(String(each["document"])),
        place: String(each["place"]),
        count: Number(each["count"]),
        first: text(each, "first"),
      }));
    const findings = list(
      this.db
        .prepare(
          `SELECT DISTINCT f.subject FROM is_a f
           JOIN other t ON t.subject = f.subject AND t.predicate = 'oa:hasTarget'
           JOIN revision_activity ra ON ra.revision = t.object AND ra.activity = ?
           WHERE f.class = 'cascade:FindingForReview'
           ORDER BY f.subject`,
        )
        .all(act),
      "subject",
    );
    const imported = this.#importRow(row);
    return {
      ...imported,
      records,
      notCarried,
      adapterGaps: this.#gaps.ofDocuments(
        imported.kind === "import" ? imported.documents : [],
      ),
      findings,
    };
  }

  /**
   * `GET /subjects`: whom the pod is about, each subject with each patient profile a judgment ties to them or unties,
   * counted for that subject alone.
   */
  subjects(): Subject[] {
    return this.db
      .prepare(
        `SELECT i.subject, (SELECT label FROM agent WHERE iri = i.subject) AS name
         FROM is_a i WHERE i.class = 'cascade:Subject' ORDER BY i.subject`,
      )
      .all()
      .map((row) => this.#subject(String(row["subject"]), text(row, "name")));
  }

  #subject(subject: string, name: string | null): Subject {
    const profiles = this.db
      .prepare(
        `SELECT DISTINCT m.member FROM judgment j JOIN judgment_member m ON m.judgment = j.iri
         WHERE j.about = ? AND j.verdict IN ('cascade:About', 'cascade:NotAbout') ORDER BY m.member`,
      )
      .all(subject)
      .map((each) => {
        const profile = String(each["member"]);
        const judgments = this.#judgments(profile).filter(
          (one) =>
            one.verdict === `${CASCADE}About` ||
            one.verdict === `${CASCADE}NotAbout`,
        );
        const notAbout = this.db
          .prepare(
            `SELECT 1 FROM judgment j JOIN judgment_member m ON m.judgment = j.iri
             WHERE m.member = ? AND j.about = ? AND j.verdict = 'cascade:NotAbout'
               AND ${IS_PERSON("j.attributed_to")} AND ${STANDS("j.iri")}`,
          )
          .get(profile, subject);
        const held = this.db
          .prepare(
            `SELECT c.version,
               (SELECT min(object) FROM other WHERE subject = c.version AND predicate = 'cascade:dateOfBirth') AS born
             FROM current c WHERE c.record = ?`,
          )
          .get(profile);
        const version = held === undefined ? null : text(held, "version");
        const { name, names } = pickedName(
          version === null ? [] : this.#details.namesOf(version),
        );
        return {
          id: long(profile),
          ...refd("ref", this.#references.of(long(profile))),
          counted:
            notAbout === undefined &&
            judgments.some(
              (one) => one.stands && one.verdict === `${CASCADE}About`,
            ),
          name: name ?? null,
          ...(names === undefined ? {} : { names }),
          birthDate: held === undefined ? null : text(held, "born"),
          judgments,
        };
      });
    return {
      id: long(subject),
      ...refd("ref", this.#references.of(long(subject))),
      name,
      profiles,
    };
  }

  /**
   * `GET /left-out`: the records no entry holds, each with its reason, as the vocabulary's excluded-* derivations leave
   * them out; a record left out for two reasons is listed once for each.
   */
  leftOut(): LeftOut[] {
    return this.db
      .prepare(
        "SELECT DISTINCT record, reason, because FROM left_out ORDER BY record, reason, because",
      )
      .all()
      .map((row) => ({
        record: long(String(row["record"])),
        ...refd("ref", this.#references.of(long(String(row["record"])))),
        reason: long(String(row["reason"])),
        ...(row["because"] == null
          ? {}
          : {
              because: long(String(row["because"])),
              ...refd(
                "becauseRef",
                this.#references.of(long(String(row["because"]))),
              ),
            }),
      }));
  }

  /**
   * `GET /review`: what waits on the person, one list with a kind on each item. Here: a writer's clock found behind
   * (A19), a source that reported older states (A18), a person's judgment someone else withdrew or replaced, a Same
   * whose member changed since it was judged, a patient profile no one has answered for or one held back (M2a), once
   * each, a
   * matcher Same no longer reached whose records are now apart (M19), two medications in two entries that share a code
   * (M16), a finding of two results at one instant that differ (R16, R17), each Before in a cycle with the record it
   * orders (C4), and each pick the source's change time did not decide, the state shown first (C5, C7).
   */
  review(): ReviewItem[] {
    markSaidBefore(this.db);
    const clockAnswered = (act: string) =>
      this.db
        .prepare(
          `SELECT 1 FROM judgment j JOIN judgment_member m ON m.judgment = j.iri
           WHERE m.member = ? AND ${IS_PERSON("j.attributed_to")} AND ${STANDS("j.iri")}
             AND ((j.verdict = 'cascade:Acknowledged' AND j.answers_warning_of_kind = 'cascade:ClockBehind')
                  OR j.verdict = 'cascade:ClockDiscounted')`,
        )
        .get(act) !== undefined;
    const items: Listed[] = [];
    // A19: each revision the finding names, until a person acknowledges the act that wrote it, or discounts it.
    for (const row of this.db
      .prepare(
        `SELECT f.subject, t.object AS target FROM other f
         JOIN other t ON t.subject = f.subject AND t.predicate = 'oa:hasTarget'
         WHERE f.predicate = 'oa:hasBody' AND f.object = 'cascade:ClockBehind' ORDER BY f.subject, t.object`,
      )
      .all()) {
      const revision = String(row["target"]);
      const acts = this.db
        .prepare("SELECT activity FROM revision_activity WHERE revision = ?")
        .all(revision)
        .map((each) => String(each["activity"]));
      if (acts.some(clockAnswered)) continue;
      items.push({
        kind: "clock-behind",
        about: long(String(row["subject"])),
        names: [long(revision)],
      });
    }
    // A18, C7: one line per finding, naming the record of each older revision it names, until a person files a Before
    // between that revision and one the finding contradicts, or one person's acknowledgement names the record, a
    // document of the older revision and the document of every revision of the record the finding contradicts.
    const wentBack = new Map<string, string[]>();
    for (const row of this.db
      .prepare(
        `SELECT f.subject AS finding, r.record FROM other f
         JOIN other t ON t.subject = f.subject AND t.predicate = 'oa:hasTarget'
         JOIN revision r ON r.iri = t.object
         WHERE f.predicate = 'oa:hasBody' AND f.object = 'cascade:SourceReportedOlderStates' AND r.record IS NOT NULL
           AND NOT EXISTS (
             SELECT 1 FROM other c
             JOIN persons_judgment b ON b.verdict = 'cascade:Before' AND b.earlier_member IN (t.object, c.object)
             JOIN judgment_member bt ON bt.judgment = b.iri AND bt.member = t.object
             JOIN judgment_member bc ON bc.judgment = b.iri AND bc.member = c.object
             WHERE c.subject = f.subject AND c.predicate = 'cascade:contradictedEarlierRevision'
               AND c.object <> t.object)
           AND NOT EXISTS (
             SELECT 1 FROM counting_judgment a
             JOIN judgment_member ar ON ar.judgment = a.iri AND ar.member = r.record
             JOIN revision_document od ON od.revision = t.object
             JOIN judgment_member ad ON ad.judgment = a.iri AND ad.member = od.document
             WHERE a.verdict = 'cascade:Acknowledged' AND a.answers_warning_of_kind = 'cascade:SourceReportedOlderStates'
               AND ${IS_PERSON("a.attributed_to")}
               AND NOT EXISTS (
                 SELECT 1 FROM other c
                 JOIN revision cr ON cr.iri = c.object AND cr.record = r.record
                 JOIN revision_document cd ON cd.revision = c.object
                 WHERE c.subject = f.subject AND c.predicate = 'cascade:contradictedEarlierRevision'
                   AND NOT EXISTS (SELECT 1 FROM judgment_member x WHERE x.judgment = a.iri AND x.member = cd.document)))
         ORDER BY f.subject, t.object`,
      )
      .all()) {
      const finding = String(row["finding"]);
      wentBack.set(finding, [
        ...(wentBack.get(finding) ?? []),
        long(String(row["record"])),
      ]);
    }
    for (const [finding, records] of wentBack)
      items.push({
        kind: "source-went-back",
        about: long(finding),
        names: records,
      });
    // A person's judgment withdrawn by an act someone else is associated with (prov:wasAssociatedWith), or replaced with
    // a judgment no act retracted (N10). A recorder or a proposing model, named on a qualified association alone, is not.
    const withdrawn = this.db
      .prepare(
        `SELECT j.iri, 'withdrawn-by-another' AS kind FROM judgment j
         JOIN activity_invalidated i ON i.thing = j.iri
         JOIN activity_agent g ON g.activity = i.activity
         WHERE ${IS_PERSON("j.attributed_to")} AND g.agent != j.attributed_to
         UNION
         SELECT j.iri, 'replaced-by-another' FROM judgment j
         JOIN judgment_replaces r ON r.replaced = j.iri JOIN judgment later ON later.iri = r.judgment
         WHERE ${IS_PERSON("j.attributed_to")} AND later.attributed_to != j.attributed_to
           AND NOT EXISTS (SELECT 1 FROM activity_invalidated WHERE thing = later.iri)
         ORDER BY 1, 2`,
      )
      .all();
    const taken = this.#judgmentMembers(
      withdrawn.map((row) => String(row["iri"])),
    );
    for (const row of withdrawn) {
      const judgment = String(row["iri"]);
      items.push({
        kind: String(row["kind"]) as ReviewItem["kind"],
        about: long(judgment),
        names: (taken.get(judgment) ?? []).map(long),
      });
    }
    // Joined, not spread into push: a lifetime record has more picks than a call takes arguments.
    return this.#named(
      items.concat(this.#reviewedLater(), this.#picks(), this.#clashes()),
    );
  }

  /** The members of each of `judgments`, by judgment, in one query: each judgment's least first. */
  #judgmentMembers(judgments: readonly string[]): Map<string, string[]> {
    const found = new Map<string, string[]>();
    if (judgments.length === 0) return found;
    for (const row of this.db
      .prepare(
        `SELECT member.judgment, member.member FROM json_each(?) wanted
         CROSS JOIN judgment_member member ON member.judgment = wanted.value
         ORDER BY member.judgment, member.member`,
      )
      .all(JSON.stringify(judgments))) {
      const judgment = String(row["judgment"]);
      found.set(judgment, [
        ...(found.get(judgment) ?? []),
        String(row["member"]),
      ]);
    }
    return found;
  }

  /** R6: each short reference two things share, with the full names of the things; neither is refused. */
  #clashes(): Listed[] {
    return this.db
      .prepare(
        "SELECT kind, marker, id, names FROM reference_clash ORDER BY kind, marker, id",
      )
      .all()
      .map((row) => {
        const marker = String(row["marker"]);
        return {
          kind: "reference-clash",
          about: referenceWritten({
            kind: String(row["kind"]),
            marker: marker === "" ? null : (marker as ReferenceMarker),
            id: String(row["id"]),
          }),
          names: String(row["names"]).split(" ").sort().map(long),
        };
      });
  }

  /** C4, C5, C7: what the ladder settled by when each was last seen, or could not settle. */
  #picks(): Listed[] {
    const records = this.db
      .prepare(
        `SELECT record FROM revision WHERE record IS NOT NULL GROUP BY record HAVING COUNT(*) > 1
         UNION
         SELECT revision.record FROM persons_judgment judgment
         JOIN judgment_member member ON member.judgment = judgment.iri JOIN revision ON revision.iri = member.member
         WHERE judgment.verdict = 'cascade:Erroneous' AND revision.record IS NOT NULL
         ORDER BY record`,
      )
      .all()
      .map((row) => String(row["record"]));
    const items: Listed[] = [];
    for (const { record, cycles, how, revisions } of this.#ladder().reviewed(
      records,
    )) {
      for (const before of cycles)
        items.push({
          kind: "befores-form-a-cycle",
          about: long(before),
          names: [long(record)],
        });
      if (how !== undefined)
        items.push({
          kind: how,
          about: long(record),
          names: revisions.map(long),
        });
    }
    return items;
  }

  /** What `review` lists after A18, A19 and the judgments someone else took back. */
  #reviewedLater(): Listed[] {
    const items: Listed[] = [];
    // A counting judgment of a verdict over both records, and over no other when `exactly`. One put in that may have been said
    // before the state of one of the two is none (N16), but a Same, which is then listed itself as changed-since-judged.
    const over = (verdict: string, exactly: boolean, also = ""): string =>
      `EXISTS (SELECT 1 FROM counting_judgment v
               JOIN judgment_member va ON va.judgment = v.iri AND va.member = pair.a
               JOIN judgment_member vb ON vb.judgment = v.iri AND vb.member = pair.b
               WHERE ${
                 verdict === "cascade:Different"
                   ? "v.verdict IN ('cascade:Different', 'cascade:Separate') AND (v.verdict = 'cascade:Different' OR v.from_member IN (pair.a, pair.b))"
                   : `v.verdict = '${verdict}'`
               } ${also}
               ${verdict === "cascade:Same" ? "" : `AND NOT ${IS_SAID_BEFORE("v.iri", "pair.a", "pair.b")}`}
               ${exactly ? "AND NOT EXISTS (SELECT 1 FROM judgment_member vo WHERE vo.judgment = v.iri AND vo.member NOT IN (pair.a, pair.b))" : ""})`;
    // What a person said of the two: that they are not one, or, beside an older answer that they are not, that they are.
    const answered = `(${over("cascade:Different", false)}
      OR ${over("cascade:Same", false, `AND ${IS_PERSON("v.attributed_to")}`)})`;
    // A Same that counts, a member of which has changed since it was judged: a person's, once a member's current
    // revision came from a document it does not name, or its sources may have given its state since the Same was said; a machine's
    // over medications, once a member has a version it was not made from (every other is judged again as its members change, M28).
    // Of a changed member, none is listed whose members another person's counting Same holds too: that one asks, the one of the
    // least IRI of two over the same records, or has answered, having been shown the member as it is now. Nor is one where the person,
    // having been shown that, says that the member is none of the others.
    // A person's stands for a changed member that is the subject's; a matcher's only while every clinical record it names is the
    // subject's (M2c). Joined from the judgments, which are few: told the tables' sizes, SQLite starts from every record.
    // The joins within are left to SQLite, which would read every Same for each when held to the order written.
    const shownNow = (same: string): string =>
      `(NOT EXISTS (SELECT 1 FROM revision_document d WHERE d.revision = c.revision
                    AND NOT EXISTS (SELECT 1 FROM judgment_derived_from f
                                    WHERE f.judgment = ${same} AND f.source = d.document))
        AND NOT ${IS_SAID_BEFORE(same, "m.member")})`;
    const changed = this.db
      .prepare(
        `SELECT DISTINCT j.iri FROM counting_judgment j
         CROSS JOIN judgment_member m ON m.judgment = j.iri
         CROSS JOIN current c ON c.record = m.member
         WHERE j.verdict = 'cascade:Same' AND NOT ${NOT_THE_SUBJECTS("m.member")}
           AND (${IS_PERSON("j.attributed_to")} OR NOT ${NAMES_A_STRANGER("j.iri")}) AND (
           (${IS_PERSON("j.attributed_to")}
            AND NOT ${shownNow("j.iri")})
           OR (NOT ${IS_PERSON("j.attributed_to")}
            AND EXISTS (SELECT 1 FROM record WHERE record.iri = m.member
                        AND record.kind = 'cascade:PrescribedOrReportedMedication')
            AND NOT EXISTS (SELECT 1 FROM judgment_derived_from f WHERE f.judgment = j.iri AND f.source = c.version)))
           AND NOT EXISTS (
             SELECT 1 FROM judgment_member am
             CROSS JOIN counting_judgment a ON a.iri = am.judgment AND a.verdict = 'cascade:Same'
             WHERE am.member = m.member AND a.iri <> j.iri AND ${IS_PERSON("a.attributed_to")}
               AND NOT EXISTS (SELECT member FROM judgment_member WHERE judgment = j.iri
                               EXCEPT SELECT member FROM judgment_member WHERE judgment = a.iri)
               AND (NOT ${IS_PERSON("j.attributed_to")} OR a.iri < j.iri
                    OR EXISTS (SELECT member FROM judgment_member WHERE judgment = a.iri
                               EXCEPT SELECT member FROM judgment_member WHERE judgment = j.iri)
                    OR ${shownNow("a.iri")}))
           AND EXISTS (
             SELECT 1 FROM judgment_member x WHERE x.judgment = j.iri AND x.member <> m.member
               AND NOT EXISTS (
                 SELECT 1 FROM judgment_member dm
                 CROSS JOIN counting_judgment apart ON apart.iri = dm.judgment
                   AND apart.verdict IN ('cascade:Different', 'cascade:Separate')
                 CROSS JOIN judgment_member dx ON dx.judgment = apart.iri AND dx.member = x.member
                 WHERE dm.member = m.member AND ${IS_PERSON("apart.attributed_to")}
                   AND (apart.verdict = 'cascade:Different' OR apart.from_member IN (m.member, x.member))
                   AND ${shownNow("apart.iri")}))
         ORDER BY j.iri`,
      )
      .all();
    const changedMembers = this.#judgmentMembers(
      changed.map((row) => String(row["iri"])),
    );
    for (const row of changed) {
      const judgment = String(row["iri"]);
      items.push({
        kind: "changed-since-judged",
        about: long(judgment),
        names: (changedMembers.get(judgment) ?? []).map(long),
      });
    }
    const naming = this.db.prepare(
      `SELECT count(*) AS records FROM current JOIN version ON version.iri = current.version
       WHERE version.patient = ?`,
    );
    // M2a: each profile unanswered or held back, by profile, then kind.
    const profiles = [
      ...unansweredProfiles(this.db).map(
        (profile) => [profile, "profile-unanswered"] as const,
      ),
      ...heldBackProfiles(this.db).map(
        (profile) => [profile, "profile-held-back"] as const,
      ),
    ].sort(([a, kindA], [b, kindB]) =>
      a < b ? -1 : a > b ? 1 : kindA < kindB ? -1 : kindA > kindB ? 1 : 0,
    );
    for (const [profile, kind] of profiles)
      items.push({
        kind,
        about: long(profile),
        names: [long(profile)],
        records: Number(naming.get(profile)?.["records"] ?? 0),
      });
    // M19, O1, N15: each pair of records of a matcher Same that lapsed, one the M7 check found stale that nothing took
    // back, or that a release withdrew, now in two entries, not judged different and not acknowledged as no longer
    // reached, with the Same of least IRI that names it, and the release, the least, when a release withdrew that one.
    const releaseOf = this.db.prepare(
      `SELECT MIN(u.used) AS release FROM matcher_assertion a
       JOIN activity_invalidated i ON i.thing = a.iri JOIN activity_used u ON u.activity = i.activity
       WHERE a.judgment = ? AND ${WITHDRAWN("a.judgment")}`,
    );
    for (const row of this.db
      .prepare(
        `SELECT pair.a, pair.b, MIN(pair.judgment) AS judgment FROM (
           SELECT j.iri AS judgment, ma.member AS a, mb.member AS b FROM judgment j
           JOIN judgment_member ma ON ma.judgment = j.iri
           JOIN judgment_member mb ON mb.judgment = j.iri AND mb.member > ma.member
           WHERE j.verdict = 'cascade:Same'
             AND ((EXISTS (SELECT 1 FROM matcher_stale stale WHERE stale.judgment = j.iri) AND NOT EXISTS (SELECT 1 FROM matcher_unmet unmet WHERE unmet.judgment = j.iri) AND ${STANDS("j.iri")})
                  OR (j.attributed_to = 'cascade:CascadeMatcher' AND ${WITHDRAWN("j.iri")}))) pair
         JOIN entry_member ea ON ea.record = pair.a
         JOIN entry_member eb ON eb.record = pair.b
         WHERE ea.entry <> eb.entry
           AND NOT ${answered}
           AND NOT ${over("cascade:Acknowledged", true, "AND v.answers_warning_of_kind = 'cascade:MatcherJudgmentsNoLongerReached'")}
         GROUP BY pair.a, pair.b ORDER BY pair.a, pair.b`,
      )
      .all()) {
      const judgment = String(row["judgment"]);
      const release = text(releaseOf.get(judgment) ?? {}, "release");
      items.push({
        kind: "no-longer-joined",
        about: long(judgment),
        names: [long(String(row["a"])), long(String(row["b"]))],
        ...(release === null ? {} : { release: long(release) }),
      });
    }
    // M16: two medications in two entries whose current versions share an RxNorm code or an NDC, once, unless one says
    // no and the other does not (M26), they are judged different, or they are joined by a lapsed or withdrawn Same: that pair is listed above until answered, and an acknowledgement
    // leaves it apart (M19). Joined in the order written, from the medications: told the tables' sizes, SQLite starts from
    // every code in the pod.
    for (const row of this.db
      .prepare(
        `SELECT DISTINCT pair.a, pair.b FROM (
           SELECT ca.record AS a, cb.record AS b FROM current ca
           CROSS JOIN record ra ON ra.iri = ca.record AND ra.kind = 'cascade:PrescribedOrReportedMedication'
           CROSS JOIN other oa ON oa.subject = ca.version AND oa.predicate IN ('cascade:rxNormCode', 'cascade:ndcCode')
           CROSS JOIN other ob ON ob.predicate = oa.predicate AND ob.object = oa.object
           CROSS JOIN current cb ON cb.version = ob.subject AND cb.record > ca.record
           CROSS JOIN record rb ON rb.iri = cb.record AND rb.kind = ra.kind) pair
         JOIN entry_member ea ON ea.record = pair.a
         JOIN entry_member eb ON eb.record = pair.b
         WHERE ea.entry <> eb.entry AND NOT ${answered}
           AND ${negativeRecord("pair.a")} = ${negativeRecord("pair.b")}
           AND NOT EXISTS (SELECT 1 FROM judgment j
                           JOIN judgment_member ja ON ja.judgment = j.iri AND ja.member = pair.a
                           JOIN judgment_member jb ON jb.judgment = j.iri AND jb.member = pair.b
                           WHERE j.verdict = 'cascade:Same'
                             AND ((EXISTS (SELECT 1 FROM matcher_stale stale WHERE stale.judgment = j.iri) AND NOT EXISTS (SELECT 1 FROM matcher_unmet unmet WHERE unmet.judgment = j.iri)
                                   AND ${STANDS("j.iri")})
                                  OR (j.attributed_to = 'cascade:CascadeMatcher' AND ${WITHDRAWN("j.iri")})))
         ORDER BY pair.a, pair.b`,
      )
      .all()) {
      items.push({
        kind: "possibly-same-medication",
        about: long(String(row["a"])),
        names: [long(String(row["a"])), long(String(row["b"]))],
      });
    }
    // R16, R17: a finding of two results at one instant, while both are at the versions it compared (a record with no
    // current version is at none), until a person acknowledges it naming the two and no other, or judges them the same
    // or different; and not while a counting Same of R18 joins them and the current version of one says it was
    // corrected or amended. Only while both are the subject's (M2c).
    for (const row of this.db
      .prepare(
        `SELECT f.subject AS finding, body.object AS body, pair.a, pair.b FROM is_a f
         JOIN other body ON body.subject = f.subject AND body.predicate = 'oa:hasBody'
           AND body.object IN ('cascade:DifferentResultValuesAtOneInstant', 'cascade:DifferentResultUnitsAtOneInstant')
         JOIN (SELECT ta.subject AS finding, ta.object AS a, tb.object AS b FROM other ta
               JOIN other tb ON tb.subject = ta.subject AND tb.predicate = 'oa:hasTarget' AND tb.object > ta.object
               WHERE ta.predicate = 'oa:hasTarget') pair ON pair.finding = f.subject
         WHERE f.class = 'cascade:FindingForReview'
           AND NOT ${NOT_THE_SUBJECTS("pair.a")} AND NOT ${NOT_THE_SUBJECTS("pair.b")}
           AND (SELECT COUNT(*) FROM current c WHERE c.record IN (pair.a, pair.b)
                AND EXISTS (SELECT 1 FROM other d WHERE d.subject = f.subject
                            AND d.predicate = 'prov:wasDerivedFrom' AND d.object = c.version)) = 2
           AND NOT ${over("cascade:Acknowledged", true, "AND v.answers_warning_of_kind = body.object")}
           AND NOT ${answered}
           AND NOT ${over(
             "cascade:Same",
             false,
             `AND v.justification = 'cascade:SameBusinessIdentifierAndTestCodeWithinOneOrganization'
              AND EXISTS (SELECT 1 FROM current c JOIN other w ON w.subject = c.version
                          AND w.predicate = 'cascade:workflowStatus' AND w.object IN ('corrected', 'amended')
                          WHERE c.record IN (pair.a, pair.b))`,
           )}
         ORDER BY f.subject`,
      )
      .all()) {
      items.push({
        kind:
          String(row["body"]) === "cascade:DifferentResultUnitsAtOneInstant"
            ? "different-result-units"
            : "different-result-values",
        about: long(String(row["finding"])),
        names: [long(String(row["a"])), long(String(row["b"]))],
      });
    }
    return items.concat(this.#entriesToReview());
  }

  /**
   * What `review` lists of the entries themselves, from the rules the vocabulary's queries/reads/review.rq follows: an
   * entry whose members disagree on an allergy's criticality or on its severity, or give directions that differ for a medicine; one the matcher joined through two kinds of sameness; two
   * records judged different and still joined; two conditions in two entries of one code whose dates cannot tell
   * whether they are one; and a Same of two results on one day (R15).
   */
  #entriesToReview(): Listed[] {
    const { db } = this;
    const items: Listed[] = [];
    const membersOfEntry = db.prepare(
      "SELECT record FROM entry_member WHERE entry = ? ORDER BY record",
    );
    const members = (entry: string): string[] =>
      list(membersOfEntry.all(entry), "record").map(long);
    for (const row of db
      .prepare(
        `SELECT em.entry FROM entry_member em
         JOIN current c ON c.record = em.record
         JOIN record r ON r.iri = em.record
         JOIN other o ON o.subject = c.version AND o.predicate = 'cascade:allergyCriticality'
         WHERE NOT ${statesNegative("c.version", "r.kind")}
         GROUP BY em.entry HAVING COUNT(DISTINCT o.object) > 1 ORDER BY em.entry`,
      )
      .all()) {
      const entry = String(row["entry"]);
      items.push({
        kind: "criticality-disagrees",
        about: long(entry),
        names: members(entry),
      });
    }
    // An entry whose members state severities of more than one rank (C6b): it names each member whose own most severe is
    // less severe than the entry's, a member that states none or one that could not be ranked not among them. A negative
    // member states none that counts.
    const positive = `NOT ${statesNegative("c.version", "(SELECT kind FROM record WHERE iri = c.record)")}`;
    const said = `SELECT c.record, CASE o.object WHEN 'severe' THEN 3 WHEN 'moderate' THEN 2 ELSE 1 END AS rank
         FROM current c
         JOIN other o ON o.subject = c.version AND o.predicate = 'cascade:severityStatedForAllergy'
         WHERE ${positive} AND o.object IN ('mild', 'moderate', 'severe')
       UNION ALL
       SELECT c.record, CASE o.object WHEN 'severe' THEN 3 WHEN 'moderate' THEN 2 ELSE 1 END
         FROM current c
         JOIN other link ON link.subject = c.version AND link.predicate = 'cascade:reaction'
         JOIN other o ON o.subject = link.object AND o.predicate = 'cascade:reactionSeverity'
         WHERE ${positive} AND o.object IN ('mild', 'moderate', 'severe')`;
    const lessSevere = new Map<string, string[]>();
    for (const row of db
      .prepare(
        `SELECT em.entry, own.record
         FROM entry JOIN entry_member em ON em.entry = entry.iri
         JOIN (SELECT record, MAX(rank) AS rank FROM (${said}) GROUP BY record) own ON own.record = em.record
         WHERE entry.severity IS NOT NULL
           AND own.rank < CASE entry.severity WHEN 'severe' THEN 3 WHEN 'moderate' THEN 2 ELSE 1 END
         ORDER BY em.entry, own.record`,
      )
      .all()) {
      const entry = String(row["entry"]);
      lessSevere.set(entry, [
        ...(lessSevere.get(entry) ?? []),
        long(String(row["record"])),
      ]);
    }
    for (const [entry, names] of lessSevere)
      items.push({ kind: "severity-disagrees", about: long(entry), names });
    // The members of a medicine's entry whose directions differ from another member's (C6f), as its rows hold them
    // (src/directions.ts): each is named, and none is the one to follow.
    const differing = new Map<string, string[]>();
    for (const row of db
      .prepare(
        "SELECT entry, record FROM entry_member WHERE directions_differ = 1 ORDER BY entry, record",
      )
      .all()) {
      const entry = String(row["entry"]);
      const names = differing.get(entry) ?? [];
      differing.set(entry, names);
      names.push(long(String(row["record"])));
    }
    for (const [entry, names] of differing)
      items.push({ kind: "directions-differ", about: long(entry), names });
    // Two answers of one person to "are you taking this?" over the same records that differ and both stand, one of them at
    // least of a day no one knows (L3): no one knows which holds now.
    const unsure = new Map<string, Set<string>>();
    const answers = TAKING_VERDICTS.map((verdict) => `'${verdict}'`).join(", ");
    for (const row of db
      .prepare(
        `SELECT DISTINCT em.entry, em.record FROM persons_judgment answer
         CROSS JOIN judgment_member named ON named.judgment = answer.iri
         CROSS JOIN judgment_member same ON same.member = named.member
         CROSS JOIN persons_judgment beside ON beside.iri = same.judgment AND beside.verdict IN (${answers})
           AND beside.verdict <> answer.verdict AND beside.attributed_to = answer.attributed_to
         CROSS JOIN entry_member em ON em.record = named.member
         WHERE answer.verdict IN (${answers}) AND answer.generated_at IS NULL
           AND NOT EXISTS (SELECT member FROM judgment_member WHERE judgment = answer.iri
                           EXCEPT SELECT member FROM judgment_member WHERE judgment = beside.iri)
           AND NOT EXISTS (SELECT member FROM judgment_member WHERE judgment = beside.iri
                           EXCEPT SELECT member FROM judgment_member WHERE judgment = answer.iri)
         ORDER BY em.entry, em.record`,
      )
      .all()) {
      const entry = String(row["entry"]);
      const named = unsure.get(entry) ?? new Set();
      unsure.set(entry, named.add(long(String(row["record"]))));
    }
    for (const [entry, named] of unsure)
      items.push({
        kind: "taking-answers-differ",
        about: long(entry),
        names: [...named],
      });
    for (const { about, word, records } of new Disagreements(db).unseen(true))
      items.push({ kind: word, about: long(about), names: records.map(long) });
    // Two records currently different (a counting Different names both, unless no person made it and a person's
    // counting Same names both), each pair once, with the Different of least IRI.
    const different = new Map<string, string>();
    for (const row of db
      .prepare(
        `SELECT ma.member AS a, mb.member AS b, MIN(j.iri) AS judgment FROM counting_judgment j
         JOIN judgment_member ma ON ma.judgment = j.iri
         JOIN judgment_member mb ON mb.judgment = j.iri AND mb.member > ma.member
         WHERE j.verdict IN ('cascade:Different', 'cascade:Separate')
           AND (j.verdict = 'cascade:Different' OR j.from_member IN (ma.member, mb.member))
           AND (${IS_PERSON("j.attributed_to")} OR NOT EXISTS (
             SELECT 1 FROM counting_judgment s
             JOIN judgment_member sa ON sa.judgment = s.iri AND sa.member = ma.member
             JOIN judgment_member sb ON sb.judgment = s.iri AND sb.member = mb.member
             WHERE s.verdict = 'cascade:Same' AND ${IS_PERSON("s.attributed_to")}))
         GROUP BY ma.member, mb.member`,
      )
      .all())
      different.set(
        `${String(row["a"])} ${String(row["b"])}`,
        String(row["judgment"]),
      );
    let entriesOf: Map<string, string> | undefined;
    const inEntry = (record: string): string | undefined => {
      entriesOf ??= new Map(
        db
          .prepare("SELECT record, entry FROM entry_member")
          .all()
          .map((row) => [String(row["record"]), String(row["entry"])]),
      );
      return entriesOf.get(record);
    };
    // Those of the pairs that a person put in as said before one of the two may have changed, and nothing they said since covers.
    const askedAgain = new Set(
      db
        .prepare(
          `SELECT ma.member || ' ' || mb.member AS pair FROM counting_judgment j
           JOIN judgment_member ma ON ma.judgment = j.iri
           JOIN judgment_member mb ON mb.judgment = j.iri AND mb.member > ma.member
           WHERE j.verdict IN ('cascade:Different', 'cascade:Separate')
             AND (j.verdict = 'cascade:Different' OR j.from_member IN (ma.member, mb.member))
             AND NOT EXISTS (
               SELECT 1 FROM judgment_member sa
               CROSS JOIN counting_judgment same ON same.iri = sa.judgment AND same.verdict = 'cascade:Same'
               CROSS JOIN judgment_member sb ON sb.judgment = same.iri AND sb.member = mb.member
               WHERE sa.member = ma.member AND ${IS_PERSON("same.attributed_to")})
           GROUP BY ma.member, mb.member
           HAVING MIN(${IS_SAID_BEFORE("j.iri", "ma.member", "mb.member")}) = 1`,
        )
        .all()
        .map((row) => String(row["pair"])),
    );
    for (const [pair, judgment] of [...different].sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )) {
      const [a = "", b = ""] = pair.split(" ");
      const entry = inEntry(a);
      if (entry === undefined || entry !== inEntry(b)) continue;
      items.push({
        kind: "judged-different-still-joined",
        about: long(judgment),
        names: [long(a), long(b)],
      });
    }
    // Two conditions in two entries of one code whose dates cannot tell whether they are one: either has no onset, or
    // one has an unknown end and began on or before the other's end, the dates read as the days they cover. Not when one
    // says no and the other does not: those are never one (M26).
    const conditions = new Map<
      string,
      { codes: Set<string>; said: Record<string, Said>; saysNo: boolean }
    >();
    for (const row of db
      .prepare(
        `SELECT c.record, o.predicate, o.object, o.datatype,
           ${statesNegative("c.version", "r.kind")} AS says_no FROM current c
         JOIN record r ON r.iri = c.record AND r.kind = 'cascade:ProblemOrDiagnosis'
         JOIN entry_member em ON em.record = c.record
         JOIN other o ON o.subject = c.version AND o.predicate IN
           ('cascade:conditionCode', 'cascade:onsetDate', 'cascade:abatementDate', 'cascade:clinicalStatus')`,
      )
      .all()) {
      const record = String(row["record"]);
      const held = conditions.get(record) ?? {
        codes: new Set(),
        said: {},
        saysNo: Number(row["says_no"]) === 1,
      };
      const object = String(row["object"]);
      const predicate = String(row["predicate"]);
      if (predicate === "cascade:conditionCode") held.codes.add(object);
      else held.said[predicate] = { object, datatype: String(row["datatype"]) };
      conditions.set(record, held);
    }
    const periods = new Map(
      [...conditions].map(([record, { said }]) => [
        record,
        conditionPeriod(said),
      ]),
    );
    const byCode = new Map<string, string[]>();
    for (const [record, { codes }] of conditions)
      for (const code of codes)
        byCode.set(code, [...(byCode.get(code) ?? []), record]);
    const pairs = new Set<string>();
    for (const records of byCode.values())
      for (const a of records)
        for (const b of records) {
          if (
            !(a < b) ||
            inEntry(a) === inEntry(b) ||
            (different.has(`${a} ${b}`) && !askedAgain.has(`${a} ${b}`)) ||
            conditions.get(a)?.saysNo !== conditions.get(b)?.saysNo
          )
            continue;
          const [one, other] = [periods.get(a), periods.get(b)];
          if (
            one === undefined ||
            other === undefined ||
            (one.open && one.from <= other.to) ||
            (other.open && other.from <= one.to)
          )
            pairs.add(`${a} ${b}`);
        }
    for (const pair of [...pairs].sort()) {
      const [a = "", b = ""] = pair.split(" ");
      items.push({
        kind: "dates-cannot-tell",
        about: long(a),
        names: [long(a), long(b)],
      });
    }
    // R15: a Same of one result on one day, listed with each entry it joins, while each is the subject's (M2c).
    const sameDay = db
      .prepare(
        `SELECT DISTINCT j.iri FROM counting_judgment j
         WHERE j.verdict = 'cascade:Same' AND j.justification = 'cascade:SameResultOnOneDay'
           AND NOT ${NAMES_A_STRANGER("j.iri")}
         ORDER BY j.iri`,
      )
      .all();
    const sameDayMembers = this.#judgmentMembers(
      sameDay.map((row) => String(row["iri"])),
    );
    for (const row of sameDay) {
      const judgment = String(row["iri"]);
      items.push({
        kind: "joined-on-one-day",
        about: long(judgment),
        names: (sameDayMembers.get(judgment) ?? []).map(long),
      });
    }
    return items;
  }

  /** Each item's names, each said to be a profile (of a profile's item), a revision, or else a record. */
  #named(items: readonly Listed[]): ReviewItem[] {
    const asked = [...new Set(items.flatMap(({ names }) => names))];
    const revisions = new Set(
      list(
        this.db
          .prepare(
            "SELECT iri FROM revision WHERE iri IN (SELECT value FROM json_each(?))",
          )
          .all(JSON.stringify(asked.map(short))),
        "iri",
      ),
    );
    const subjects = this.#subjects.all();
    const only =
      subjects.length === 1
        ? long(String(subjects[0]?.["subject"]))
        : undefined;
    const references = this.#references.ofMany([
      ...asked,
      ...items.map(({ about }) => about),
      ...(only === undefined ? [] : [only]),
    ]);
    const subject = only === undefined ? undefined : references.get(only);
    return items.map((item) => {
      const aboutRef = references.get(item.about);
      return {
        ...item,
        ...refd("aboutRef", aboutRef),
        ...this.#answers(item, aboutRef, subject),
        names: item.names.map((iri) => ({
          iri,
          ...refd("ref", references.get(iri)),
          is: item.kind.startsWith("profile-")
            ? "profile"
            : item.kind === "reference-clash"
              ? "other"
              : revisions.has(iri)
                ? "revision"
                : "record",
        })),
      };
    });
  }

  /** The bodies of `judge` that answer an unanswered profile of the subject `subject` names, by reference. */
  #answers(
    { kind }: Listed,
    profile: string | undefined,
    subject: string | undefined,
  ): Pick<ReviewItem, "answers"> {
    if (
      kind !== "profile-unanswered" ||
      subject === undefined ||
      !profile?.startsWith("patient-profile:")
    )
      return {};
    const body = <Verdict extends "about" | "notAbout">(
      verdict: Verdict,
    ): ProfileAnswer<Verdict> => ({ verdict, subject, members: [profile] });
    return { answers: { isMe: body("about"), notMe: body("notAbout") } };
  }

  /** Each revision of a record, the current one marked, as the vocabulary's `queries/reads/record.rq` gives them. */
  revisionsOf(record: string): RevisionRead[] {
    return this.#revisionRows.all(record).map((row) => ({
      revision: String(row["revision"]),
      version: row["version"] === null ? null : String(row["version"]),
      documents: JSON.parse(String(row["documents"] ?? "[]")) as string[],
      current: Boolean(row["current"]),
    }));
  }

  /** `membersOf` of each of `entries`, in one query for all of them and one for the documents' references. */
  membersOfMany(entries: readonly string[]): Map<string, MemberRead[]> {
    const found = new Map<string, MemberRead[]>(
      entries.map((entry) => [entry, []]),
    );
    if (entries.length === 0) return found;
    const rows = this.#membersMany.all(JSON.stringify(entries));
    const documents = (row: DatabaseRow) =>
      JSON.parse(String(row["documents"] ?? "[]")) as string[];
    const references = this.#references.ofMany(
      rows.flatMap((row) => documents(row).map(long)),
    );
    for (const row of rows) {
      const named = documents(row);
      const refs = named.map((each) => references.get(long(each)));
      found.get(String(row["entry"]))?.push({
        record: String(row["record"]),
        revision: row["revision"] === null ? null : String(row["revision"]),
        version: row["version"] === null ? null : String(row["version"]),
        ...(Number(row["negative"]) === 1 ? { negative: true as const } : {}),
        ...lastObserved(row["observed"], row["observed_basis"]),
        documents: named,
        ...(refs.length > 0 && refs.every((each) => each !== undefined)
          ? { documentRefs: refs as string[] }
          : {}),
      });
    }
    return found;
  }

  /** Each member of an entry as it stands now, as the vocabulary's `queries/reads/entry.rq` gives them. */
  membersOf(entry: string): MemberRead[] {
    return this.#members.all(entry).map((row) => {
      const documents = JSON.parse(
        String(row["documents"] ?? "[]"),
      ) as string[];
      return {
        record: String(row["record"]),
        revision: row["revision"] === null ? null : String(row["revision"]),
        version: row["version"] === null ? null : String(row["version"]),
        ...(Number(row["negative"]) === 1 ? { negative: true as const } : {}),
        ...lastObserved(row["observed"], row["observed_basis"]),
        documents,
        ...refsOf(this.#references, documents),
      };
    });
  }
}
