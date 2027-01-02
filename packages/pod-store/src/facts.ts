import { codeIri, type Database } from "@cascade-runtime/runtime";
import { type DisagreementWord, Disagreements } from "./disagreements.js";
import { workOutExport } from "./export.js";
import { LAB_LISTED } from "./laboratory.js";
import { lifecycleConcept } from "./medications.js";
import { valuesManyReader, valuesReader } from "./entry-rows.js";
import type { Writer, WriterKind } from "./reads.js";
import { long, short } from "./terms.js";
import { dateKey } from "./instant.js";
import { statesNegative } from "./negatives.js";
import {
  documentHeaders,
  type DocumentHeaderShown,
} from "./document-details.js";
import type { FlaggedComponent } from "./includes.js";
import type { Meanings } from "./meanings.js";
import { flagOf, flaggedComponentsOf, flagWordsOf } from "./result-flags.js";
import { ShortReferences } from "./short-references.js";
import { runsOn } from "./in-use.js";
import { today } from "./today.js";

// What a screen reads of each entry beyond its list fields: a lab result's value and unit, a medication's dates and
// code, and which reference tables joined an entry. Each is read from the entry's lead's current version, but for a
// medication's status and end of use, read from the member its status comes from (entry-picks.rq), and its start
// of use and the day it was prescribed, read from the member its date comes from (entry-picks.rq), as the entry's own
// fields are (src/entry-rows.ts); when that member states no start, the start is the earliest its members state, and when it states no written day, the
// written day is the latest its members state (L4), those passed over as in error (C6) left out.

const RXNORM = "https://ns.cascadeprotocol.org/codes/rxnorm/";

/** A lab result entry: its lead's current version's test, code and time, and the value, unit, range and status its row has (C6g). */
type LabResult = {
  readonly entry: string;
  readonly lead: string;
  readonly test?: string;
  readonly code?: string;
  readonly value?: string;
  readonly unit?: string;
  /** The time the value is asserted as being true (R4's effective[x]): when the sample was taken, not when it was run. */
  readonly taken?: string;
  readonly status?: string;
  /** Its interpretation code, or the list of them, as its entry's row gives them (C6i). */
  readonly flag?: string | readonly string[];
  /** The words its sources gave for a flag, as its entry's row gives them (C6i): never read as a code. */
  readonly flagWords?: readonly string[];
  /** Each part of it that its source flagged other than normal, as its entry's row gives them (C6i): never a flag of the whole. */
  readonly flaggedComponents?: readonly FlaggedComponent[];
  /** What its records disagree on, as its entry's row says it, to show beside the value; left out when there is nothing. */
  readonly disagreements?: readonly DisagreementWord[];
  /**
   * The low bound of the row range (`cascade:rowRange`, the one range the version states that is normal for everyone, when
   * it states exactly one: rule C6c), as written; left out when there is no row range or it states none.
   */
  readonly rangeLow?: string;
  /** Its unit: as written, else its UCUM unit. */
  readonly rangeLowUnit?: string;
  readonly rangeHigh?: string;
  readonly rangeHighUnit?: string;
  /** The row range's text, as the source wrote it. */
  readonly rangeText?: string;
  /** How many ranges the version states (`cascade:rangeCount`), only when there is no row range and it states some. */
  readonly rangeCount?: number;
};

/** A medication entry: its name and code, its status, lifecycle (L1) and dates, read as the header says. */
export type MedicationHistory = {
  readonly entry: string;
  readonly lead: string;
  readonly medication?: string;
  /** The code the source selected, else the one RxNorm code it states, as an IRI; none for two or more. */
  readonly code?: string;
  /** The status its entry shows: its class (L1), as `lifecycle` names it. */
  readonly status?: string;
  readonly lifecycle?: string;
  /** `true` when a list of what is taken now has it (cascade:listedAsTaken, C6h), which a check of that reads; left out otherwise. */
  readonly listedAsTaken?: true;
  /** The start of the member the entry takes its date from, else the earliest its members state, but for one passed over as in error (L4). */
  readonly started?: string;
  /** The written day of the member the entry takes its date from, else the latest its members state, but for one passed over as in error (L4). */
  readonly written?: string;
  readonly ended?: string;
};

/** A row of `medicationHistory`. */
export type MedicationHistoryRow = MedicationHistory & {
  /** What its records disagree on (C6h), as its entry's row says it, to show beside `status`; left out when there is nothing. */
  readonly disagreements?: readonly DisagreementWord[];
};

/** A genetic variant entry and one code it states: its HGVS expression or ClinVar VariationID, and its gene. */
export type Variant = {
  readonly variant: string;
  readonly gene?: string;
  readonly hgvs?: string;
  readonly variation?: string;
};

/**
 * A variant interpretation entry: the variant entry it is about, its ACMG classification, when it was issued and the day
 * it says it took effect, neither filled from the other, and its lab.
 */
type VariantReport = {
  readonly report: string;
  readonly variant: string;
  readonly classification?: string;
  readonly issued?: string;
  readonly effective?: string;
  readonly lab?: string;
  readonly labName?: string;
};

/** A statement of an entry's lead's current version: its property, and its value as an IRI or a literal's text. */
export type LeadStatement = {
  readonly entry: string;
  readonly lead: string;
  readonly predicate: string;
  readonly value: string;
  readonly literal: boolean;
};

/** A judgment the pod holds: its verdict and members, and whether an act took it back. */
interface JudgmentHeld {
  readonly verdict?: string;
  readonly members: readonly string[];
  readonly retracted: boolean;
}

