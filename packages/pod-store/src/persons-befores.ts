import type { Database } from "@cascade-runtime/runtime";
import {
  type BeforeBetweenRecords,
  type CurrentRevisions,
  PUT_IN,
} from "./current.js";

// The Befores by which a person placed the current state of one record before that of another (rule C4).

/** The records whose current states a person's Befores place earlier, and later, than each record's. */
export interface PlacedStates {
  readonly earlier: ReadonlyMap<string, readonly string[]>;
  readonly later: ReadonlyMap<string, readonly string[]>;
}

/** From the records reached, the persons' Befores that place another record's current state before a state of theirs. */
const REACHED_FROM = `reached
  CROSS JOIN revision later ON later.record = reached.record
  CROSS JOIN judgment_member placed ON placed.member = later.iri
  CROSS JOIN persons_judgment judgment ON judgment.iri = placed.judgment AND judgment.verdict = 'cascade:Before'
  CROSS JOIN revision earlier ON earlier.iri = judgment.earlier_member AND earlier.record <> later.record
  CROSS JOIN current ON current.record = earlier.record AND current.version = earlier.version`;

export class PersonsBefores {
  readonly #any;
  readonly #placed;

  constructor(
    db: Database,
    readonly current: CurrentRevisions,
  ) {
    this.#any = db.prepare(
      "SELECT 1 FROM judgment WHERE earlier_member IS NOT NULL LIMIT 1",
    );
    // Every Before that stands between two records, the first still in the state named, that reaches one of the records
    // given, directly or through others.
    this.#placed = db.prepare(
      `WITH RECURSIVE reached (record) AS (
         SELECT value FROM json_each(?)
         UNION
         SELECT earlier.record FROM ${REACHED_FROM})
       SELECT DISTINCT judgment.iri AS judgment, earlier.iri AS earlier, later.iri AS later, earlier.record,
              later.record AS laterRecord, coalesce(judgment.generated_at_instant, '') AS judged,
              ${PUT_IN} AS putIn
       FROM ${REACHED_FROM}`,
    );
  }

  /** Whether the pod holds any. */
  any(): boolean {
    return this.#any.get() !== undefined;
  }

  /** The Befores that order the current states of records, of all those a chain of them leads from to a member given. */
  around(members: readonly { readonly record: string }[]): PlacedStates {
    const placed = { earlier: new Map(), later: new Map() } as {
      [side in keyof PlacedStates]: Map<string, string[]>;
    };
    if (members.length === 0 || !this.any()) return placed;
    const put = (side: Map<string, string[]>, of: string, record: string) => {
      const list = side.get(of);
      if (list === undefined) side.set(of, [record]);
      else list.push(record);
    };
    for (const { record, laterRecord } of this.current.holding(
      this.#placed.all(
        JSON.stringify(members.map(({ record }) => record)),
      ) as unknown as BeforeBetweenRecords[],
    )) {
      put(placed.later, record, laterRecord);
      put(placed.earlier, laterRecord, record);
    }
    return placed;
  }
}
