import type { CorePod } from "./core-pod.js";
import { stateNodeName } from "./names.js";
import { counted } from "./probe.js";
import { iri, RDF, type Term, type Triple, written } from "./rdf.js";
import type { ShapeResult, Shapes } from "./shapes.js";

/** What the pod's files state of some subjects (`HeldState.statedOf`). */
interface StatedOf {
  statedOf(subjects: readonly string[]): Promise<readonly Triple[]>;
}

/**
 * What the pod's files state of some subjects, each subject asked of the store once for a filing: the checks of a
 * judgment ask about its name, its members, its authors and what it replaces, and `prefetch` reads them all in one query
 * for the ones that follow. What a filing asks about is read before it writes anything, so it is as the pod holds it.
 */
export interface StatedOnce extends StatedOf {
  prefetch(subjects: readonly string[]): Promise<void>;
}

/** `read`, with each subject's statements kept once they are asked. */
export function statedOnce(read: StatedOf): StatedOnce {
  if ("prefetch" in read) return read as StatedOnce;
  const known = new Map<string, Triple[]>();
  const prefetch = async (subjects: readonly string[]): Promise<void> => {
    const missing = [...new Set(subjects)].filter(
      (subject) => !known.has(subject),
    );
    if (missing.length === 0) return;
    const found = await read.statedOf(missing);
    for (const subject of missing) known.set(subject, []);
    for (const triple of found) known.get(triple[0].value)?.push(triple);
  };
  return {
    prefetch,
    statedOf: async (subjects) => {
      await prefetch(subjects);
      return [...new Set(subjects)].flatMap((each) => known.get(each) ?? []);
    },
  };
}

/** What `judgmentFiled` asks the pod about the judgment, note or retraction `triples` state: its name, and what it names or replaces, and its authors. */
export function judgmentAbout(triples: readonly Triple[]): string[] {
  const named = new Set<string>();
  const [judgment] = triples.flatMap(([s, p, o]) =>
    [`${RDF}type`].includes(p.value) &&
    [`${CASCADE}Judgment`, `${OA}Annotation`].includes(o.value)
      ? [s.value]
      : [],
  );
  for (const [s, p, o] of triples) {
    if (
      p.value === `${PROV}invalidated` ||
      (s.value === judgment &&
        [`${PROV}hadMember`, `${PROV}wasAttributedTo`, DCT_REPLACES].includes(
          p.value,
        ))
    )
      if (o.termType === "NamedNode") named.add(o.value);
    if (p.value === `${PROV}invalidated` || s.value === judgment)
      if (s.termType === "NamedNode") named.add(s.value);
  }
  return [...named];
}

/** The statements the pod's files make of the subjects, by subject. */
async function statedBy(
  stated: StatedOf,
  subjects: readonly string[],
): Promise<(subject: string) => readonly Triple[]> {
  const by = new Map<string, Triple[]>();
  for (const triple of await stated.statedOf(subjects)) {
    const each = by.get(triple[0].value) ?? [];
    each.push(triple);
    by.set(triple[0].value, each);
  }
  return (subject) => by.get(subject) ?? [];
}

/** Whether the statements say their subject is of the class. */
const typed = (triples: readonly Triple[], type: string): boolean =>
  triples.some(([, p, o]) => p.value === `${RDF}type` && o.value === type);

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const PROV = "http://www.w3.org/ns/prov#";
const OA = "http://www.w3.org/ns/oa#";
/** What the store names an entry with, the start of every entry's IRI; no judgment, note or retraction is of one. */
const ENTRY = "urn:cascade:entry:";
const DCT_REPLACES = "http://purl.org/dc/terms/replaces";
/** The verdicts that say something of their members' versions, which name the document each member was shown from. */
const SEEN = new Set(
  ["Same", "Different", "Separate", "Erroneous", "Acknowledged"].map(
    (v) => CASCADE + v,
  ),
);

/** Whether the verdict says something of its members' versions. */
function sawVersions(verdict: string): boolean {
  return SEEN.has(verdict);
}

