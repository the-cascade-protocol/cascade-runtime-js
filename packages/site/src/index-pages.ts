import {
  iri,
  literal,
  type Row,
  type Term,
  written,
} from "@cascade-runtime/runtime";
import { Answer } from "./answer.js";
import { type Content, type Html, markup } from "./html.js";
import {
  countChips,
  layout,
  pageHead,
  queryControl,
  rowsTable,
  term,
} from "./pages.js";
import { channelClass, named, plural } from "./pod-front.js";
import type { Site } from "./site.js";
import { when } from "./terms.js";

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const OA = "http://www.w3.org/ns/oa#";
const LIST = "\u001f";
const RECORDS = "pod/Every record, who said it and how it arrived";
const ENTRIES = "pod/Every entry, by view";
const JUDGED = "judgment/Who judged what";
const COUNTS = "judgment/Whether it counts";
const HIDDEN = "record/Why it is in no view";

const val = (row: Row, column: string): string | undefined =>
  row.get(column)?.value;

/** A question's rows in the order they come, those of one value of the column together. */
function groupBy(rows: readonly Row[], column: string): Row[][] {
  const grouped = new Map<string, Row[]>();
  for (const row of rows) {
    const key = val(row, column);
    if (key !== undefined) grouped.set(key, [...(grouped.get(key) ?? []), row]);
  }
  return [...grouped.values()];
}

/** A column's distinct values, each with the label the same row gives it, in the order the rows give them. */
function valuesOf(
  rows: readonly Row[],
  column: string,
  labelColumn = `${column}Label`,
): [Term, string | undefined][] {
  const found = new Map<string, [Term, string | undefined]>();
  for (const row of rows) {
    const value = row.get(column);
    if (value === undefined) continue;
    const key = written(value);
    found.set(key, found.get(key) ?? [value, val(row, labelColumn)]);
  }
  return [...found.values()];
}

/** A list column's values: the question holds them separated by U+001F. */
const listOf = (row: Row | undefined, column: string): string[] =>
  (row === undefined ? undefined : val(row, column))
    ?.split(LIST)
    .filter((one) => one !== "") ?? [];

const datum = (value: Term, inner: Content): Html =>
  markup`<data value="${written(value)}">${inner}</data>`;

/**
 * The chips of one column over a table whose cells hold several values: each value counts once for each row that holds it.
 * `items` is each row's values.
 */
function chipsOf(
  of: Answer,
  name: string,
  label: string,
  items: readonly (readonly [Term, string | undefined])[][],
): Html {
  const rows = items.flatMap((own) =>
    own.map(
      ([value, text]): Row =>
        new Map<string, Term>([
          [name, value],
          ...(text === undefined
            ? []
            : ([[`${name}Label`, literal(text)]] as [string, Term][])),
        ]),
    ),
  );
  return countChips(
    new Answer(of.query, of.lens, [name, `${name}Label`], rows),
    name,
    label,
  );
}

/** A named table of one question: its head, its Query control, the chips above the table, then the table. */
function section(
  site: Site,
  title: Content,
  count: string,
  controls: Content,
  chips: Content,
  table: Content,
): Html {
  return markup`<section class="query">
<div class="head"><h2>${title}</h2> <span class="about">${count}</span>
${controls}</div>
<p class="source pod">From the pod</p>
${chips}${table}</section>
`;
}

function tableOf(
  columns: readonly string[],
  rows: readonly Content[][],
  numeric: readonly string[] = [],
): Html {
  return markup`<div class="answer">
<table>
<thead><tr>${columns.map((column) => markup`<th>${column}</th>`)}</tr></thead>
<tbody>
${rows.map((cells) => markup`<tr>${cells.map((cell, at) => markup`<td${numeric.includes(columns[at] ?? "") && markup` class="num"`} data-label="${columns[at]}">${cell}</td>`)}</tr>\n`)}</tbody>
</table>
</div>
`;
}

const stacked = (items: readonly Content[]): Content =>
  items.map((one) => markup`<div>${one}</div>`);