/** A document a revision came from, as far as the pod states it. */
export interface RecordDocument extends DocumentHeaderShown {
  readonly id: string;
  readonly label?: string;
  /** When its source made it (`dct:created`), as written. */
  readonly created?: string;
  /** `created` as its source wrote it, where it wrote it to the hour or the minute and `created` pads it (`cascade:timeAsWritten`). */
  readonly createdAsWritten?: string;
  readonly retrieved?: string;
  /** Of a file: when the person received it (`cascade:receivedOn`), as written. */
  readonly received?: string;
  readonly retrievedFrom?: string;
}

/**
 * A record as a person is shown it: its label, where its current revision came from, and when the runtime wrote that
 * revision.
 */
export interface RecordFrom {
  readonly label?: string;
  readonly from: readonly string[];
  /** When the runtime wrote the current revision: its `written` in `record(id, { history: true }).revisions`. Left out when the pod holds none. */
  readonly arrived?: string;
  /**
   * Who wrote the revision, each once, the documents' authors first and then the authors of its entry sessions: the
   * agents of their `cascade:AuthorRole`, and of a document, those of its attributions that hold the role in the
   * activity that generated it (all of them when none does, as no document states a role of a pull's source). Each is
   * its id and its name: its label, else its record's name, and "the patient" for the pod's subject; an agent nothing
   * names has `name: null`. Never an import's or an entry session's own label, nor a document's custodian.
   */
  readonly writers: readonly Writer[];
  /**
   * The documents the revision came from, each once. A document is named by its content (`id`, a `ni:` IRI) and carries
   * a label, the time its source made it (`created`, its `dct:created` as written), the day it was `retrieved` (the
   * earliest `pav:retrievedOn` it states, as written) or, of a file, `received` (its `cascade:receivedOn`), and where from (`retrievedFrom`) only when its import wrote them.
   * A pull writes the day and no label; a C-CDA file imported by hand writes neither of those, and no import writes the
   * file's name: such a document is its `id` and `created`, and `arrived` is when the runtime kept it.
   */
  readonly documents: readonly RecordDocument[];
  /** The labels of the imports and entry sessions that generated the revision. */
  readonly activities: readonly string[];
  /** The imports and entry sessions that generated the revision, each by its id and kind, as `imports` gives them. */
  readonly sessions: readonly RecordSession[];
}

/** An import or an entry session (a family member's, by hand) that generated a revision. */
export interface RecordSession {
  readonly id: string;
  readonly kind: "import" | "entry";
  readonly label: string | null;
}

/** An entry and a reference table version a counting matcher Same cited while joining one of its records. */
interface JoinedBy {
  readonly entry: string;
  readonly used: string;
}

/** The first statement of each property, `property` to a column. */
const pick = (column: string, property: string) =>
  `MIN(CASE WHEN said.predicate = '${property}' THEN said.object END) AS ${column}`;

/** The first statement of `property` by the current version of `member` (a joined `current`), to a column. */
const from = (column: string, member: string, property: string) =>
  `(SELECT MIN(value.object) FROM other value INDEXED BY other_subject WHERE value.subject = ${member}.version
    AND value.predicate = '${property}') AS ${column}`;

/** Whether the medication version `version` names says no (M26). */
const saysNo = (version: string) =>
  statesNegative(version, "'cascade:PrescribedOrReportedMedication'");

/**
 * The statements of `property` by the current versions of a medication entry's members, as a list in `column`: of those
 * not passed over as in error (C6), and of the positive ones where any is positive, since a record that says no never
 * speaks for one that says yes (M26).
 */
const ofMembers = (column: string, property: string) =>
  `(SELECT json_group_array(value.object) FROM entry_member member INDEXED BY entry_member_entry
      JOIN current now ON now.record = member.record
      JOIN other value INDEXED BY other_subject ON value.subject = now.version
        AND value.predicate = '${property}'
    WHERE member.entry = entry.iri AND member.passed_over = 0
      AND (NOT ${saysNo("now.version")}
        OR NOT EXISTS (SELECT 1 FROM entry_member sure INDEXED BY entry_member_entry
                       JOIN current held ON held.record = sure.record
                       WHERE sure.entry = entry.iri AND sure.passed_over = 0 AND NOT ${saysNo("held.version")}))) AS ${column}`;

/** A row's columns that hold a value, the others and the columns `except` names left out. */
function present<T>(
  row: Record<string, unknown>,
  except: readonly string[] = [],
): T {
  return Object.fromEntries(
    Object.entries(row)
      .filter(
        ([key, value]) =>
          value !== null && value !== undefined && !except.includes(key),
      )
      .map(([key, value]) => [key, String(value)]),
  ) as T;
}

/** A judgment of the pod, and whether each lens counts it. */
interface LensCount {
  readonly judgment: string;
  readonly everyday: boolean;
  readonly export: boolean;
}

/** A record's name as its label has it, after its kind: ` · Eczema`, or nothing. */
const namedAfter = (name: string | null | undefined): string =>
  name === null || name === undefined ? "" : ` · ${name}`;

/**
 * The day an entry takes when the member it takes its date from states none (L4): the earliest or the latest of those
 * its members state, by the instant each begins (of two at one instant, the lesser as text), as written; a value that
 * is no date or time is skipped; none when no member states one.
 */