/**
 * Why a person's judgment or retraction, `subject` in `triples`, is refused for replacing (`dct:replaces`) or retracting
 * (`prov:invalidated`) a matcher's judgment, one that carries `cascade:matcherRule` whatever its agent is typed: it says
 * which, and what to file instead (N16). Nothing when it touches none. The matcher's judgment is in the pod, or among
 * the names in `arriving`, not in `triples`.
 */
export async function matcherJudgmentTouched(
  read: StatedOf,
  triples: readonly Triple[],
  subject: string,
  arriving: ReadonlySet<string> = new Set(),
): Promise<string | undefined> {
  const targets = triples.flatMap(([s, p, o]) =>
    s.value === subject &&
    (p.value === DCT_REPLACES || p.value === `${PROV}invalidated`) &&
    o.termType === "NamedNode"
      ? [{ target: o.value, retracts: p.value !== DCT_REPLACES }]
      : [],
  );
  if (targets.length === 0) return undefined;
  const matcher = new Set([
    ...arriving,
    ...(await read.statedOf(targets.map(({ target }) => target))).flatMap(
      ([s, p]) => (p.value === `${CASCADE}matcherRule` ? [s.value] : []),
    ),
  ]);
  const touched = targets.find(({ target }) => matcher.has(target));
  return touched === undefined
    ? undefined
    : `${touched.target} is a matcher's judgment: a person ${touched.retracts ? "retracts" : "replaces"} no matcher's judgment, and files a Same or a Different over its members instead`;
}

/** The kinds whose warning is about a pair, so that an Acknowledged of one names exactly that pair's two records. */
const PAIR_KINDS: ReadonlySet<string> = new Set(
  [
    "MatcherJudgmentsNoLongerReached",
    "DifferentResultValuesAtOneInstant",
    "DifferentResultUnitsAtOneInstant",
  ].map((kind) => CASCADE + kind),
);

/**
 * Why a judgment may not name `members`, the first of them the pod's files hold as a finding for review, whose name the
 * pod derives from its triples, and, for an Acknowledged (`acknowledged`), as a version, a revision, a judgment or a
 * matcher judgment assertion, which an answer is not about. Nothing when it names none.
 */
async function memberRefused(
  stated: StatedOf,
  members: readonly string[],
  acknowledged: boolean,
): Promise<string | undefined> {
  if (members.length === 0) return undefined;
  const of = await statedBy(stated, members);
  const is = (member: string, variable: string): boolean => {
    const triples = of(member);
    switch (variable) {
      case "finding":
        return typed(triples, `${CASCADE}FindingForReview`);
      case "version":
        return triples.some(([, p]) => p.value === `${PROV}specializationOf`);
      case "revision":
        return typed(triples, `${CASCADE}Revision`);
      case "judgment":
        return typed(triples, `${CASCADE}Judgment`);
      default:
        return typed(triples, `${CASCADE}MatcherJudgmentAssertion`);
    }
  };
  for (const member of members) {
    if (is(member, "finding"))
      return `${member} is a finding for review: a judgment never names one, whose name the pod derives, and names what it is about instead`;
    if (acknowledged)
      for (const [kept, what] of [
        ["version", "a version"],
        ["revision", "a revision"],
        ["judgment", "a judgment"],
        ["assertion", "a matcher judgment assertion"],
      ] as const)
        if (is(member, kept))
          return `${member} is ${what}: an Acknowledged names records or documents, never ${what}`;
  }
  return undefined;
}

/** The classes of an act, which no judgment names as a member: PROV-O takes no activity as one (N16). */
const ACTS = [
  `${PROV}Activity`,
  `${CASCADE}DocumentImport`,
  `${CASCADE}HandEntrySession`,
  `${CASCADE}MatcherRun`,
];

/**
 * Why a judgment may not name `members` (N16): a revision, whose name holds its import's random name, or an act, an
 * import or an entry session among them, whose name changes in a rebuild and which PROV-O takes as no member. Nothing
 * when it names none.
 */
