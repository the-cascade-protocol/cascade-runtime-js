import { type Term, written } from "@cascade-runtime/runtime";
import type { Answer } from "./answer.js";
import { type Html, markup } from "./html.js";
import { QUERIES_FOLDER } from "./links.js";
import { layout, question } from "./pages.js";
import type { Site } from "./site.js";

const CAME = "entry/Where it came from";
const MADE = "entry/What a person made or agreed to";
const SHOWS = "entry/What it shows";
const REVISIONS = "record/Its revisions, in the order they arrived";
const SAYS = "record/What each version says";
const NAMED = "record/Which judgments name it";
const JUDGED = "judgment/Who judged what";
const COUNTS = "judgment/Whether it counts";
const PROFILE_NAMED = "profile/Which judgments name it";
const WHOSE = "profile/Whose it is counted as";

const capitalised = (text: string): string =>
  `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** What `judgment/Who judged what` is bound to, by `about`, to give what was said of the things: the things, each judgment, note, question or withdrawal about one of them, and each withdrawal of one of those. */
function saidAbout(site: Site, things: readonly Term[]): Term[] {
  const rows = site.question(JUDGED).rows;
  const found = new Map(things.map((thing) => [written(thing), thing]));
  for (let pass = 0; pass < 2; pass++) {
    const wanted = new Set(found.keys());
    for (const row of rows) {
      const [judgment, about] = [row.get("judgment"), row.get("about")];
      if (
        judgment !== undefined &&
        about !== undefined &&
        wanted.has(written(about))
      )
        found.set(written(judgment), judgment);
    }
  }
  return [...found.values()];
}

/** The page's questions in the order it shows them, and the kind it names above its title. */
interface Opening {
  readonly sections: readonly Answer[];
  /** What a note or a question is called, where the page is one. */
  readonly kind?: string;
}

function recordsPage(
  site: Site,
  records: readonly Term[],
  kind: "entry" | "record",
  thing: Term,
): Opening {
  const about = kind === "entry" ? "entry" : "record";
  const judged = site.question(JUDGED).ofAny("about", saidAbout(site, records));
  return {
    sections: [
      site.question(kind === "entry" ? SHOWS : SAYS).of(about, thing, records),
      site.question(CAME).of(about, thing, records),
      site.question(REVISIONS).ofAny("record", records, records),
      site.question(NAMED).ofAny("record", records, records),
      judged,
      site.question(MADE).of(about, thing, records),
    ],
  };
}

function judgmentPage(site: Site, thing: Term): Opening {
  const counts = site.question(COUNTS).of("judgment", thing);
  const responses = site
    .question(JUDGED)
    .rows.filter((row) =>
      ["retracts", "replaces"].some((column) => {
        const value = row.get(column);
        return value !== undefined && written(value) === written(thing);
      }),
    )
    .flatMap((row) => row.get("judgment") ?? []);
  const said = site.question(JUDGED).ofAny("judgment", [thing, ...responses]);
  const motivation = said.rows
    .filter((row) => {
      const judgment = row.get("judgment");
      return judgment !== undefined && written(judgment) === written(thing);
    })
    .map((row) => row.get("motivation")?.value)
    .find((one) => one !== undefined);
  return motivation === undefined
    ? { sections: [said, counts] }
    : {
        kind: capitalised(site.labels.get(motivation) ?? "note"),
        sections: [said],
      };
}

function profilePage(
  site: Site,
  records: readonly Term[],
  thing: Term,
): Opening {
  return {
    sections: [
      site.question(WHOSE).of("profile", thing, records),
      site.question(PROFILE_NAMED).of("profile", thing, records),
      site.question(JUDGED).ofAny("about", saidAbout(site, [thing])),
    ],
  };
}

/** A question's section: its table, or, with no row, one line: its title, "None in this pod", and the question's own page. */
function section(site: Site, answer: Answer, fold = false): Html {
  if (answer.rows.length > 0) return question(site, answer, false, fold);
  const { queries } = site.options;
  const address = site.queryPages.get(answer.query.path);
  const href =
    queries === undefined || address === undefined
      ? undefined
      : `${queries}${address.slice(QUERIES_FOLDER.length)}`;
  const line = markup`<p class="none"><strong>${answer.title}</strong>: None in this pod.${href !== undefined && markup` <a href="${href}">The question</a>`}</p>
`;
  return fold
    ? markup`<details class="fold">
<summary><h2>${answer.title}</h2> <span class="about">0 rows</span></summary>
${line}</details>
`
    : line;
}

/**
 * The page of an entry, a record, a judgment or a patient profile: its name under its kind, the IRI, then one section for
 * each question of its kind with only the rows about it, and, folded shut, every other question of its kind and the files
 * that state it. A section with no row says so, inside its fold where it is one of those.
 */
export function thingPage(site: Site, kind: string, thing: Term): Html {
  const records =
    kind === "record"
      ? [thing]
      : kind === "entry" || kind === "profile"
        ? site.recordsOf(thing, kind)
        : [];
  const { sections, kind: named }: Opening =
    kind === "entry" || kind === "record"
      ? recordsPage(site, records, kind, thing)
      : kind === "judgment"
        ? judgmentPage(site, thing)
        : kind === "profile"
          ? profilePage(site, records, thing)
          : { sections: [] };
  const placed = new Set(sections.map((answer) => answer.query.path));
  const rest = site
    .about(thing, kind)
    .filter(
      (answer) =>
        !placed.has(answer.query.path) &&
        (named === undefined || !answer.query.path.endsWith(`${COUNTS}.rq`)),
    );
  const name = site.name(thing);
  return layout(
    site,
    name,
    markup`<header class="page-head">
<p class="kind">${named ?? capitalised(kind)}</p>
<h1>${name}</h1>
<p class="iri"><code>${thing.value}</code></p>
</header>
${sections.map((answer) => section(site, answer))}${rest.map((answer) => section(site, answer, true))}`,
  );
}
