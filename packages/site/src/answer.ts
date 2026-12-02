import type { Row, Term, VocabularyQuery } from "@cascade-runtime/runtime";
import { boundTo, prose, QUESTIONS, written } from "@cascade-runtime/runtime";

/** A query's text less its leading comment block, which a page prints as prose, and the blank lines after it. */
export const withoutComment = (text: string): string =>
  text.replace(/^(?:#[^\n]*\r?\n)+\s*/, "");

/** A `.sql`'s text less its leading comment block, a line that opens a part kept. */
export const withoutSqlComment = (text: string): string =>
  text.replace(/^(?:--(?!\s*part:)[^\n]*\r?\n)+\s*/, "");

/** A `.sql`'s text with its comments and its quoted strings blanked, so a word in one is not read as SQL. */
const sqlCode = (text: string): string =>
  text.replace(/'(?:[^']|'')*'|--[^\n]*/g, " ");

/**
 * A query of the vocabulary with its prose and, for a question, its name, the lens it was asked under and its answer:
 * all its rows, or those whose column `about` is one of `things`.
 */
export class Answer {
  readonly prose: string;
  readonly title: string;

  constructor(
    readonly query: VocabularyQuery,
    readonly lens: string,
    readonly columns: readonly string[] = [],
    readonly rows: readonly Row[] = [],
    readonly about?: string,
    readonly things: readonly Term[] = [],
    /** The records its `.sql` is asked of in `asked`, where it reads `asked`: none asks it of the whole pod. */
    readonly records: readonly Term[] = [],
    /** What its `.sql` gives those records' rows from every one of, where it is not only the thing's: an import, for the records an import brought. */
    readonly across?: string,
  ) {
    this.prose = prose(query.text);
    this.title =
      query.path.split("/").at(-1)?.replace(/\.rq$/, "") ?? query.path;
  }

  /** The question's name, its path under `questions/` less `.rq`, or undefined for a query that is no question. */
  get question(): string | undefined {
    return this.query.path.startsWith(QUESTIONS)
      ? this.query.path.slice(QUESTIONS.length, -3)
      : undefined;
  }

  /** The columns a reader sees: each label folded into the column it labels, and the one the rows are about left out. */
  get shown(): string[] {
    return this.columns.filter(
      (column) =>
        column !== this.about &&
        !(
          column.endsWith("Label") &&
          this.columns.includes(column.slice(0, -"Label".length))
        ),
    );
  }

  /** The query less its comment, bound by a `VALUES` line to the things its rows are about: run, it gives these rows. */
  get sparql(): string {
    const text = withoutComment(this.query.text);
    return this.about === undefined || this.things.length === 0
      ? text
      : boundTo(text, this.about, this.things.map(written));
  }

  /** Whether its `.sql` reads the `asked` table; one that does not runs whole. */
  get readsAsked(): boolean {
    return /\basked\b/.test(sqlCode(this.query.sql ?? ""));
  }

  /** The named parameters its `.sql` takes, as written, in the order they first appear. */
  get parameters(): string[] {
    return [
      ...new Set(
        sqlCode(this.query.sql ?? "").match(/(?<![\w:]):[A-Za-z_]\w*/g) ?? [],
      ),
    ];
  }

  /** Itself less each named column, and the label that names it, that every row leaves empty. */
  withoutEmpty(...named: readonly string[]): Answer {
    const empty = new Set(
      named.filter((column) =>
        this.rows.every((row) => row.get(column) === undefined),
      ),
    );
    return new Answer(
      this.query,
      this.lens,
      this.columns.filter(
        (column) =>
          !empty.has(column) && !empty.has(column.replace(/Label$/, "")),
      ),
      this.rows,
      this.about,
      this.things,
      this.records,
      this.across,
    );
  }

  /** Its rows whose column is the thing, the records its `.sql` would be asked of beside them. */
  of(
    column: string,
    thing: Term,
    records: readonly Term[] = [],
    across?: string,
  ): Answer {
    return this.ofAny(column, [thing], records, across);
  }

  /** Its rows whose column is one of the things, the records its `.sql` would be asked of beside them. */
  ofAny(
    column: string,
    things: readonly Term[],
    records: readonly Term[] = [],
    across?: string,
  ): Answer {
    const wanted = new Set(things.map(written));
    return new Answer(
      this.query,
      this.lens,
      this.columns,
      this.rows.filter((row) => {
        const value = row.get(column);
        return value !== undefined && wanted.has(written(value));
      }),
      column,
      things,
      records,
      across,
    );
  }
}
