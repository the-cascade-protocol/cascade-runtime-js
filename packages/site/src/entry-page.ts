import { type Row, type Term, written } from "@cascade-runtime/runtime";
import type { Answer } from "./answer.js";
import { type Html, markup } from "./html.js";
import { layout, question } from "./pages.js";
import type { Site } from "./site.js";

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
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
const SEPARATOR = "\u001F";
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const KIND_PROSE: Readonly<Record<string, string>> = {
  entry:
    "An entry is what an app shows: one allergy, one condition, one vaccination. The build makes it in a view by joining the records judged to be the same thing, and takes each of its values from one of them.",
  record:
    "A record is one thing a source told the pod about, such as one hospital's note of a penicillin allergy. Each time the source sends it, a revision arrives: it carries a version, which is the content, and names the document it was derived from.",
  judgment:
    "A judgment is a decision about records or patient profiles: that two are the same, that they differ, that one is wrong, or whose a profile is. A machine or a person makes it. It is never edited; a later judgment supersedes or retracts it.",
  profile:
    "A patient profile is how one hospital names the person. Each record names a profile as its patient, and an About judgment says whose the profile is. Until one counts, the records naming it stay out of every view.",
};

/** The page's tables, by the part of the page each folds under. */
interface Parts {
  readonly says: readonly Answer[];
  readonly who: readonly Answer[];
  readonly versions: readonly Answer[];
  readonly said: readonly Answer[];
}

const cell = (row: Row, column: string): string | undefined =>
  row.get(column)?.value;

/** The date of an `xsd:dateTime` or `xsd:date` in words, "3 March 2026"; anything else as it is. */
export function day(value: string): string {
  const found = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (found === null) return value;
  const [, year, month, date] = found;
  return `${Number(date)} ${MONTHS[Number(month) - 1] ?? month} ${year}`;
}

