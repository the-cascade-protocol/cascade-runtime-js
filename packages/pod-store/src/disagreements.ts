import type { Database } from "@cascade-runtime/runtime";

/** A record of an entry and the one it stands beside that states what the entry's status does not. */
export interface Disagreement {
  readonly entry: string;
  readonly word: string;
  readonly record: string;
  readonly other: string;
}

export class Disagreements {
  constructor(private readonly db: Database) {}
  all(): Disagreement[] {
    return this.db.prepare("SELECT 1 WHERE 0").all().map(() => ({}) as never);
  }
}