async function revisionOrActRefused(
  stated: StatedOf,
  members: readonly string[],
): Promise<string | undefined> {
  if (members.length === 0) return undefined;
  const of = await statedBy(stated, members);
  for (const member of members) {
    const triples = of(member);
    if (typed(triples, `${CASCADE}Revision`))
      return `${member} is a revision: a person's judgment names a record, a kept document or a state, never a revision, whose name changes in a rebuild`;
    if (ACTS.some((act) => typed(triples, act)))
      return `${member} is an act: a person's judgment names the documents an import kept, never the import or another act, whose name changes in a rebuild; an entry session is named by cascade:judgedEntrySession`;
  }
  return undefined;
}

const JUDGED_ENTRY_SESSION = `${CASCADE}judgedEntrySession`;

/**
 * Why the entry session a judgment names (cascade:judgedEntrySession, C7, A19) is refused: one named by other than a
 * ClockDiscounted or an Acknowledged of cascade:ClockBehind, more than one, one that is no entry session, or one named
 * beside a member. Nothing when it names none, or one as the rules take it.
 */
async function sessionRefused(
  stated: StatedOf,
  sessions: readonly Triple[2][],
  verdicts: readonly string[],
  kinds: readonly string[],
  members: readonly string[],
): Promise<string | undefined> {
  if (sessions.length === 0) return undefined;
  const takes =
    verdicts.includes(`${CASCADE}ClockDiscounted`) ||
    (verdicts.includes(`${CASCADE}Acknowledged`) &&
      kinds.includes(`${CASCADE}ClockBehind`));
  if (!takes)
    return `only a ClockDiscounted, or an Acknowledged of cascade:ClockBehind, names an entry session (cascade:judgedEntrySession)`;
  const [session] = sessions;
  if (sessions.length !== 1 || session?.termType !== "NamedNode")
    return `a judgment names one entry session (cascade:judgedEntrySession): it names ${sessions.map(written).join(", ")}`;
  if (members.length > 0)
    return `a judgment that names an entry session (cascade:judgedEntrySession) names no member: it names ${members.join(", ")}`;
  const of = await statedBy(stated, [session.value]);
  if (!typed(of(session.value), `${CASCADE}HandEntrySession`))
    return `${session.value} is no entry session (cascade:HandEntrySession): cascade:judgedEntrySession names one`;
  return undefined;
}

/** The links a judgment names its states by (N16), the one an Erroneous takes and the two a Before takes. */
const JUDGED_STATE = `${CASCADE}judgedState`;
const EARLIER_STATE = `${CASCADE}earlierState`;
const LATER_STATE = `${CASCADE}laterState`;
const STATE_OF_RECORD = `${CASCADE}stateOfRecord`;
const STATE_IN_DOCUMENT = `${CASCADE}stateInDocument`;
const STATES_VERSION = `${CASCADE}statesVersion`;

/**
 * Why the states the judgment `judgment` names are refused (C2, C3, N16, D4, D4b): a state that is not one record and
 * one document; whose record is not among the members, or is a revision; whose document states no version of its record
 * (cascade:statesVersion, A11), so gave it no state; a Before that names other than one earlier and one later state, one
 * state as both, or members other than its states' records. Nothing when they are as the rules take them.
 */