function pickDay(days: readonly string[], latest: boolean): string | null {
  let found: { day: string; key: string } | null = null;
  for (const day of days) {
    const key = dateKey(day);
    if (
      key !== null &&
      (found === null ||
        (latest ? key > found.key : key < found.key) ||
        (key === found.key && day < found.day))
    )
      found = { day, key };
  }
  return found?.day ?? null;
}

/** A medication entry's row of the query as `MedicationHistory`: its code and lifecycle worked out, its gaps left out. */
function historyRow(row: Record<string, unknown>): MedicationHistory {
  const {
    selected,
    rxnorm,
    codes,
    starts,
    writtens,
    classed,
    taken,
    during,
    ...rest
  } = row;
  // The code the source selected when it is an RxNorm code, else the one RxNorm code it states, a literal read as
  // that code's IRI.
  const asIri = (value: unknown): string =>
    String(value).includes("://")
      ? long(String(value))
      : codeIri(RXNORM, String(value));
  const chosen =
    selected === null || selected === undefined ? null : asIri(selected);
  const code =
    chosen !== null && chosen.startsWith(RXNORM)
      ? chosen
      : Number(codes) === 1 && rxnorm !== null && rxnorm !== undefined
        ? asIri(rxnorm)
        : null;
  const stated = present<MedicationHistory>({
    ...rest,
    started:
      rest["started"] ?? pickDay(JSON.parse(String(starts)) as string[], false),
    written:
      rest["written"] ??
      pickDay(JSON.parse(String(writtens)) as string[], true),
    entry: long(String(rest["entry"])),
    lead: long(String(rest["lead"])),
    // The class the entry row shows as its status, of the member it takes its status from, and never that member's own
    // word, which its `workflowStatus` field holds: a request not to take a medicine is "active" in its source's words.
    status: String(classed ?? "unknown"),
    lifecycle: long(lifecycleConcept(String(classed ?? "unknown"))),
    code,
  });
  return Number(taken) === 1 &&
    (during == null ||
      (JSON.parse(String(during)) as string[]).some(runsOn(today())))
    ? { ...stated, listedAsTaken: true }
    : stated;
}

export class Facts {
  readonly #labs;
  readonly #medications;
  readonly #medicationsOf;
  readonly #joinedBy;
  readonly #variants;
  readonly #reports;
  readonly #hasCurrent;
  readonly #isRevision;
  readonly #judgment;
  readonly #asserted;
  readonly #members;
  readonly #retracted;
  readonly #label;
  readonly #values;
  readonly #namesOf;
  readonly #from;
  readonly #fromMany;
  readonly #labelMany;
  readonly #arrivedMany;
  readonly #arrived;
  readonly #disagreements;
  #references: ShortReferences | undefined;

