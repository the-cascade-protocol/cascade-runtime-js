import type {
  Files,
  Layout,
  StoreRuleList,
  StoreTables,
} from "@cascade-runtime/runtime";
import { PodMatcher } from "./matcher.js";
import { takeTables } from "./tables.js";
import { KINDS, Reads } from "./reads.js";
import { PodIndex } from "./pod-index.js";
import type { PodStore } from "./index.js";
import { long, short } from "./terms.js";

/** What the conformance command reads of a replayed pod's entries, answered by the store (#1124). */
export interface EntriesRead {
  /** Each entry of the kind, named as the API names kinds (`allergy`), as its members' IRIs. */
  of(kind: string): Promise<readonly (readonly string[])[]>;
  /** The entry holding the record, or undefined when none does. */
  holding(record: string): Promise<string | undefined>;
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
): Promise<EntriesRead> {
  const index = new PodIndex(newStore(), pod, address);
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
  const ofKind = db.prepare(
    `SELECT member.entry, member.record FROM entry_member member
     JOIN record ON record.iri = member.record WHERE record.kind = ? ORDER BY member.entry, member.record`,
  );
  const holding = db.prepare("SELECT entry FROM entry_member WHERE record = ?");
  const profiles = (): string[] =>
    (new Reads(db).subject()?.profiles ?? [])
      .filter((profile) => profile.counted)
      .map((profile) => profile.id);
  return {
    of(kind) {
      if (kind === "patient-profile") {
        const counted = profiles();
        return Promise.resolve(counted.length === 0 ? [] : [counted]);
      }
      const found = new Map<string, string[]>();
      for (const row of ofKind.all(CLASSES.get(kind) ?? kind)) {
        const entry = String(row["entry"]);
        found.set(entry, [
          ...(found.get(entry) ?? []),
          long(String(row["record"])),
        ]);
      }
      return Promise.resolve([...found.values()]);
    },
    holding(record) {
      if (profiles().includes(record)) return Promise.resolve("subject");
      const entry = holding.get(short(record))?.["entry"];
      return Promise.resolve(entry === undefined ? undefined : String(entry));
    },
  };
}