async function statesRefused(
  stated: StatedOf,
  triples: readonly Triple[],
  judgment: string,
  verdicts: readonly string[],
  members: readonly string[],
): Promise<string | undefined> {
  const of = (subject: string, predicate: string): Triple[2][] =>
    triples.flatMap(([s, p, o]) =>
      s.value === subject && p.value === predicate ? [o] : [],
    );
  const links = [JUDGED_STATE, EARLIER_STATE, LATER_STATE];
  const named = links.flatMap((link) =>
    of(judgment, link).map((node) => ({ link, node })),
  );
  const before = verdicts.includes(`${CASCADE}Before`);
  if (before) {
    const earlier = of(judgment, EARLIER_STATE).length;
    const later = of(judgment, LATER_STATE).length;
    if (earlier !== 1 || later !== 1)
      return `a Before names one earlier state and one later state (cascade:earlierState, cascade:laterState): it names ${earlier} and ${later}`;
  }
  if (named.length === 0) return undefined;
  const states: { link: string; record: string; document: string }[] = [];
  for (const { link, node } of named) {
    const records = of(node.value, STATE_OF_RECORD);
    const documents = of(node.value, STATE_IN_DOCUMENT);
    const [record] = records;
    const [document] = documents;
    if (
      records.length !== 1 ||
      documents.length !== 1 ||
      record?.termType !== "NamedNode" ||
      document?.termType !== "NamedNode"
    )
      return `${written(node)} is a state, one record and the one kept document that gave it (cascade:stateOfRecord, cascade:stateInDocument): it names ${records.length} and ${documents.length}`;
    states.push({ link, record: record.value, document: document.value });
  }
  const records = [...new Set(states.map(({ record }) => record))];
  const outside = records.find((record) => !members.includes(record));
  if (outside !== undefined)
    return `${outside} is the record of a state the judgment names, and not among its members: a state's record is one of them`;
  if (before) {
    const other = members.find((member) => !records.includes(member));
    if (other !== undefined)
      return `a Before's members are its states' records and no other: ${other} is neither state's`;
    const [earlier, later] = [EARLIER_STATE, LATER_STATE].map((link) =>
      states.find((state) => state.link === link),
    );
    if (
      earlier !== undefined &&
      later !== undefined &&
      earlier.record === later.record &&
      earlier.document === later.document
    )
      return `a Before names two states: ${earlier.record} as ${earlier.document} gave it is both`;
  }
  const byRecord = await statedBy(stated, records);
  const revision = records.find((record) =>
    typed(byRecord(record), `${CASCADE}Revision`),
  );
  if (revision !== undefined)
    return `${revision} is a revision: a state is a record as a kept document gave it, never a revision`;
  const documents = [...new Set(states.map(({ document }) => document))];
  const byDocument = await statedBy(stated, documents);
  const versions = [
    ...new Set(
      documents.flatMap((document) =>
        byDocument(document).flatMap(([, p, o]) =>
          p.value === STATES_VERSION ? [o.value] : [],
        ),
      ),
    ),
  ];
  const byVersion = await statedBy(stated, versions);
  for (const { record, document } of states) {
    const gave = byDocument(document).some(
      ([, p, o]) =>
        p.value === STATES_VERSION &&
        byVersion(o.value).some(
          ([, q, of]) =>
            q.value === `${PROV}specializationOf` && of.value === record,
        ),
    );
    if (!gave)
      return `${document} gave ${record} no state: no import states that the document gives a version of that record (cascade:statesVersion)`;
  }
  return undefined;
}

/** What an app writes in a state node's place to have the pod name it (N16): `<urn:cascade:this-judgment#…>`. */
const THIS_JUDGMENT_NODE = "urn:cascade:this-judgment#";

/**
 * The judgment's triples with each state node named as N16 names it, from the judgment, the link, and the state's record
 * and document: a blank node or a `<urn:cascade:this-judgment#…>` node is given that name, and an IRI that is not it is
 * refused. The states are as `statesRefused` takes them.
 */
async function statesNamed(
  triples: readonly Triple[],
  judgment: string,
): Promise<{ refused: string } | { triples: Triple[] }> {
  const same = (a: Term, b: Term) =>
    a.termType === b.termType && a.value === b.value;
  const of = (subject: Term, predicate: string): Term | undefined =>
    triples.find(([s, p]) => same(s, subject) && p.value === predicate)?.[2];
  const renamed: [Term, Term][] = [];
  for (const [s, p, node] of triples) {
    if (
      s.value !== judgment ||
      s.termType !== "NamedNode" ||
      ![JUDGED_STATE, EARLIER_STATE, LATER_STATE].includes(p.value)
    )
      continue;
    const record = of(node, STATE_OF_RECORD);
    const document = of(node, STATE_IN_DOCUMENT);
    if (record === undefined || document === undefined) continue;
    const name = await stateNodeName(
      judgment,
      p.value,
      record.value,
      document.value,
    );
    if (
      node.termType === "BlankNode" ||
      node.value.startsWith(THIS_JUDGMENT_NODE)
    )
      renamed.push([node, iri(name)]);
    else if (node.value !== name)
      return {
        refused: `${written(node)} is a state named other than N16 names it: <${name}>. Name it so, or give it as a blank node or <${THIS_JUDGMENT_NODE}…> to have the pod name it`,
      };
  }
  const named = (term: Term): Term =>
    renamed.find(([from]) => same(from, term))?.[1] ?? term;
  return {
    triples: triples.map(
      ([s, p, o]) => [named(s), p, named(o)] as unknown as Triple,
    ),
  };
}

