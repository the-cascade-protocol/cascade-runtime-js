import type { Row, Term } from "@cascade-runtime/runtime";

export interface ActRow {
  readonly act: Term;
  readonly row: Row;
  readonly saidBy: readonly string[];
  readonly writtenDownBy: readonly string[];
  readonly children: readonly ActRow[];
}

export function historyOf(
  _rows: readonly Row[],
  _filed: ReadonlySet<string>,
): { shown: ActRow[]; folded: ActRow[] } {
  return { shown: [], folded: [] };
}