/** One record's makers: each with its name and, as the pod gives them, its role; a maker the document only names, by its name. */
interface Maker {
  readonly key: Term;
  readonly name: string | undefined;
  readonly who: Term | undefined;
  readonly role: Term | undefined;
}

function makersOf(rows: readonly Row[]): Maker[] {
  const found = new Map<string, Maker>();
  for (const row of rows) {
    const who = row.get("asserter");
    const name = val(row, "asserterName");
    const key = who ?? (name === undefined ? undefined : literal(name));
    if (key === undefined || found.has(written(key))) continue;
    found.set(written(key), { key, name, who, role: row.get("asserterRole") });
  }
  return [...found.values()];
}

/** The page of every record, one row each, with who said it, how it arrived, what others said of it and the entry that shows it. */
export function recordsPage(site: Site): Html {
  const answer = site.question(RECORDS);
  const records = groupBy(answer.rows, "record");
  const firsts = records.map((own) => own[0] as Row);
  const made = records.map((own) => makersOf(own));
  const columns = [
    "Record",
    "Kind",
    "Category",
    "Said by",
    "How they knew",
    "Written down by",
    "Arrived",
    "Channel",
    "Versions",
    "What others said",
    "Entry",
  ];
  const categories = records.map((own) => listOf(own[0], "categories"));
  const shown = columns.filter(
    (column) =>
      column !== "Category" || categories.some((own) => own.length > 0),
  );
  const cells = records.map((own, at): Content[] => {
    const first = firsts[at] as Row;
    const record = first.get("record") as Term;
    const channels = valuesOf(own, "channel", "channel");
    const arrivals = valuesOf(own, "import", "importLabel");
    const byColumn: Record<string, Content> = {
      Record: term(site, record, first.get("recordLabel")),
      Kind:
        first.get("kind") === undefined
          ? ""
          : term(site, first.get("kind") as Term),
      Category: categories[at]?.map(
        (one) => markup`<div>${datum(literal(one), one)}</div>`,
      ),
      "Said by": stacked(
        (made[at] ?? []).map(
          (one) =>
            markup`${
              one.who === undefined
                ? datum(one.key, one.name)
                : term(
                    site,
                    one.who,
                    one.name === undefined ? undefined : literal(one.name),
                  )
            }${one.role !== undefined && markup` <span class="source">${term(site, one.role)}</span>`}`,
        ),
      ),
      "How they knew": stacked(
        valuesOf(own, "asserterBasis").map(([basis]) => term(site, basis)),
      ),
      "Written down by": stacked(
        valuesOf(own, "recorder", "recorderName").map(([who, name]) =>
          term(site, who, name === undefined ? undefined : literal(name)),
        ),
      ),
      Arrived: stacked(
        arrivals.length === 0
          ? [when(val(first, "arrived"))]
          : arrivals.map(([act]) => {
              const page = site.page(act);
              const time = when(val(first, "arrived"));
              return page === undefined
                ? time
                : markup`<a href="${page}">${time}</a>`;
            }),
      ),
      Channel: stacked(
        channels.map(
          ([channel]) =>
            markup`<span class="ch ${channelClass(channel.value)}">${datum(channel, channel.value)}</span>`,
        ),
      ),
      Versions: val(first, "versions"),
      "What others said": stacked(
        listOf(first, "judgments").map((one) => named(site, iri(one))),
      ),
      Entry:
        first.get("entry") === undefined
          ? ""
          : term(site, first.get("entry") as Term, first.get("entryLabel")),
    };
    return shown.map((column) => byColumn[column]);
  });
  const chips = [
    chipsOf(
      answer,
      "kind",
      "Kind",
      firsts.map((first) =>
        first.get("kind") === undefined
          ? []
          : [
              [
                first.get("kind") as Term,
                site.labels.get(val(first, "kind") ?? ""),
              ] as const,
            ],
      ),
    ),
    chipsOf(
      answer,
      "category",
      "Category",
      categories.map((own) => own.map((one) => [literal(one), one] as const)),
    ),
    chipsOf(
      answer,
      "saidBy",
      "Said by",
      made.map((own) => own.map((one) => [one.key, one.name] as const)),
    ),
    chipsOf(
      answer,
      "channel",
      "Channel",
      records.map((own) =>
        valuesOf(own, "channel", "channel").map(
          ([channel]) => [channel, channel.value] as const,
        ),
      ),
    ),
  ];
  return layout(
    site,
    "Records",
    markup`${pageHead(site, {
      title: "Records",
      sentence: `A record is one thing one source said about ${site.pod.title}, kept with every version of it.`,
      classes: [`${CASCADE}Record`],
      questions: ["record"],
    })}${
      records.length === 0
        ? markup`<p class="none">None in this pod.</p>`
        : section(
            site,
            "Every record",
            plural(records.length, "record"),
            queryControl(site, answer),
            chips,
            tableOf(shown, cells, ["Versions"]),
          )
    }`,
  );
}