  constructor(
    readonly db: Database,
    /** What the vocabulary's terms say of a flag, for each flagged part's `flagMeaning`. */
    private readonly meanings?: Meanings,
  ) {
    this.#disagreements = new Disagreements(db);
    this.#labs = db.prepare(
      `SELECT labs.*
       FROM (SELECT entry.iri AS entry, entry.lead,
              ${pick("test", "cascade:testName")}, ${pick("code", "cascade:testCode")},
              entry.result_value AS value, entry.result_unit AS unit, entry.status,
              entry.result_flag, entry.result_flag_words, entry.result_components,
              ${pick("taken", "cascade:resultClinicallyRelevantTime")},
              entry.range_low AS rangeLow, entry.range_low_unit AS rangeLowUnit, entry.range_high AS rangeHigh,
              entry.range_high_unit AS rangeHighUnit, entry.range_text AS rangeText, entry.range_count AS rangeCount
       FROM entry
       JOIN current ON current.record = entry.lead
       LEFT JOIN other said ON said.subject = current.version
       WHERE ${LAB_LISTED("entry.")} AND entry.negative = 0
       GROUP BY entry.iri) labs
       ORDER BY COALESCE(SUBSTR(taken, 1, 10), '') DESC, COALESCE(taken, '') DESC, test, entry`,
    );
    const medications = (page: boolean) =>
      `SELECT entry.iri AS entry, entry.lead, entry.status AS classed, entry.listed_as_taken AS taken, entry.listed_while AS during,
              ${pick("medication", "cascade:drugName")}, ${from("status", "stating", "cascade:workflowStatus")},
              ${from("started", "dating", "cascade:medicationUseStartDate")},
              ${ofMembers("starts", "cascade:medicationUseStartDate")},
              ${ofMembers("writtens", "cascade:prescriptionWrittenDate")},
              ${from("written", "dating", "cascade:prescriptionWrittenDate")},
              ${from("ended", "stating", "cascade:medicationUseEndDate")}, ${pick("selected", "cascade:userSelectedCode")},
              COUNT(DISTINCT CASE WHEN said.predicate = 'cascade:rxNormCode' THEN said.object END) AS codes,
              ${pick("rxnorm", "cascade:rxNormCode")}
       FROM entry
       JOIN current ON current.record = entry.lead
       LEFT JOIN current stating ON stating.record = entry.status_from
       LEFT JOIN current dating ON dating.record = entry.date_from
       LEFT JOIN other said ON said.subject = current.version
       WHERE entry.kind = 'cascade:PrescribedOrReportedMedication' AND ${page ? "entry.iri IN (SELECT value FROM json_each(?))" : "entry.negative = 0"}
       GROUP BY entry.iri
       ORDER BY medication, entry.iri`;
    this.#medications = db.prepare(medications(false));
    this.#medicationsOf = db.prepare(medications(true));
    // A variant entry's codes, from every member's current version: a row for each HGVS expression and each
    // VariationID, and one row with neither for an entry that states none (the codes a page looks a variant up by).
    const variantMember = `FROM entry JOIN entry_member member ON member.entry = entry.iri
       JOIN current ON current.record = member.record
       LEFT JOIN other gene ON gene.subject = current.version AND gene.predicate = 'cascade:geneSymbol'`;
    this.#variants = db.prepare(
      `SELECT entry.iri AS variant, gene.object AS gene, code.object AS hgvs, NULL AS variation ${variantMember}
         JOIN other code ON code.subject = current.version AND code.predicate = 'cascade:hgvsCodingDnaExpression'
         WHERE entry.kind = 'cascade:GeneticVariantFinding' AND entry.negative = 0
       UNION
       SELECT entry.iri, gene.object, NULL, code.object ${variantMember}
         JOIN other code ON code.subject = current.version AND code.predicate = 'cascade:clinvarVariationId'
         WHERE entry.kind = 'cascade:GeneticVariantFinding' AND entry.negative = 0
       UNION
       SELECT entry.iri, gene.object, NULL, NULL ${variantMember}
         WHERE entry.kind = 'cascade:GeneticVariantFinding' AND entry.negative = 0
           AND NOT EXISTS (SELECT 1 FROM entry_member each JOIN current now ON now.record = each.record
             JOIN other code ON code.subject = now.version
               AND code.predicate IN ('cascade:hgvsCodingDnaExpression', 'cascade:clinvarVariationId')
             WHERE each.entry = entry.iri)
       ORDER BY 1, 3, 4, 2`,
    );
    // A variant interpretation entry, from its lead's current version: the entry of the variant record it is about.
    this.#reports = db.prepare(
      `SELECT entry.iri AS report, about.entry AS variant,
              ${pick("classification", "cascade:acmgClassification")}, ${pick("issued", "dct:issued")},
              ${pick("effective", "cascade:variantInterpretationDate")},
              ${pick("lab", "prov:wasAttributedTo")}
       FROM entry
       JOIN current ON current.record = entry.lead
       JOIN other subject ON subject.subject = current.version AND subject.predicate = 'cascade:subjectVariant'
       JOIN entry_member about ON about.record = subject.object
       LEFT JOIN other said ON said.subject = current.version
       WHERE entry.kind = 'cascade:VariantInterpretation' AND entry.negative = 0
       GROUP BY entry.iri, about.entry
       ORDER BY about.entry, COALESCE(issued, effective, '') DESC, entry.iri`,
    );
    this.#hasCurrent = db.prepare(`SELECT 1 FROM current WHERE record = ?`);
    this.#isRevision = db.prepare(`SELECT 1 FROM revision WHERE iri = ?`);
    this.#judgment = db.prepare(`SELECT verdict FROM judgment WHERE iri = ?`);
    this.#asserted = db.prepare(
      `SELECT judgment FROM matcher_assertion WHERE iri = ?`,
    );
    this.#members = db.prepare(
      `SELECT member FROM judgment_member WHERE judgment = ? ORDER BY member`,
    );
    this.#retracted = db.prepare(
      `SELECT 1 FROM activity_invalidated WHERE thing = ? LIMIT 1`,
    );
    // A record named by its kind and its current version's name, as a list shows an entry: "Condition · Eczema".
    this.#label = db.prepare(
      `SELECT kind.kind_word AS word, record.kind, current.version
       FROM record JOIN record_kind kind ON kind.class = record.kind
       LEFT JOIN current ON current.record = record.iri
       WHERE record.iri = ? AND kind.kind_word IS NOT NULL`,
    );
    this.#values = valuesReader(db);
    const valuesMany = valuesManyReader(db);
    this.#namesOf = (versions: readonly { kind: string; version: string }[]) =>
      new Map(
        [...valuesMany(versions)].map(([version, values]) => [
          version,
          values?.name ?? null,
        ]),
      );
    // Where a record's current revision came from: its import's label, its documents' labels and who wrote them.
    // A label is in the table of what it names (an activity, an agent) or else in `other`.
    const label = (thing: string) =>
      `COALESCE((SELECT label FROM activity WHERE iri = ${thing}), (SELECT label FROM agent WHERE iri = ${thing}),
         (SELECT object FROM other INDEXED BY other_subject WHERE subject = ${thing} AND predicate = 'rdfs:label' ORDER BY object LIMIT 1))`;
    this.#arrived = db.prepare(
      `SELECT revision.generated_at AS arrived FROM current JOIN revision ON revision.iri = current.revision
       WHERE current.record = ?`,
    );
    // A writer is named as the audit names an agent: the patient, else its label, else its record's name.
    // A document's attribution is a writer when its generation gives that agent the author's role, or gives none of
    // its attributed agents that role.
    const authors = (document: string, agent: string) =>
      `EXISTS (SELECT 1 FROM document_activity made
         JOIN activity_association qualified ON qualified.activity = made.activity
         JOIN association ON association.iri = qualified.association AND association.agent = ${agent}
         JOIN association_role role ON role.association = association.iri AND role.role = 'cascade:AuthorRole'
         WHERE made.document = ${document})`;
    const wrote = (document: string, agent: string) =>
      `(${authors(document, agent)}
         OR NOT EXISTS (SELECT 1 FROM document_attributed_to attributed
           WHERE attributed.document = ${document} AND ${authors(document, "attributed.agent")})
         AND NOT EXISTS (SELECT 1 FROM other attributed INDEXED BY other_subject
           WHERE attributed.subject = ${document} AND attributed.predicate = 'prov:wasAttributedTo'
             AND ${authors(document, "attributed.object")}))`;
    const writer = (thing: string) =>
      `CASE WHEN EXISTS (SELECT 1 FROM is_a WHERE subject = ${thing} AND class = 'cascade:Subject') THEN 'the patient'
         ELSE COALESCE((SELECT label FROM agent WHERE iri = ${thing}),
           (SELECT object FROM other INDEXED BY other_subject WHERE subject = ${thing} AND predicate = 'rdfs:label' ORDER BY object LIMIT 1),
           (SELECT named.object FROM current record JOIN other named INDEXED BY other_subject
              ON named.subject = record.version AND named.predicate = 'foaf:name'
            WHERE record.record = ${thing} ORDER BY named.object LIMIT 1)) END`;
    // What a writer is, from its class: software by prov:SoftwareAgent, an organization by prov:Organization or
    // cascade:Organization (as an agent's class or its record's kind), a person by prov:Person, cascade:Subject or
    // cascade:RelatedPerson; none where the pod gives it no such class.
    const classed = (thing: string, classes: string) =>
      `EXISTS (SELECT 1 FROM is_a WHERE subject = ${thing} AND class IN (${classes}))`;
    const writerKind = (thing: string) =>
      `CASE WHEN ${classed(thing, "'prov:SoftwareAgent'")} THEN 'software'
         WHEN ${classed(thing, "'prov:Organization', 'cascade:Organization'")}
           OR EXISTS (SELECT 1 FROM record WHERE iri = ${thing} AND kind = 'cascade:Organization') THEN 'organization'
         WHEN ${classed(thing, "'prov:Person', 'cascade:Subject', 'cascade:RelatedPerson'")} THEN 'person' END`;
    const fromSql = (batch: boolean) =>
      `WITH asked (record) AS (${batch ? "SELECT value FROM json_each(?)" : "SELECT ?"}), said (record, thing, n, document) AS MATERIALIZED (
         SELECT current.record, act.activity, 1, NULL FROM current JOIN revision_activity act ON act.revision = current.revision
           WHERE current.record IN (SELECT record FROM asked)
         UNION ALL
         SELECT current.record, doc.document, 2, NULL FROM current JOIN revision_document doc ON doc.revision = current.revision
           WHERE current.record IN (SELECT record FROM asked)
         UNION ALL
         SELECT current.record, by.agent, 3, doc.document FROM current JOIN revision_document doc ON doc.revision = current.revision
           JOIN document_attributed_to by ON by.document = doc.document WHERE current.record IN (SELECT record FROM asked)
         UNION ALL
         SELECT current.record, by.object, 3, doc.document FROM current JOIN revision_document doc ON doc.revision = current.revision
           JOIN other by INDEXED BY other_subject ON by.subject = doc.document AND by.predicate = 'prov:wasAttributedTo'
           WHERE current.record IN (SELECT record FROM asked)
         UNION ALL
         SELECT current.record, wrote.agent, 4, NULL FROM current JOIN revision_activity act ON act.revision = current.revision
           JOIN activity_association made ON made.activity = act.activity
           JOIN association wrote ON wrote.iri = made.association
           JOIN association_role role ON role.association = wrote.iri AND role.role = 'cascade:AuthorRole'
           WHERE current.record IN (SELECT record FROM asked) AND wrote.agent IS NOT NULL),
       described (thing, n, document, said, writer, writer_kind, wrote, created, created_as_written, retrieved, received, retrieved_from, session_kind) AS MATERIALIZED (
         SELECT thing, n, document, CASE WHEN n < 4 THEN ${label("thing")} END,
                CASE WHEN n >= 3 THEN ${writer("thing")} END,
                CASE WHEN n >= 3 THEN ${writerKind("thing")} END,
                CASE WHEN n = 4 OR (n = 3 AND ${wrote("said.document", "thing")}) THEN thing END,
                CASE WHEN n = 2 THEN (SELECT object FROM other INDEXED BY other_subject
                                      WHERE subject = thing AND predicate = 'dct:created' ORDER BY object LIMIT 1) END,
                CASE WHEN n = 2 THEN (SELECT written.object FROM other padded INDEXED BY other_subject
                   JOIN other about INDEXED BY other_subject ON about.subject = padded.object
                     AND about.predicate = 'cascade:paddedDateTimeProperty' AND about.object = 'dct:created'
                   JOIN other written INDEXED BY other_subject ON written.subject = padded.object
                     AND written.predicate = 'cascade:timeAsWritten'
                   WHERE padded.subject = thing AND padded.predicate = 'cascade:paddedDateTime'
                   ORDER BY written.object LIMIT 1) END,
                CASE WHEN n = 2 THEN (SELECT retrieved_on FROM document_retrieved_on WHERE document = thing
                                      ORDER BY retrieved_on_instant IS NULL, retrieved_on_instant, retrieved_on LIMIT 1) END,
                CASE WHEN n = 2 THEN (SELECT received_on FROM document WHERE iri = thing) END,
                CASE WHEN n = 2 THEN (SELECT retrieved_from FROM document WHERE iri = thing) END,
                CASE WHEN n = 1 THEN CASE
                  WHEN EXISTS (SELECT 1 FROM is_a WHERE subject = thing AND class = 'cascade:DocumentImport') THEN 'import'
                  WHEN EXISTS (SELECT 1 FROM is_a WHERE subject = thing AND class = 'cascade:HandEntrySession') THEN 'entry' END END
         FROM (SELECT DISTINCT thing, n, document FROM said) said)
       SELECT said.record, said.n, described.said, described.writer, described.writer_kind, described.wrote,
              CASE WHEN said.n = 2 THEN said.thing END AS document, described.created, described.created_as_written, described.retrieved, described.received, described.retrieved_from,
              CASE WHEN said.n = 1 THEN said.thing END AS session, described.session_kind
       FROM said JOIN described ON described.thing IS said.thing AND described.n = said.n AND described.document IS said.document
       ORDER BY said.record, said.n, described.said, described.writer, said.thing`;
    this.#from = db.prepare(fromSql(false));
    this.#fromMany = db.prepare(fromSql(true));
    this.#labelMany = db.prepare(
      `SELECT record.iri AS record, kind.kind_word AS word, record.kind, current.version
       FROM json_each(?) wanted CROSS JOIN record ON record.iri = wanted.value
       JOIN record_kind kind ON kind.class = record.kind
       LEFT JOIN current ON current.record = record.iri
       WHERE kind.kind_word IS NOT NULL`,
    );
    this.#arrivedMany = db.prepare(
      `SELECT current.record, revision.generated_at AS arrived FROM json_each(?) wanted
       CROSS JOIN current ON current.record = wanted.value JOIN revision ON revision.iri = current.revision`,
    );
    this.#joinedBy = db.prepare(
      `SELECT DISTINCT member.entry, cited.source AS used
       FROM counting_judgment judgment
       JOIN judgment_member joined ON joined.judgment = judgment.iri
       JOIN entry_member member ON member.record = joined.member
       JOIN judgment_derived_from cited ON cited.judgment = judgment.iri
       JOIN version ON version.iri = cited.source
       WHERE judgment.verdict = 'cascade:Same' AND judgment.attributed_to = 'cascade:CascadeMatcher'
         AND EXISTS (SELECT 1 FROM other kind WHERE kind.subject = version.record AND kind.predicate = 'cascade:tableKind')
       ORDER BY member.entry, cited.source`,
    );
  }

  /** Every entry the lab results list holds that does not say no (`entry.negative`), the latest first; given `code` (a LOINC IRI), that test's alone. */
  labResults({ code }: { readonly code?: string } = {}): LabResult[] {
    const rows = this.#labs
      .all()
      .filter((row) => code === undefined || row["code"] === code);
    const disagreements = this.#disagreements.wordsOfResults();
    return rows.map((row): LabResult => {
      const { rangeCount, ...rest } = row;
      const { flag } = flagOf(row["result_flag"]);
      const words = disagreements.get(String(row["entry"]));
      const shown = present<LabResult>(
        {
          ...rest,
          entry: long(String(rest["entry"])),
          lead: long(String(rest["lead"])),
        },
        ["result_flag", "result_flag_words", "result_components"],
      );
      return {
        ...shown,
        ...(rangeCount === null || rangeCount === undefined
          ? {}
          : { rangeCount: Number(rangeCount) }),
        ...(flag === undefined ? {} : { flag }),
        ...flagWordsOf(row),
        ...flaggedComponentsOf(row, this.meanings),
        ...(words === undefined ? {} : { disagreements: words }),
      };
    });
  }

  /**
   * Every medication entry that does not say no (`entry.negative`), by name, each with what its records disagree on.
   * `historyOf` keeps a named one that does.
   */
  medicationHistory(): MedicationHistoryRow[] {
    const rows = this.#medications.all();
    const disagreements = this.#disagreements.wordsOf(
      rows.map((row) => String(row["entry"])),
    );
    return rows.map((row) => {
      const words = disagreements.get(String(row["entry"]));
      return {
        ...historyRow(row),
        ...(words === undefined ? {} : { disagreements: words }),
      };
    });
  }

  /**
   * `medicationHistory` of the entries named, by entry, in one query, without `disagreements`, which the entry's own row
   * says: an entry that is no medication has none.
   */
  historyOf(entries: readonly string[]): Map<string, MedicationHistory> {
    const found = new Map<string, MedicationHistory>();
    if (entries.length === 0) return found;
    for (const row of this.#medicationsOf.all(
      JSON.stringify(entries.map(short)),
    )) {
      const history = historyRow(row);
      found.set(history.entry, history);
    }
    return found;
  }

  /**
   * Every statement by one of `predicates` (full IRIs) of the current version of the lead of each entry of `kind`, or
   * of every kind when none is given: what a table query reads of an entry, each value it states. Joined from the
   * entries of the kind, or with none from the statements, so that it reads no more of the pod than it is asked about.
   */
  leadStatements(
    kind: string | undefined,
    predicates: readonly string[],
  ): LeadStatement[] {
    return this.db
      .prepare(
        `SELECT entry.iri AS entry, entry.lead, said.predicate, said.object, said.datatype, said.lang
         FROM ${
           kind === undefined
             ? `other said INDEXED BY other_value
         CROSS JOIN current ON current.version = said.subject
         CROSS JOIN entry_member member ON member.record = current.record
         CROSS JOIN entry ON entry.iri = member.entry AND entry.lead = current.record
         WHERE`
             : `entry CROSS JOIN current ON current.record = entry.lead
         CROSS JOIN other said INDEXED BY other_subject ON said.subject = current.version
         WHERE entry.kind = ? AND`
         } said.predicate IN (${predicates.map(() => "?").join(", ")})
         ORDER BY entry.iri, said.predicate, said.object`,
      )
      .all(
        ...(kind === undefined ? [] : [short(kind)]),
        ...predicates.map(short),
      )
      .map((row) => {
        const literal =
          String(row["datatype"] ?? "") !== "" ||
          String(row["lang"] ?? "") !== "";
        return {
          entry: long(String(row["entry"])),
          lead: long(String(row["lead"])),
          predicate: long(String(row["predicate"])),
          value: literal ? String(row["object"]) : long(String(row["object"])),
          literal,
        };
      });
  }

  /** The codes (`Variant`) of every genetic variant entry that does not say no (`entry.negative`). */
  variants(): Variant[] {
    return this.#variants
      .all()
      .map((row) =>
        present<Variant>({ ...row, variant: long(String(row["variant"])) }),
      );
  }

  /** Every variant interpretation that does not say no (`entry.negative`), newest first for each variant (`VariantReport`). */
  variantReports(): VariantReport[] {
    return this.#reports.all().map((row) =>
      present<VariantReport>({
        ...row,
        report: long(String(row["report"])),
        variant: long(String(row["variant"])),
        ...(row["classification"] != null && {
          classification: long(String(row["classification"])),
        }),
        ...(row["lab"] != null && { lab: long(String(row["lab"])) }),
      }),
    );
  }

  /** Whether the pod holds `iri` as a record with a current version, or as a revision. */
  holds(iri: string): boolean {
    const name = short(iri);
    return (
      this.#hasCurrent.get(name) !== undefined ||
      this.#isRevision.get(name) !== undefined
    );
  }

  /**
   * The judgment `iri` as the pod holds it; none when it holds no such judgment. A matcher's assertion is held as the
   * judgment it asserts, its verdict and members, and is retracted when it is itself taken back.
   */
  judgment(iri: string): JudgmentHeld | undefined {
    const name = short(iri);
    const asserted = this.#asserted.get(name)?.["judgment"];
    if (asserted !== undefined && asserted !== null) {
      const held = this.judgment(long(String(asserted)));
      return {
        members: held?.members ?? [],
        ...(held?.verdict !== undefined && { verdict: held.verdict }),
        retracted: this.#retracted.get(name) !== undefined,
      };
    }
    const row = this.#judgment.get(name);
    if (row === undefined) return undefined;
    const verdict = row["verdict"];
    return {
      ...(verdict !== null &&
        verdict !== undefined && { verdict: long(String(verdict)) }),
      members: this.#members
        .all(name)
        .map((each) => long(String(each["member"]))),
      retracted: this.#retracted.get(name) !== undefined,
    };
  }

  /** A record's label, where its current revision came from and when it was written. */
  recordFrom(iri: string): RecordFrom {
    const name = short(iri);
    const row = this.#label.get(name);
    const named =
      row?.["version"] === null || row?.["version"] === undefined
        ? null
        : this.#values(String(row["kind"]), String(row["version"]))?.name;
    const said = this.#from.all(name);
    return this.#fromOf(
      row === undefined
        ? undefined
        : `${String(row["word"])}${namedAfter(named)}`,
      this.#arrived.get(name)?.["arrived"],
      said,
      this.#headersOf(said),
    );
  }

  /**
   * `recordFrom` of each of `records`, in four queries for all of them. `known` holds the name of each version the caller
   * has already read, which a query for the names leaves out. With `only`, each holds those keys alone, and a query no key
   * of them needs is not run: the label's two, `arrived`'s, and the sources' for the rest.
   */
  recordsFrom(
    records: readonly string[],
    known: ReadonlyMap<string, string | null> = new Map(),
    only?: readonly string[],
  ): Map<string, RecordFrom> {
    const found = new Map<string, RecordFrom>();
    if (records.length === 0) return found;
    const wants = (key: string) => only === undefined || only.includes(key);
    const asked = JSON.stringify(records.map(short));
    const labels = new Map(
      (wants("label") ? this.#labelMany.all(asked) : []).map((row) => [
        String(row["record"]),
        row,
      ]),
    );
    const names = new Map([
      ...known,
      ...this.#namesOf(
        [...labels.values()].flatMap((row) =>
          row["version"] === null ||
          row["version"] === undefined ||
          known.has(String(row["version"]))
            ? []
            : [{ kind: String(row["kind"]), version: String(row["version"]) }],
        ),
      ),
    ]);
    const arrived = new Map(
      (wants("arrived") ? this.#arrivedMany.all(asked) : []).map((row) => [
        String(row["record"]),
        row["arrived"],
      ]),
    );
    const said = new Map<string, Record<string, unknown>[]>();
    const sourced = ["from", "writers", "documents", "activities", "sessions"];
    for (const row of sourced.some(wants) ? this.#fromMany.all(asked) : []) {
      const record = String(row["record"]);
      let each = said.get(record);
      if (each === undefined) said.set(record, (each = []));
      each.push(row);
    }
    const headers = wants("documents")
      ? this.#headersOf([...said.values()].flat())
      : new Map<string, DocumentHeaderShown>();
    for (const record of records) {
      const name = short(record);
      const row = labels.get(name);
      found.set(
        record,
        this.#fromOf(
          row === undefined
            ? undefined
            : `${String(row["word"])}${namedAfter(
                row["version"] === null || row["version"] === undefined
                  ? null
                  : names.get(String(row["version"])),
              )}`,
          arrived.get(name),
          said.get(name) ?? [],
          headers,
          only,
        ),
      );
    }
    return found;
  }

  #fromOf(
    label: string | undefined,
    arrived: unknown,
    said: readonly Record<string, unknown>[],
    headers: ReadonlyMap<string, DocumentHeaderShown>,
    only?: readonly string[],
  ): RecordFrom {
    const names = (column: string, ranks: readonly number[]): string[] => [
      ...new Set(
        said
          .filter(
            (each) =>
              ranks.includes(Number(each["n"])) &&
              each[column] !== null &&
              each[column] !== undefined,
          )
          .map((each) => String(each[column])),
      ),
    ];
    const wants = (key: keyof RecordFrom) =>
      only === undefined || only.includes(key);
    // With `only`, a key not asked is left out, so the shape holds those asked alone (the vocabulary's recordFromAsked).
    return {
      ...(label !== undefined && wants("label") && { label }),
      ...(wants("from") && { from: names("said", [1, 2, 3]) }),
      ...(arrived !== undefined &&
        arrived !== null &&
        wants("arrived") && { arrived: String(arrived) }),
      ...(wants("writers") && { writers: this.#writersOf(said) }),
      ...(wants("documents") && {
        documents: this.#documentsOf(said, headers),
      }),
      ...(wants("activities") && { activities: names("said", [1]) }),
      ...(wants("sessions") && { sessions: this.#sessionsOf(said) }),
    } as RecordFrom;
  }

  /** The imports and entry sessions among a record's source rows, each once, as `imports` gives their id, kind and label. */
  #sessionsOf(said: readonly Record<string, unknown>[]): RecordSession[] {
    const found = new Map<string, RecordSession>();
    for (const row of said) {
      if (Number(row["n"]) !== 1 || row["session_kind"] == null) continue;
      const id = long(String(row["session"]));
      if (found.has(id)) continue;
      found.set(id, {
        id,
        kind: row["session_kind"] === "import" ? "import" : "entry",
        label: row["said"] == null ? null : String(row["said"]),
      });
    }
    return [...found.values()];
  }

  /** The writers among a record's source rows, each once by its id, in the rows' order. */
  #writersOf(said: readonly Record<string, unknown>[]): Writer[] {
    const found = new Map<string, Writer>();
    for (const row of said) {
      if (row["wrote"] === null || row["wrote"] === undefined) continue;
      const id = long(String(row["wrote"]));
      if (found.has(id)) continue;
      const name = row["writer"];
      found.set(id, {
        id,
        name: name === null || name === undefined ? null : String(name),
        kind: (row["writer_kind"] as WriterKind | null | undefined) ?? null,
      });
    }
    return [...found.values()];
  }

  /** What each document among a record's source rows says of itself in its own header. */
  #headersOf(
    said: readonly Record<string, unknown>[],
  ): Map<string, DocumentHeaderShown> {
    const documents = said.flatMap((row) =>
      Number(row["n"]) === 2 && row["document"] != null
        ? [String(row["document"])]
        : [],
    );
    return documentHeaders(
      this.db,
      [...new Set(documents)],
      () => (this.#references ??= new ShortReferences(this.db)),
    );
  }

  /** The documents of a record's source rows, each once, with what each states. */
  #documentsOf(
    said: readonly Record<string, unknown>[],
    headers: ReadonlyMap<string, DocumentHeaderShown>,
  ): RecordDocument[] {
    const text = (value: unknown): string | undefined =>
      value === null || value === undefined ? undefined : String(value);
    const found = new Map<string, RecordDocument>();
    for (const row of said) {
      if (Number(row["n"]) !== 2 || row["document"] == null) continue;
      const id = long(String(row["document"]));
      const [label, created, createdAsWritten, retrieved, received, from] = [
        text(row["said"]),
        text(row["created"]),
        text(row["created_as_written"]),
        text(row["retrieved"]),
        text(row["received"]),
        text(row["retrieved_from"]),
      ];
      found.set(id, {
        id,
        ...(label !== undefined && { label }),
        ...(created !== undefined && { created }),
        ...(createdAsWritten !== undefined && { createdAsWritten }),
        ...(retrieved !== undefined && { retrieved }),
        ...(received !== undefined && { received }),
        ...(from !== undefined && { retrievedFrom: long(from) }),
        ...headers.get(String(row["document"])),
      });
    }
    return [...found.values()];
  }

  /** The reference table versions that joined each entry's records (`tables/joined-by.rq`). */
  joinedBy(): JoinedBy[] {
    return this.#joinedBy.all().map((row) => ({
      entry: long(String(row["entry"])),
      used: long(String(row["used"])),
    }));
  }

  /**
   * Every judgment of the pod and whether each lens counts it: the everyday lens, kept up at each write, and the export
   * lens (the vocabulary's queries/lenses/export.rq), worked out over the whole store first.
   */
  exportLens(): LensCount[] {
    workOutExport(this.db);
    return this.db
      .prepare(
        `SELECT judgment.iri,
                EXISTS (SELECT 1 FROM counting_judgment c WHERE c.iri = judgment.iri) AS everyday,
                EXISTS (SELECT 1 FROM export_judgment e WHERE e.iri = judgment.iri) AS export
         FROM judgment ORDER BY judgment.iri`,
      )
      .all()
      .map((row) => ({
        judgment: long(String(row["iri"])),
        everyday: Number(row["everyday"]) === 1,
        export: Number(row["export"]) === 1,
      }));
  }
}
