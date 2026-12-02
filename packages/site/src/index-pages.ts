import { type Term, written } from "@cascade-runtime/runtime";
import { type Html, markup } from "./html.js";
import { countChips, layout, pageHead, question, term } from "./pages.js";
import type { Site } from "./site.js";

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const OA = "http://www.w3.org/ns/oa#";
const RECORDS = "pod/Every record, who said it and how it arrived";
const ENTRIES = "pod/Every entry, by view";
const JUDGED = "judgment/Who judged what";
const COUNTS = "judgment/Whether it counts";
const HIDDEN = "record/Why it is in no view";

/** The page of every record, one row each, with who said it, how it arrived, what others said of it and the entry that shows it. */
export function recordsPage(site: Site): Html {
  const answer = site.question(RECORDS);
  const group = "record";
  const chip = (column: string, label: string, labelColumn?: string): Html =>
    countChips(answer, column, label, labelColumn, {
      group,
      names: site.labels,
    });
  return layout(
    site,
    "Records",
    markup`${pageHead(site, {
      title: "Records",
      sentence: `A record is one thing one source said about ${site.pod.title}, kept with every version of it.`,
      classes: [`${CASCADE}Record`],
      questions: ["record"],
    })}${question(
      site,
      answer,
      false,
      false,
      [
        chip("kind", "Kind"),
        chip("category", "Category"),
        chip("saidBy", "Said by"),
        chip("channel", "Channel"),
      ],
      { group, without: ["import"], links: { arrived: "import" } },
    )}`,
  );
}

/** The page of every judgment, note, question and withdrawal, one row each, with what it is about and whether it counts. */
export function judgmentsPage(site: Site): Html {
  const group = "judgment";
  const answer = site.question(JUDGED);
  const counted = site.question(COUNTS);
  const chip = (
    of: typeof answer,
    column: string,
    label: string,
    labelColumn?: string,
  ): Html =>
    countChips(of, column, label, labelColumn, { group, names: site.labels });
  return layout(
    site,
    "Judgments",
    markup`${pageHead(site, {
      title: "Judgments",
      sentence:
        "A judgment is something someone said about records: that two are the same, that they agree, decline or withdraw, or a note or question.",
      classes: [`${CASCADE}Judgment`, `${OA}Annotation`],
      questions: ["judgment"],
    })}${question(
      site,
      answer,
      false,
      false,
      [
        chip(answer, "verdict", "Verdict"),
        chip(answer, "motivation", "Motivation"),
        chip(answer, "author", "Author"),
      ],
      { group },
    )}${question(
      site,
      counted,
      false,
      false,
      [
        chip(counted, "counts", "Counts"),
        chip(counted, "happened", "Happened"),
      ],
      { group },
    )}`,
  );
}

/** The page of every entry, under the view that shows it, then the records no view shows. */
export function entriesPage(site: Site): Html {
  const answer = site.question(ENTRIES);
  const views = new Map<string, Term>();
  for (const row of answer.rows) {
    const view = row.get("view");
    if (view !== undefined) views.set(written(view), view);
  }
  return layout(
    site,
    "Entries",
    markup`${pageHead(site, {
      title: "Entries",
      sentence:
        "An entry is what an app shows: records joined into one condition, medication or observation, grouped by the view that shows it.",
      classes: [`${CASCADE}View`],
      questions: ["entry"],
    })}${[...views.values()].map((view) => {
      const own = answer.of("view", view);
      return question(
        site,
        own,
        false,
        false,
        [
          countChips(own, "category", "Category", undefined, {
            names: site.labels,
          }),
        ],
        {
          title: term(site, view, own.rows[0]?.get("title")),
          without: ["title"],
        },
      );
    })}${question(site, site.question(HIDDEN), false, false, [], { title: "In no view" })}`,
  );
}