/** Whether a judgment counts, as the pod says it: what happened to it, else that it counts or does not. */
function standing(
  rows: readonly Row[],
): { text: string; by: [Term, string | undefined] | undefined }[] {
  const happened = rows.filter((row) => row.get("happened") !== undefined);
  if (happened.length > 0)
    return happened.map((row) => ({
      text: val(row, "happened") ?? "",
      by:
        row.get("by") === undefined
          ? undefined
          : [row.get("by") as Term, val(row, "byLabel")],
    }));
  const [own] = rows;
  return own === undefined
    ? []
    : [
        {
          text: val(own, "counts") === "true" ? "Counts" : "Does not count",
          by: undefined,
        },
      ];
}

const WITHDRAWAL = literal("Withdrawal");

/** The page of every judgment, note, question and withdrawal, one row each, with what it is about and whether it counts. */
export function judgmentsPage(site: Site): Html {
  const answer = site.question(JUDGED);
  const counted = site.question(COUNTS);
  const standings = new Map(
    groupBy(counted.rows, "judgment").map((own) => [
      val(own[0] as Row, "judgment"),
      standing(own),
    ]),
  );
  const judgments = groupBy(answer.rows, "judgment");
  const kinds = judgments.map((own): Term | undefined => {
    const first = own[0] as Row;
    return (
      first.get("verdict") ??
      first.get("motivation") ??
      (first.get("retracts") === undefined ? undefined : WITHDRAWAL)
    );
  });
  const columns = [
    "Made",
    "Kind",
    "Said by",
    "Written down by",
    "About",
    "Text",
    "Counts",
  ];
  const cells = judgments.map((own, at): Content[] => {
    const first = own[0] as Row;
    const judgment = first.get("judgment") as Term;
    const page = site.page(judgment);
    const made =
      val(first, "made") !== undefined
        ? when(val(first, "made"))
        : (val(first, "judgmentLabel") ?? site.name(judgment));
    const kind = kinds[at];
    const state = standings.get(judgment.value) ?? [];
    const about = valuesOf(own, "about", "none").map(([thing]) => {
      const row = own.find((one) => one.get("about")?.value === thing.value);
      const label =
        val(row ?? first, "memberLabel") ??
        val(row ?? first, "retractsLabel") ??
        (site.name(thing) === thing.value ? undefined : site.name(thing));
      return term(
        site,
        thing,
        label === undefined ? undefined : literal(label),
      );
    });
    return [
      page === undefined ? made : markup`<a href="${page}">${made}</a>`,
      kind === undefined
        ? ""
        : kind === WITHDRAWAL
          ? datum(kind, "Withdrawal")
          : term(site, kind),
      first.get("author") === undefined
        ? ""
        : markup`${term(site, first.get("author") as Term, first.get("authorLabel"))}${first.get("role") !== undefined && markup` <span class="source">${term(site, first.get("role") as Term)}</span>`}`,
      first.get("recorder") === undefined
        ? ""
        : term(site, first.get("recorder") as Term, first.get("recorderName")),
      stacked(about),
      val(first, "text") ?? val(first, "reason"),
      stacked(
        state.map(
          (one) =>
            markup`${datum(literal(one.text), one.text)}${
              one.by !== undefined &&
              markup` ${term(site, one.by[0], one.by[1] === undefined ? undefined : literal(one.by[1]))}`
            }`,
        ),
      ),
    ];
  });
  const chips = [
    chipsOf(
      answer,
      "kind",
      "Kind",
      kinds.map((kind) =>
        kind === undefined
          ? []
          : [
              [
                kind,
                kind === WITHDRAWAL
                  ? "Withdrawal"
                  : site.labels.get(kind.value),
              ] as const,
            ],
      ),
    ),
    chipsOf(
      answer,
      "saidBy",
      "Said by",
      judgments.map((own) => {
        const first = own[0] as Row;
        const who = first.get("author");
        return who === undefined
          ? []
          : [[who, val(first, "authorLabel")] as const];
      }),
    ),
    chipsOf(
      answer,
      "counts",
      "Counts",
      judgments.map((own) => {
        const first = own[0] as Row;
        return (standings.get(val(first, "judgment")) ?? [])
          .slice(0, 1)
          .map((one) => [literal(one.text), one.text] as const);
      }),
    ),
  ];
  return layout(
    site,
    "Judgments",
    markup`${pageHead(site, {
      title: "Judgments",
      sentence:
        "A judgment is something someone said about records: that two are the same, that they agree, decline or withdraw, or a note or question.",
      classes: [`${CASCADE}Judgment`, `${OA}Annotation`],
      questions: ["judgment"],
    })}${
      judgments.length === 0
        ? markup`<p class="none">None in this pod.</p>`
        : section(
            site,
            "Who judged what",
            plural(judgments.length, "judgment"),
            queryControl(site, answer, counted),
            chips,
            tableOf(columns, cells),
          )
    }`,
  );
}