/** The words joined as a reader lists them: "A", "A and B", "A, B and C". */
function listed(words: readonly string[]): string {
  if (words.length < 2) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

const capitalised = (text: string): string =>
  `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

const distinct = <T>(values: readonly (T | undefined)[]): T[] => [
  ...new Set(values.filter((one): one is T => one !== undefined)),
];

/**
 * Each agent's name as the page's own rows give it: as the question that names a maker or a recorder names it (the
 * subject is "the patient"), else by its label. A blank node's name is never its identifier, which no two stores agree on.
 */
function namesOf(answers: readonly Answer[]): Map<string, string> {
  const names = new Map<string, string>();
  const name = (row: Row, agent: string, said: string) => {
    const who = row.get(agent);
    const called = row.get(said)?.value;
    if (who !== undefined && called !== undefined && !names.has(written(who)))
      names.set(written(who), called);
  };
  for (const { rows } of answers)
    for (const row of rows) {
      name(row, "asserter", "asserterName");
      name(row, "recorder", "recorderName");
      name(row, "person", "personName");
    }
  for (const { rows } of answers)
    for (const row of rows) {
      name(row, "author", "authorLabel");
      name(row, "subject", "subjectLabel");
    }
  return names;
}

/** What the agent is called on the page: its name, or, with none, words that say the pod names it not. */
const calledIn = (names: ReadonlyMap<string, string>, agent?: Term): string =>
  (agent === undefined ? undefined : names.get(written(agent))) ??
  "someone the pod does not name";

/** What a verdict says of its object, in words. */
function verdictSays(site: Site, verdict: string, object: string): string {
  const some = object !== "it";
  switch (verdict) {
    case `${CASCADE}Same`:
      return some
        ? `judged ${object} the same`
        : "judged it the same as another record";
    case `${CASCADE}Different`:
      return some
        ? `judged ${object} different`
        : "judged it different from another record";
    case `${CASCADE}Agreed`:
      return `agreed with ${object}`;
    case `${CASCADE}Declined`:
      return `declined ${object}`;
    case `${CASCADE}About`:
      return `said who ${object} is about`;
    case `${CASCADE}NotAbout`:
      return `said who ${object} is not about`;
    default:
      return `judged ${object} ${site.labels.get(verdict) ?? verdict.slice(verdict.lastIndexOf("#") + 1)}`;
  }
}

/** One judgment of those a page names, with its rows merged: who made it, what it says and who withdrew it. */
interface Judged {
  readonly judgment: string;
  readonly made?: string;
  readonly verdict?: string;
  readonly author?: Term;
  readonly recorder?: Term;
  readonly retracts?: string;
  readonly retractsLabel?: string;
  readonly members: readonly string[];
}

function judgedOf(rows: readonly Row[]): Judged[] {
  const found = new Map<string, Judged>();
  for (const row of rows) {
    const judgment = row.get("judgment");
    if (judgment === undefined) continue;
    const key = written(judgment);
    const held = found.get(key);
    const member = cell(row, "memberLabel");
    if (held !== undefined) {
      if (member !== undefined && !held.members.includes(member))
        found.set(key, { ...held, members: [...held.members, member] });
      continue;
    }
    const [made, verdict, retracts, retractsLabel] = [
      cell(row, "made"),
      cell(row, "verdict"),
      row.get("retracts"),
      cell(row, "retractsLabel"),
    ];
    const [author, recorder] = [row.get("author"), row.get("recorder")];
    found.set(key, {
      judgment: key,
      ...(made === undefined ? {} : { made }),
      ...(verdict === undefined ? {} : { verdict }),
      ...(author === undefined ? {} : { author }),
      ...(recorder === undefined ? {} : { recorder }),
      ...(retracts === undefined ? {} : { retracts: written(retracts) }),
      ...(retractsLabel === undefined ? {} : { retractsLabel }),
      members: member === undefined ? [] : [member],
    });
  }
  return [...found.values()].sort((a, b) =>
    (a.made ?? "") < (b.made ?? "") ? -1 : (a.made ?? "") > (b.made ?? "") ? 1 : 0,
  );
}

/** ", and Alex wrote it down", where someone other than the one who said it wrote it down. */
function writtenDown(
  names: ReadonlyMap<string, string>,
  author: Term | undefined,
  recorder: Term | undefined,
): string {
  if (recorder === undefined) return "";
  if (author !== undefined && written(author) === written(recorder)) return "";
  return `, and ${calledIn(names, recorder)} wrote it down`;
}

/** The sentences that say what was said of the things a page is about: each judgment's, with any withdrawal of it. */
function judgedSentences(
  site: Site,
  names: ReadonlyMap<string, string>,
  judged: readonly Judged[],
  about: ReadonlySet<string>,
): string[] {
  const withdrawals = new Map<string, Judged[]>();
  for (const one of judged)
    if (one.retracts !== undefined)
      withdrawals.set(one.retracts, [
        ...(withdrawals.get(one.retracts) ?? []),
        one,
      ]);
  const said = judged.flatMap((one) => {
    if (one.verdict === undefined || about.has(one.judgment)) return [];
    const by = capitalised(calledIn(names, one.author));
    const withdrawn = (withdrawals.get(one.judgment) ?? []).map(
      (back) =>
        `, and ${back.author !== undefined && one.author !== undefined && written(back.author) === written(one.author) ? "" : `${calledIn(names, back.author)} `}withdrew it${back.made === undefined ? "" : ` on ${day(back.made)}`}`,
    );
    return [
      `${by} ${verdictSays(site, one.verdict, "it")}${one.made === undefined ? "" : ` on ${day(one.made)}`}${writtenDown(names, one.author, one.recorder)}${withdrawn.join("")}.`,
    ];
  });
  const counted = new Map<string, number>();
  for (const sentence of said)
    counted.set(sentence, (counted.get(sentence) ?? 0) + 1);
  return [...counted].map(([sentence, times]) =>
    times === 1 ? sentence : `${sentence.slice(0, -1)}, ${times} times.`,
  );
}

/** Who said a record, as `entry/Where it came from` gives it or, with no row there, the record's revisions. */
interface Claim {
  readonly tellers: readonly string[];
  readonly bases: readonly string[];
  readonly recorders: readonly string[];
  readonly hospitals: readonly string[];
  readonly imports: readonly string[];
}

/** Each claim of the records, with how many records make it and when each arrived. */
function claimsOf(
  site: Site,
  names: ReadonlyMap<string, string>,
  records: readonly Term[],
  came: Answer,
  revisions: Answer,
): { claim: Claim; count: number; on: string[] }[] {
  const found = new Map<string, { claim: Claim; count: number; on: string[] }>();
  for (const record of records) {
    const key = written(record);
    const of = (answer: Answer) =>
      answer.rows.filter((row) => {
        const value = row.get("record");
        return value !== undefined && written(value) === key;
      });
    const told = of(came);
    const revised = of(revisions);
    const current = revised.filter((row) => cell(row, "current") === "true");
    if (told.length === 0 && revised.length === 0) continue;
    const source = told.length > 0 ? told : current.length > 0 ? current : revised;
    const claim: Claim = {
      tellers: distinct(
        told.map((row) => {
          const asserter = row.get("asserter");
          if (asserter === undefined) return undefined;
          const version = cell(row, "asserterVersion");
          return `${calledIn(names, asserter)}${version === undefined ? "" : ` (version ${version})`}`;
        }),
      ),
      bases: distinct(
        told.map((row) => {
          const basis = cell(row, "asserterBasis");
          return basis === undefined
            ? undefined
            : (site.labels.get(basis) ?? basis);
        }),
      ),
      recorders: distinct(
        told.map((row) => {
          const recorder = row.get("recorder");
          return recorder === undefined ? undefined : calledIn(names, recorder);
        }),
      ),
      hospitals: distinct(source.map((row) => cell(row, "hospital"))),
      imports: distinct(source.map((row) => cell(row, "importLabel"))),
    };
    const on = distinct(source.map((row) => cell(row, "arrived"))).sort()[0];
    const id = JSON.stringify(claim);
    const held = found.get(id) ?? { claim, count: 0, on: [] };
    found.set(id, {
      claim,
      count: held.count + 1,
      on: distinct([...held.on, on]).sort(),
    });
  }
  return [...found.values()];
}

/**
 * A claim in a sentence: "Sally said it on 2 January 2026, and Sally wrote it down." of one record, and of several
 * records, "Larkspur Valley Health said 2, in documents that arrived on …".
 */
function claimSentence(
  { claim, count, on }: { claim: Claim; count: number; on: string[] },
  alone: boolean,
): string {
  const object = alone ? "it" : count === 1 ? "one" : String(count);
  const them = alone || count === 1 ? "it" : "them";
  const dated = on.length === 0 ? "" : ` on ${listed(on.map(day))}`;
  const how =
    claim.imports.length === 0 ? "" : ` (${listed(claim.imports)})`;
  if (claim.tellers.length > 0)
    return `${capitalised(listed(claim.tellers))} said ${object}${dated}${claim.bases.length === 0 ? "" : ` (${listed(claim.bases)})`}${claim.recorders.length === 0 ? "" : `, and ${listed(claim.recorders)} wrote ${them} down`}.`;
  if (claim.hospitals.length > 0)
    return `${capitalised(listed(claim.hospitals))} said ${object}, in ${them === "it" ? "a document that" : "documents that"} arrived${dated}${how}.`;
  return `${capitalised(object)} arrived${dated}${how}, and the pod names no one who said ${them}.`;
}

/** Each withdrawal of the records, from `entry/What a person made or agreed to`'s withdrawn column: "Sally withdrew it on 6 January 2026." */
function withdrawalSentences(made: Answer, alone: boolean): string[] {
  const said = new Map<string, number>();
  for (const withdrawn of distinct(
    made.rows.flatMap((row) => {
      const record = row.get("record");
      const value = cell(row, "withdrawn");
      return record === undefined || value === undefined || value === ""
        ? []
        : value.split(SEPARATOR).map((one) => `${written(record)} ${one}`);
    }),
  )) {
    const found = /^\S+ withdrawn by (.+?)(?: at (\S+))?$/.exec(withdrawn);
    if (found === null) continue;
    const [, who = "", at] = found;
    const sentence = `${capitalised(who)} withdrew ${alone ? "it" : "@"}${at === undefined ? "" : ` on ${day(at)}`}.`;
    said.set(sentence, (said.get(sentence) ?? 0) + 1);
  }
  return [...said].map(([sentence, times]) =>
    sentence.replace("@", times === 1 ? "one" : String(times)),
  );
}

/** How many versions the records have, where any has more than one: "It has 2 versions; the latest arrived on …". */
function versionSentence(revisions: Answer, records: number): string[] {
  const fresh = revisions.rows.filter(
    (row) => cell(row, "change") === "a new version",
  );
  const versions = distinct(fresh.map((row) => cell(row, "version"))).length;
  if (versions <= records) return [];
  const latest = distinct(fresh.map((row) => cell(row, "arrived")))
    .sort()
    .at(-1);
  return [
    `${records === 1 ? "It has" : "Its records have"} ${versions} versions${latest === undefined ? "" : `; the latest arrived on ${day(latest)}`}.`,
  ];
}

/** The judgments that name the things, and each withdrawal of one of them or of a thing. */
function judgmentsAbout(
  site: Site,
  named: Answer,
  things: readonly Term[],
): Term[] {
  const about = new Set(things.map(written));
  const found = new Map<string, Term>();
  for (const row of named.rows) {
    const judgment = row.get("judgment");
    if (judgment !== undefined) found.set(written(judgment), judgment);
  }
  for (const row of site.question(JUDGED).rows) {
    const [judgment, retracts] = [row.get("judgment"), row.get("retracts")];
    if (
      judgment !== undefined &&
      retracts !== undefined &&
      (found.has(written(retracts)) || about.has(written(retracts)))
    )
      found.set(written(judgment), judgment);
  }
  return [...found.values()];
}

/** The answer of the kind's own question at the path, among those `Site.about` gives the thing. */
function own(answers: readonly Answer[], name: string): Answer[] {
  return answers.filter((answer) => answer.question === name);
}

/** The opening sentence of the page of an entry or a record, and its tables by part. */
function recordsPage(
  site: Site,
  answers: readonly Answer[],
  records: readonly Term[],
  kind: "entry" | "record",
  thing: Term,
): { sentence: string; parts: Parts } {
  const came =
    kind === "entry"
      ? own(answers, CAME)
      : [site.question(CAME).of("record", thing, records)];
  const made =
    kind === "entry"
      ? own(answers, MADE)
      : [site.question(MADE).of("record", thing, records)];
  const revisions =
    kind === "record"
      ? own(answers, REVISIONS)
      : [site.question(REVISIONS).ofAny("record", records, records)];
  const named =
    kind === "record"
      ? own(answers, NAMED)
      : [site.question(NAMED).ofAny("record", records, records)];
  const [firstNamed] = named;
  const judged =
    firstNamed === undefined
      ? []
      : [
          site
            .question(JUDGED)
            .ofAny("judgment", judgmentsAbout(site, firstNamed, records)),
        ];
  const names = namesOf([...came, ...made, ...judged]);
  const [cameFrom, revised, made0] = [came[0], revisions[0], made[0]];
  const alone = records.length === 1;
  const claims =
    cameFrom === undefined || revised === undefined
      ? []
      : claimsOf(site, names, records, cameFrom, revised);
  const sentences = [
    ...(claims.length === 0
      ? records.length === 0
        ? []
        : [
            `It is made of ${records.some(({ termType }) => termType === "BlankNode") ? `${records.length} things` : listed(records.map((one) => site.label(one)))}.`,
          ]
      : alone
        ? []
        : [`It joins ${records.length} records.`]),
    ...claims.map((claim) => claimSentence(claim, alone)),
    ...(revised === undefined ? [] : versionSentence(revised, records.length)),
    ...judgedSentences(
      site,
      names,
      judgedOf(judged.flatMap(({ rows }) => rows)),
      new Set(),
    ),
    ...(made0 === undefined ? [] : withdrawalSentences(made0, alone)),
  ];
  return {
    sentence: sentences.join(" "),
    parts: {
      says: own(answers, kind === "entry" ? SHOWS : SAYS),
      who: came,
      versions: revisions,
      said: [...named, ...judged, ...made],
    },
  };
}

/** The opening sentence of a judgment's page, and its tables by part. */
function judgmentPage(
  site: Site,
  answers: readonly Answer[],
  thing: Term,
): { sentence: string; parts: Parts } {
  const said = own(answers, JUDGED);
  const responses = site
    .question(JUDGED)
    .rows.filter((row) =>
      ["retracts", "replaces"].some((column) => {
        const value = row.get(column);
        return value !== undefined && written(value) === written(thing);
      }),
    )
    .flatMap((row) => row.get("judgment") ?? []);
  const answered =
    responses.length === 0
      ? []
      : [site.question(JUDGED).ofAny("judgment", responses)];
  const names = namesOf([...said, ...answered]);
  const [one] = judgedOf(said.flatMap(({ rows }) => rows));
  const sentences: string[] = [];
  if (one !== undefined) {
    const by = capitalised(calledIn(names, one.author));
    const object =
      one.members.length === 0
        ? "it"
        : one.members.length > 3
          ? `${one.members.length} things`
          : listed(one.members);
    const what =
      one.verdict !== undefined
        ? verdictSays(site, one.verdict, object)
        : one.retracts !== undefined
          ? `withdrew ${one.retractsLabel ?? "something said before"}`
          : "wrote a note";
    sentences.push(
      `${by} ${what}${one.made === undefined ? "" : ` on ${day(one.made)}`}${writtenDown(names, one.author, one.recorder)}.`,
    );
  }
  for (const response of judgedOf(answered.flatMap(({ rows }) => rows))) {
    const by = capitalised(calledIn(names, response.author));
    const when =
      response.made === undefined ? "" : ` on ${day(response.made)}`;
    sentences.push(
      response.retracts === written(thing)
        ? `${by} withdrew it${when}.`
        : `${by} replaced it${when}.`,
    );
  }
  const counts = own(answers, COUNTS)[0]?.rows.find(
    (row) => row.get("counts") !== undefined,
  );
  if (counts !== undefined)
    sentences.push(
      cell(counts, "counts") === "true"
        ? `It counts under the ${site.options.lens} lens.`
        : `It does not count under the ${site.options.lens} lens.`,
    );
  return {
    sentence: sentences.join(" "),
    parts: {
      says: said,
      who: [],
      versions: [],
      said: [...own(answers, COUNTS), ...answered],
    },
  };
}

/** The opening sentence of a patient profile's page, and its tables by part. */
function profilePage(
  site: Site,
  answers: readonly Answer[],
  records: readonly Term[],
  thing: Term,
): { sentence: string; parts: Parts } {
  const named = own(answers, PROFILE_NAMED);
  const [firstNamed] = named;
  const judged =
    firstNamed === undefined
      ? []
      : [
          site
            .question(JUDGED)
            .ofAny("judgment", judgmentsAbout(site, firstNamed, [thing])),
        ];
  const whose = own(answers, WHOSE);
  const names = namesOf([...judged, ...whose]);
  const hospitals = distinct(
    whose.flatMap(({ rows }) => rows.map((row) => cell(row, "hospital"))),
  );
  const counted = distinct(
    whose.flatMap(({ rows }) =>
      rows
        .filter((row) => cell(row, "counts") === "true")
        .map((row) => calledIn(names, row.get("subject"))),
    ),
  );
  const sentences = [
    `${records.length === 1 ? "One record names" : `${records.length} records name`} it as their patient${hospitals.length === 0 ? "" : `, from ${listed(hospitals)}`}.`,
    ...judgedSentences(
      site,
      names,
      judgedOf(judged.flatMap(({ rows }) => rows)),
      new Set(),
    ),
    counted.length === 0
      ? "No About judgment that counts says whose it is."
      : `It is counted as ${listed(counted)}'s.`,
  ];
  return {
    sentence: sentences.join(" "),
    parts: { says: whose, who: [], versions: [], said: [...named, ...judged] },
  };
}