/**
 * Why `name`, the name a judgment, a note or a retraction (`kind`) is filed under, is no name for it: the pod holds
 * that IRI as something else already, which includes a retraction under a judgment's name and the reverse. Nothing when
 * the pod holds it as no more than the same kind, as a retry meets, or does not hold it.
 */
async function nameTaken(
  read: StatedOf,
  name: string,
  kind: "judgment" | "note" | "retraction",
): Promise<string | undefined> {
  const stated = await read.statedOf([name]);
  const said = {
    judgment: typed(stated, `${CASCADE}Judgment`),
    note: typed(stated, `${OA}Annotation`),
    retraction: stated.some(([, p]) => p.value === `${PROV}invalidated`),
    stated: stated.length > 0,
  };
  const is = (variable: keyof typeof said): boolean => said[variable];
  const same = is(kind);
  const other = (["judgment", "note", "retraction"] as const).some(
    (each) => each !== kind && is(each),
  );
  return is("stated") && (!same || other)
    ? `${name} is the name of something else in the pod already: a judgment is named with an IRI nothing else has`
    : undefined;
}

/** The predicates the machine-basis shape reads of a judgment, subclass statements included for its `sh:class`; the rest of what it states cannot change its answer. */
const BASIS_READS = new Set([
  RDF + "type",
  "http://www.w3.org/2000/01/rdf-schema#subClassOf",
  `${CASCADE}basis`,
  `${PROV}wasAttributedTo`,
]);

/** What the machine-basis shape last answered, by the shapes asked and the statements it reads: a judgment is checked to prepare it and again to file it, and nothing else asks again. */
const basisChecked = new WeakMap<
  object,
  { key: string; results: readonly ShapeResult[] }
>();

async function basisResults(
  shapes: Pick<Shapes, "resultsOf">,
  judgment: string,
  triples: readonly Triple[],
): Promise<ShapeResult[]> {
  const key = JSON.stringify([
    judgment,
    triples
      .filter(([, p]) => BASIS_READS.has(p.value))
      .map((triple) => triple.map(written).join(" "))
      .sort(),
  ]);
  const held = basisChecked.get(shapes);
  if (held?.key === key) return [...held.results];
  counted("shapes.machine-basis-check");
  const results = await shapes.resultsOf(`${CASCADE}MachineBasisShape`, [
    ...triples,
  ]);
  basisChecked.set(shapes, { key, results: [...results] });
  return results;
}

/**
 * Why `judgment`, which states a basis, breaks the vocabulary's machine-basis shape (`cascade:MachineBasisShape`): a
 * basis a software agent states is attributed to a person. Nothing when it conforms. The shape runs over the judgment
 * and the types the pod holds of its authors that are IRIs, so an author left untyped in the Turtle is the person the pod
 * says; a blank-node author has its types in the judgment's own triples, and a literal one has none. It runs that one
 * shape alone, over those triples, the vocabulary's subclass statements and the types it gives its authors.
 */