/** The page of every entry, under the view that shows it, then the records no view shows. */
export function entriesPage(site: Site): Html {
  const answer = site.question(ENTRIES);
  const hidden = site.question(HIDDEN);
  const views = groupBy(answer.rows, "view").map((own) => {
    const view = (own[0] as Row).get("view") as Term;
    const withCategory = own.some(
      (row) => listOf(row, "categories").length > 0,
    );
    const columns = [
      "Entry",
      ...(withCategory ? ["Category"] : []),
      "Status",
      "Date",
      "Records",
      "Said by",
    ];
    const categories = own.map((row) => listOf(row, "categories"));
    const cells = own.map((row, at): Content[] => {
      const byColumn: Record<string, Content> = {
        Entry: term(site, row.get("entry") as Term, row.get("entryLabel")),
        Category: categories[at]?.map(
          (one) => markup`<div>${datum(literal(one), one)}</div>`,
        ),
        Status:
          row.get("status") === undefined
            ? ""
            : term(site, row.get("status") as Term),
        Date: when(val(row, "date")),
        Records: val(row, "records"),
        "Said by": listOf(row, "asserters").join(", "),
      };
      return columns.map((column) => byColumn[column]);
    });
    return section(
      site,
      term(site, view, (own[0] as Row).get("title")),
      plural(own.length, "entry", "entries"),
      queryControl(site, answer.of("view", view)),
      withCategory
        ? chipsOf(
            answer,
            "category",
            "Category",
            categories.map((one) =>
              one.map((each) => [literal(each), each] as const),
            ),
          )
        : "",
      tableOf(columns, cells, ["Records"]),
    );
  });
  return layout(
    site,
    "Entries",
    markup`${pageHead(site, {
      title: "Entries",
      sentence:
        "An entry is what an app shows: records joined into one condition, medication or observation, grouped by the view that shows it.",
      classes: [`${CASCADE}View`],
      questions: ["entry"],
    })}${views}${markup`<section class="query">
<div class="head"><h2>In no view</h2>
${queryControl(site, hidden)}</div>
<p class="source pod">From the pod</p>
${hidden.rows.length === 0 ? markup`<p>None in this pod.</p>` : rowsTable(site, hidden)}</section>
`}`,
  );
}