/** A part of the page, folded: its title, how many tables, and the tables. */
function part(
  site: Site,
  title: string,
  answers: readonly Answer[],
  open: boolean,
  before?: Html,
): Html | false {
  if (answers.length === 0 && before === undefined) return false;
  return markup`
<details class="group"${open && " open"}>
<summary>${title} <span class="about">${answers.length} ${answers.length === 1 ? "table" : "tables"}</span></summary>
${before}${answers.map((answer) => question(site, answer))}</details>`;
}

/**
 * The page of an entry, a record, a judgment or a patient profile: a sentence written from its own rows that says what
 * it is and who said it, then its tables folded under what it says, who said it, its versions and what was said about
 * it, and last, folded shut, every other question of its kind and the files that state it.
 */
export function thingPage(site: Site, kind: string, thing: Term): Html {
  const name = site.name(thing);
  const answers = site.about(thing, kind);
  const records =
    kind === "record"
      ? [thing]
      : kind === "entry" || kind === "profile"
        ? site.recordsOf(thing, kind)
        : [];
  const { sentence, parts } =
    kind === "entry" || kind === "record"
      ? recordsPage(site, answers, records, kind, thing)
      : kind === "judgment"
        ? judgmentPage(site, answers, thing)
        : kind === "profile"
          ? profilePage(site, answers, records, thing)
          : {
              sentence: "",
              parts: { says: [], who: [], versions: [], said: [] },
            };
  const placed = new Set(
    [...parts.says, ...parts.who, ...parts.versions, ...parts.said].map(
      (answer) => answer.query.path,
    ),
  );
  const rest = answers.filter((answer) => !placed.has(answer.query.path));
  const linked = records.flatMap((record) => {
    const page = site.page(record);
    return page === undefined || kind === "record"
      ? []
      : [markup`<a href="${page}">${site.label(record)}</a>`];
  });
  const members =
    linked.length > 0
      ? markup`<p>${kind === "profile" ? "The records that name it" : "Its members"}: ${linked.map((link, at) => markup`${at === 0 ? "" : "; "}${link}`)}.</p>\n`
      : undefined;
  const prose = KIND_PROSE[kind];
  return layout(
    site,
    name,
    markup`<p class="kind">${capitalised(kind)}</p>
<h1>${name}</h1>
${sentence !== "" && markup`<p class="lede">${sentence}</p>\n`}<p class="iri"><code>${thing.value}</code></p>
${prose !== undefined && markup`<p class="prose">${prose} Each table below is one question of the vocabulary with only the rows about this ${kind}: open <em>Query</em> under it to read and run it.</p>\n`}${[
      part(site, "What it says", parts.says, true),
      part(site, "Who said it", parts.who, true),
      part(site, "Versions", parts.versions, true),
      part(site, "What was said about it", parts.said, true),
      part(site, "Where it is in the pod", rest, false, members),
    ]}`,
  );
}