async function basisRefused(
  shapes: () => Promise<Pick<Shapes, "resultsOf">>,
  stated: StatedOf,
  triples: readonly Triple[],
  judgment: string,
): Promise<string | undefined> {
  if (
    !triples.some(
      ([s, p]) => s.value === judgment && p.value === `${CASCADE}basis`,
    )
  )
    return undefined;
  const authors = [
    ...new Set(
      triples.flatMap(([s, p, o]) =>
        s.value === judgment &&
        p.value === `${PROV}wasAttributedTo` &&
        o.termType === "NamedNode"
          ? [o.value]
          : [],
      ),
    ),
  ];
  const held = (
    authors.length > 0 ? await stated.statedOf(authors) : []
  ).filter(
    ([, p, o]) => p.value === `${RDF}type` && o.termType === "NamedNode",
  );
  const refused = (
    await basisResults(await shapes(), judgment, [...triples, ...held])
  ).find(
    ({ focusNode, sourceShape }) =>
      focusNode.value === judgment &&
      sourceShape.value === `${CASCADE}MachineBasisShape`,
  );
  return refused && `${judgment} is refused: ${refused.message.join(" ")}`;
}

/**
 * A person's judgment or retraction as the pod keeps it (N16), the one copy every way a judgment is filed shares: the
 * reason it is refused, for a name the pod gives something else, for replacing or retracting a matcher's judgment or,
 * for a member that is an entry (an IRI the store names entries with, which no judgment is of), for a member that is a
 * finding, whatever the verdict, and for an Acknowledged, one that names no one kind of warning or a member that is a
 * version, a revision, a judgment or a matcher judgment assertion, or, of a kind that is about a pair, other than two
 * records; any other verdict that names a kind of warning; else its triples with the document each member was shown
 * from and, for each state it names, every kept document that states a version of the state's record now, and none
 * the input states for the judgment itself: the filing writes these once, and nothing that reads the file adds any. A member the pod does not hold is kept: it names no
 * document, and a restore or a rebuild may bring it back. `changed` is false when those are the triples it was given.
 * `stated` reads the pod's files, `held` the store kept beside the pod for the documents each member was shown from. `shapes` are the vocabulary's, which say whose a basis is.
 * `kinds` reads the kinds of warning the vocabulary names, the concepts of cascade:FindingForReviewKinds, and is called
 * only for a judgment that is an Acknowledged or names a kind.
 */
