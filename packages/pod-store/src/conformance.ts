import type {
  NegativeStatement,
  Files,
  Layout,
  StoreRuleList,
  StoreTables,
} from "@cascade-runtime/runtime";
import { PodMatcher } from "./matcher.js";
import { TableRows, takeTables } from "./tables.js";
import { workOutExport } from "./export.js";
import {
  answerOf,
  isResult,
  LAB_RESULT,
  Laboratory,
  listedAs,
  listsOf,
  OBSERVATION,
} from "./laboratory.js";
import { KINDS, Reads, type ReviewItem } from "./reads.js";
import { PodIndex } from "./pod-index.js";
import { Facts } from "./facts.js";
import { EntryCalls } from "./calls.js";
import { keepNegatives } from "./negatives.js";
import type { ExposureShown, MemberIncluded } from "./includes.js";
import { ShortReferences } from "./short-references.js";
import { type TakingAnswered, TakingAnswers } from "./taking-answers.js";
import type { PodStore } from "./index.js";
import { long, short } from "./terms.js";

/** What the conformance command reads of a replayed pod's entries, answered by the store (#1124). */
export interface EntriesRead {
  /** Each entry of the kind, named as the API names kinds (`allergy`), as its members' IRIs. */
  of(kind: string): Promise<readonly (readonly string[])[]>;
  /** The entry holding the record, or undefined when none does. */
  holding(record: string): Promise<string | undefined>;
  /** What the entry holding the record shows, or undefined when none holds it. */
  shows(record: string): Promise<EntryShows | undefined>;
  /** The exposure the record's member carries in a read; null for none (L5), undefined when no entry holds it. */
  exposureOf(record: string): Promise<ExposureShown | null | undefined>;
  /** The record's current version, the ladder's pick (C2), or undefined when it has none. */
  current(record: string): Promise<string | undefined>;
  /** Whether the judgment counts under the lens read. */
  counts(judgment: string): Promise<boolean>;
  /** Every judgment that counts under the lens read. */
  counting(): Promise<readonly string[]>;
  /** Each record an entry holds under the lens read, with that entry (cascade:inEntry). */
  memberships(): Promise<readonly (readonly [string, string])[]>;
  /** Whom the record is about: its current version's patient when that is a subject, else whom a counting About ties it to (P8). */
  subjects(record: string): Promise<readonly string[]>;
  /** The short reference of the thing named, or undefined for a thing with none (R3), or whose reference is a clash's (R6). */
  referenceOf(name: string): Promise<string | undefined>;
  /** Whether the matcher judgment has lapsed: nothing took it back, and a newer table or rule list stopped it counting (M7). */
  lapsed(judgment: string): Promise<boolean>;
  /** What `review` lists: each item's kind, the records or profiles it names, and the answers it carries. */
  review(): Promise<
    readonly {
      kind: string;
      names: readonly string[];
      answers?: ReviewItem["answers"];
    }[]
  >;
  /** Why the record is in no entry, in the vocabulary's terms, each with what it is left out because of. */
  leftOut(
    record: string,
  ): Promise<readonly { reason: string; because: string | null }[]>;
  /** The arrivals the matcher has not taken (M1), oldest first. */
  notTaken(): Promise<readonly string[]>;
}

/** What an entry shows, as its row holds it: IRIs in full, values as written. */
export interface EntryShows {
  readonly type: string;
  readonly status: string | null;
  readonly criticality: string | null;
  /** An allergy's most severe severity (C6b), as its word; none when no positive member states one. */
  readonly severity: string | null;
  /** Whether a positive member's severity could not be ranked (C6b). */
  readonly severityNotRanked: boolean;
  readonly abatement: string | null;
  /** A medication's start (L4), as written; none for any other kind, or one no member states. */
  readonly started: string | null;
  /** A medication's written day (L4), as written; none for any other kind, or one no member states. */
  readonly written: string | null;
  readonly statusFrom: string | null;
  readonly lead: string;
  /** The entry's own answer to "are you taking this?" (L3), by full names; none when no answer stands. */
  readonly takingAnswer: TakingAnswered | null;
}

const CLASSES = new Map(
  Object.entries(KINDS).map(([kind, name]) => [name, kind] as const),
);

/**
 * The store of the pod's files at the paths given, everything it works out worked out, read for its entries. The
 * patient profiles' one entry is the subject's profiles that count, as `subject` gives them (P8).
 */