export async function judgmentFiled(
  held: Pick<CorePod, "shownFrom" | "statingDocuments">,
  triples: readonly Triple[],
  given: StatedOf,
  shapes: () => Promise<Pick<Shapes, "resultsOf">>,
  kinds: () => Promise<ReadonlySet<string>>,
): Promise<{ refused: string } | { triples: Triple[]; changed: boolean }> {
  const stated = statedOnce(given);
  await stated.prefetch(judgmentAbout(triples));
  const subjectsOf = (predicate: string, object?: string): string[] =>
    triples.flatMap(([s, p, o]) =>
      p.value === predicate && (object === undefined || o.value === object)
        ? [s.value]
        : [],
    );
  const [judged] = subjectsOf(`${RDF}type`, `${CASCADE}Judgment`);
  const [retracting] = subjectsOf(`${PROV}invalidated`);
  const [noted] = subjectsOf(`${RDF}type`, `${OA}Annotation`);
  const name = judged ?? noted ?? retracting;
  if (name !== undefined) {
    const taken = await nameTaken(
      stated,
      name,
      judged !== undefined
        ? "judgment"
        : noted !== undefined
          ? "note"
          : "retraction",
    );
    if (taken !== undefined) return { refused: taken };
  }
  for (const subject of new Set([
    ...subjectsOf(DCT_REPLACES),
    ...subjectsOf(`${PROV}invalidated`),
  ])) {
    const refused = await matcherJudgmentTouched(stated, triples, subject);
    if (refused !== undefined) return { refused };
  }
  const aimed = triples
    .flatMap(([, p, o]) =>
      p.value === `${OA}hasTarget` || p.value === `${PROV}invalidated`
        ? [o.value]
        : [],
    )
    .find((target) => target.startsWith(ENTRY));
  if (aimed !== undefined)
    return {
      refused: `${aimed} is an entry: a note or a retraction is of what was stated, never of entries`,
    };
  const judgment = judged;
  if (judgment === undefined) return { triples: [...triples], changed: false };
  const of = (predicate: string): string[] =>
    triples.flatMap(([s, p, o]) =>
      s.value === judgment && p.value === predicate ? [o.value] : [],
    );
  const unfit = await basisRefused(shapes, stated, triples, judgment);
  if (unfit !== undefined) return { refused: unfit };
  const kept = triples.filter(
    ([s, p]) => !(s.value === judgment && p.value === `${PROV}wasDerivedFrom`),
  );
  const verdicts = of(`${CASCADE}verdict`);
  const members = of(`${PROV}hadMember`);
  const unnamed = triples.find(
    ([s, p, o]) =>
      s.value === judgment &&
      p.value === `${PROV}hadMember` &&
      o.termType !== "NamedNode",
  );
  if (unnamed !== undefined)
    return {
      refused: `${written(unnamed[2])} is no IRI: a judgment's members are named by their IRIs`,
    };
  const entry = members.find((member) => member.startsWith(ENTRY));
  if (entry !== undefined)
    return {
      refused: `${entry} is an entry: a judgment is of records, never entries`,
    };
  const acknowledged = verdicts.includes(`${CASCADE}Acknowledged`);
  const named =
    (await memberRefused(stated, members, acknowledged)) ??
    (await revisionOrActRefused(stated, members)) ??
    (await sessionRefused(
      stated,
      triples.flatMap(([s, p, o]) =>
        s.value === judgment && p.value === JUDGED_ENTRY_SESSION ? [o] : [],
      ),
      verdicts,
      of(`${CASCADE}answersWarningOfKind`),
      members,
    )) ??
    (await statesRefused(stated, triples, judgment, verdicts, members));
  if (named !== undefined) return { refused: named };
  const nodes = await statesNamed(kept, judgment);
  if ("refused" in nodes) return nodes;
  const answered = triples.flatMap(([s, p, o]) =>
    s.value === judgment && p.value === `${CASCADE}answersWarningOfKind`
      ? [o]
      : [],
  );
  if (!acknowledged && answered.length > 0)
    return {
      refused: `only an Acknowledged names a kind of warning it answers (cascade:answersWarningOfKind): this one's verdict is ${verdicts.join(", ") || "none"}, and it names ${answered.map(written).join(", ")}`,
    };
  if (acknowledged) {
    const [kind] = answered;
    const known = await kinds();
    if (known.size === 0)
      return {
        refused:
          "an Acknowledged names one kind of warning it answers (cascade:answersWarningOfKind), and the vocabulary names no warning kinds (no concept of cascade:FindingForReviewKinds)",
      };
    if (
      answered.length !== 1 ||
      kind === undefined ||
      kind.termType !== "NamedNode" ||
      !known.has(kind.value)
    )
      return {
        refused: `an Acknowledged names one kind of warning it answers (cascade:answersWarningOfKind), a concept of cascade:FindingForReviewKinds: it names ${answered.length === 0 ? "none" : answered.map(written).join(", ")}`,
      };
    if (PAIR_KINDS.has(kind.value) && new Set(members).size !== 2)
      return {
        refused: `an Acknowledged of ${kind.value} is about a pair and names exactly the pair's two records: it names ${new Set(members).size}`,
      };
  }
  const added: Triple[] = [];
  const documents = new Set<string>();
  if (verdicts.some(sawVersions))
    for (const from of (await held.shownFrom(members)).values())
      for (const document of from) documents.add(document);
  const stateRecords = [
    ...new Set(
      [JUDGED_STATE, EARLIER_STATE, LATER_STATE]
        .flatMap((link) => of(link))
        .flatMap((node) =>
          triples.flatMap(([s, p, o]) =>
            s.value === node && p.value === STATE_OF_RECORD ? [o.value] : [],
          ),
        ),
    ),
  ];
  if (stateRecords.length > 0)
    for (const document of await held.statingDocuments(stateRecords))
      documents.add(document);
  for (const document of documents)
    added.push([iri(judgment), iri(`${PROV}wasDerivedFrom`), iri(document)]);
  const filed = [...nodes.triples, ...added];
  const key = (triple: Triple) => triple.map(written).join(" ");
  const before = new Set(triples.map(key));
  const changed =
    filed.length !== before.size || filed.some((t) => !before.has(key(t)));
  return { triples: changed ? filed : [...triples], changed };
}