export async function entriesRead(
  newStore: () => PodStore,
  pod: Pick<Files, "read">,
  address: string,
  paths: readonly string[],
  lens?: {
    readonly ruleList: () => Promise<StoreRuleList | undefined>;
    readonly tables: StoreTables;
    readonly layout: Layout;
  },
  under: "everyday" | "export" = "everyday",
  negatives?: () => Promise<readonly NegativeStatement[]>,
): Promise<EntriesRead> {
  const index = new PodIndex(newStore(), pod, address);
  if (negatives !== undefined) keepNegatives(index.store.db, await negatives());
  await index.take([...paths].sort());
  // The everyday lens's matcher check (M7), under the tables the story holds, before the entries are read.
  const rules = lens === undefined ? undefined : await lens.ruleList();
  if (lens !== undefined && rules !== undefined) {
    await takeTables(index.store, lens.tables);
    await new PodMatcher(index.store, lens.layout, rules, {
      index: lens.tables.index,
    }).recheck(false);
  }
  index.workOutAll();
  const { db } = index.store;
  // Under the export lens the entries are its own; what an entry shows, the review and the left-out records are the
  // everyday lens's, which the export lens does not change.
  if (under === "export") workOutExport(db);
  const members = under === "export" ? "export_member" : "entry_member";
  /** Each entry the list of `kind`, a record class, holds under the lens read, with all its members. */
  const listed = (kind: string): Map<string, string[]> => {
    const found = new Map<string, string[]>();
    const everyday = under === "everyday";
    const rows = db
      .prepare(
        everyday
          ? `SELECT member.entry, member.record FROM entry JOIN entry_member member ON member.entry = entry.iri
             WHERE ${listedAs(kind, "entry.")} ORDER BY member.entry, member.record`
          : `SELECT member.entry, member.record FROM export_member member JOIN record ON record.iri = member.record
             WHERE record.kind IN (${isResult(kind) ? `'${LAB_RESULT}', '${OBSERVATION}'` : `'${kind}'`})
             ORDER BY member.entry, member.record`,
      )
      .all();
    for (const row of rows) {
      const entry = String(row["entry"]);
      found.set(entry, [
        ...(found.get(entry) ?? []),
        long(String(row["record"])),
      ]);
    }
    // The export lens's entries have no row that keeps their answer.
    if (!everyday && isResult(kind)) {
      const answers = new Laboratory(db, new TableRows(db), members).of([
        ...found.keys(),
      ]);
      for (const entry of [...found.keys()]) {
        const answer = answerOf([...(answers.get(entry)?.values() ?? [])]);
        if (!listsOf(kind, answer?.answer).includes(kind)) found.delete(entry);
      }
    }
    return found;
  };
  const holding = db.prepare(`SELECT entry FROM ${members} WHERE record = ?`);
  const row = db.prepare(
    `SELECT entry.iri, entry.kind, entry.status, entry.criticality, entry.severity, entry.severity_not_ranked, entry.abatement, entry.status_from, entry.lead
     FROM entry_member member JOIN entry ON entry.iri = member.entry WHERE member.record = ?`,
  );
  const leftOut = db.prepare(
    "SELECT DISTINCT reason, because FROM left_out WHERE record = ? ORDER BY reason, because",
  );
  const current = db.prepare("SELECT version FROM current WHERE record = ?");
  const lensJudgments =
    under === "export" ? "export_judgment" : "counting_judgment";
  const counting = db.prepare(`SELECT 1 FROM ${lensJudgments} WHERE iri = ?`);
  const everyCounting = db.prepare(
    `SELECT iri FROM ${lensJudgments} ORDER BY iri`,
  );
  const everyMember = db.prepare(
    `SELECT record, entry FROM ${members} ORDER BY record`,
  );
  const lapsed = db.prepare(
    `SELECT 1 FROM matcher_stale stale WHERE stale.judgment = ?
       AND NOT EXISTS (SELECT 1 FROM taken_back WHERE taken_back.judgment = stale.judgment)
       AND NOT EXISTS (SELECT 1 FROM matcher_unmet WHERE matcher_unmet.judgment = stale.judgment)`,
  );
  const subjects = db.prepare(
    `SELECT version.patient AS subject FROM current JOIN version ON version.iri = current.version
     WHERE current.record = ?
       AND EXISTS (SELECT 1 FROM is_a WHERE is_a.subject = version.patient AND is_a.class = 'cascade:Subject')
     UNION
     SELECT about.about FROM current JOIN version ON version.iri = current.version
     JOIN judgment_member member ON member.member = version.patient
     JOIN counting_judgment about ON about.iri = member.judgment AND about.verdict = 'cascade:About'
     WHERE current.record = ? AND about.about IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM judgment_member denied
         JOIN counting_judgment not_about ON not_about.iri = denied.judgment AND not_about.verdict = 'cascade:NotAbout'
         WHERE denied.member = version.patient AND not_about.about IS about.about)
     UNION
     SELECT subject FROM imported_for WHERE record = ?`,
  );
  const references = new ShortReferences(db);
  const answers = new TakingAnswers(db);
  const facts = new Facts(db);
  const calls = new EntryCalls(db);
  const text = (value: unknown): string | null =>
    value === null || value === undefined ? null : String(value);
  const profiles = (): string[] =>
    new Reads(db)
      .subjects()
      .flatMap(({ profiles }) => profiles)
      .filter((profile) => profile.counted)
      .map((profile) => profile.id);
  return {
    of(kind) {
      if (kind === "patient-profile") {
        const counted = profiles();
        return Promise.resolve(counted.length === 0 ? [] : [counted]);
      }
      const listing = CLASSES.get(kind);
      return Promise.resolve(
        listing === undefined ? [] : [...listed(listing).values()],
      );
    },
    holding(record) {
      if (profiles().includes(record)) return Promise.resolve("subject");
      const entry = holding.get(short(record))?.["entry"];
      return Promise.resolve(entry === undefined ? undefined : String(entry));
    },
    exposureOf(record) {
      const entry = holding.get(short(record))?.["entry"];
      if (entry === undefined) return Promise.resolve(undefined);
      // The member as a read shows it: the exposure the read leaves out is none.
      let cursor: string | undefined;
      do {
        const page = calls.entries({
          kind: "medication",
          fields: ["id"],
          include: ["members"],
          limit: 100,
          ...(cursor === undefined ? {} : { cursor }),
        });
        for (const item of page.items as unknown as {
          members: readonly MemberIncluded[];
        }[]) {
          const member = item.members.find(
            (each) => short(each.record) === short(record),
          );
          if (member !== undefined)
            return Promise.resolve(member.exposure ?? null);
        }
        cursor = page.next;
      } while (cursor !== undefined);
      return Promise.resolve(null);
    },
    shows(record) {
      const shown = row.get(short(record));
      if (shown === undefined) return Promise.resolve(undefined);
      const from = text(shown["status_from"]);
      const entry = long(String(shown["iri"]));
      const history = facts.historyOf([entry]).get(entry);
      return Promise.resolve({
        type: long(String(shown["kind"])),
        status: text(shown["status"]),
        criticality: text(shown["criticality"]),
        severity: text(shown["severity"]),
        severityNotRanked: Number(shown["severity_not_ranked"]) === 1,
        abatement: text(shown["abatement"]),
        started: history?.started ?? null,
        written: history?.written ?? null,
        statusFrom: from === null ? null : long(from),
        lead: long(String(shown["lead"])),
        takingAnswer:
          answers.of([String(shown["iri"])]).get(String(shown["iri"]))?.[0] ??
          null,
      });
    },
    current(record) {
      const version = current.get(short(record))?.["version"];
      return Promise.resolve(
        version === undefined ? undefined : long(String(version)),
      );
    },
    counts(judgment) {
      return Promise.resolve(counting.get(short(judgment)) !== undefined);
    },
    counting() {
      return Promise.resolve(
        everyCounting.all().map((row) => long(String(row["iri"]))),
      );
    },
    memberships() {
      return Promise.resolve(
        everyMember
          .all()
          .map(
            (row) =>
              [long(String(row["record"])), String(row["entry"])] as const,
          ),
      );
    },
    subjects(record) {
      return Promise.resolve(
        subjects
          .all(short(record), short(record), short(record))
          .map((row) => long(String(row["subject"]))),
      );
    },
    referenceOf(name) {
      return Promise.resolve(references.of(name));
    },
    lapsed(judgment) {
      return Promise.resolve(lapsed.get(short(judgment)) !== undefined);
    },
    leftOut(record) {
      return Promise.resolve(
        leftOut.all(short(record)).map((each) => {
          const because = text(each["because"]);
          return {
            reason: long(String(each["reason"])),
            because: because === null ? null : long(because),
          };
        }),
      );
    },
    notTaken() {
      return Promise.resolve(index.held.notTaken());
    },
    review() {
      return Promise.resolve(
        new Reads(db).review().map(({ kind, names, answers }) => ({
          kind,
          names: names.map(({ iri }) => iri),
          ...(answers !== undefined && { answers }),
        })),
      );
    },
  };
}
