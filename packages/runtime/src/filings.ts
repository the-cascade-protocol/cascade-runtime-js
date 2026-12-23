import type { CorePod } from "./core-pod.js";
import { Graph } from "./graph.js";
import { canonical } from "./names.js";
import { blank, iri, RDF, type Term, type Triple, written } from "./rdf.js";
import { type References, tableTerms } from "./references.js";
import type { Shapes } from "./shapes.js";
import {
  judgmentAbout,
  judgmentFiled,
  type StatedOnce,
  statedOnce,
} from "./shown.js";
import {
  parseStepFile,
  CASCADE,
  recorderIri,
  Refusal,
  type StepContext,
  type StepFile,
} from "./step.js";

const FOAF = "http://xmlns.com/foaf/0.1/";
const PROV = "http://www.w3.org/ns/prov#";
const OA = "http://www.w3.org/ns/oa#";
const PIM = "http://www.w3.org/ns/pim/space#";
const SOLID = "http://www.w3.org/ns/solid/terms#";

/**
 * Rule A13: the pod's creation writes the subject as a cascade:Subject, the owner's profile, saying who the owner is and
 * where the pod's root and the preferences file are, and the preferences file, saying where the type index is.
 */
export async function fileCreation(context: StepContext): Promise<void> {
  const { layout, subject, address, writes } = context;
  const type = iri(`${RDF}type`);
  writes.add(layout.place(`${CASCADE}Subject`).path(subject), [
    [iri(subject), type, iri(`${CASCADE}Subject`)],
  ]);
  const owner = iri(`${address}${layout.card}#me`);
  const preferences = iri(address + layout.preferences);
  writes.add(layout.card, [
    [owner, type, iri(`${FOAF}Person`)],
    [owner, type, iri(`${PROV}Person`)],
    [owner, iri(`${PIM}storage`), iri(address)],
    [owner, iri(`${PIM}preferencesFile`), preferences],
  ]);
  writes.add(layout.preferences, [
    [preferences, type, iri(`${PIM}ConfigurationFile`)],
    [owner, iri(`${SOLID}privateTypeIndex`), iri(address + layout.typeIndex)],
  ]);
}

/**
 * A person's judgment, note or retraction, filed by its name (N10), a note where the layout files what states
 * oa:motivatedBy and a retraction where it files what states prov:invalidated: as N16 keeps it (`judgmentFiled`), which
 * is its file as it is when that changes nothing, but that an act that names no association in `cascade:EntererRole`
 * is given one for `recorder`, whoever runs the pod. `store` is the store kept beside the pod. Gives what it filed, by
 * its name, and the write call that files that kind: a judgment's, a note's or a retraction's.
 */
export async function fileJudgment(
  context: StepContext,
  judgment: StepFile,
  store: Pick<CorePod, "shownFrom" | "statingDocuments">,
  shapes: () => Promise<Shapes>,
  recorder: string | null,
): Promise<{ filed: string; action: "judge" | "annotate" | "retract" }> {
  if (recorder !== null) recorderIri(recorder);
  const graph = await parseStepFile(judgment, context.newStore);
  const stated = (kind: string, property?: string) =>
    graph
      .subjects(`${RDF}type`, iri(kind))
      .filter(
        (s) => property === undefined || graph.match(s, property).length > 0,
      );
  const judgments = stated(`${CASCADE}Judgment`);
  const notes = stated(`${OA}Annotation`, `${OA}motivatedBy`);
  const retractions = stated(`${PROV}Activity`, `${PROV}invalidated`);
  const found = [...judgments, ...notes, ...retractions];
  const [one] = found;
  if (found.length !== 1 || one === undefined)
    throw new Refusal(
      `${judgment.name} holds ${judgments.length} judgments, ${notes.length} notes and ${retractions.length} retractions, not one of any`,
    );
  const { layout } = context;
  const placement =
    judgments.length === 1
      ? layout.place(`${CASCADE}Judgment`)
      : layout.place(
          notes.length === 1 ? `${OA}Annotation` : `${PROV}Activity`,
          graph.match(one).map(([, p]) => p.value),
        );
  const read = statedOnce({
    statedOf: async (subjects) => context.held.statedOf(subjects),
  });
  // What the checks and the recorder's type ask of the pod, asked once.
  await read.prefetch([
    ...judgmentAbout(graph.triples),
    ...(recorder === null ? [] : [recorder]),
  ]);
  const kept = await judgmentFiled(
    store,
    graph.triples,
    read,
    shapes,
    async () =>
      (await tableTerms(context.vocabulary, context.newStore)).findingKinds,
  );
  if ("refused" in kept) throw new Refusal(kept.refused);
  const recorded = await recordedBy(
    read,
    kept.triples,
    one,
    retractions.length === 1,
    recorder,
  );
  const filed = {
    triples: recorded,
    changed: kept.changed || recorded.length !== kept.triples.length,
  };
  const done = {
    filed: one.value,
    action:
      judgments.length === 1
        ? ("judge" as const)
        : notes.length === 1
          ? ("annotate" as const)
          : ("retract" as const),
  };
  const path = placement.path(one.value);
  const held = await context.pod.read(path);
  if (held !== undefined) {
    const before = await parseStepFile(
      { ...judgment, bytes: held },
      context.newStore,
    );
    if (
      statedOf(untyped(before.triples), one.value) !==
      statedOf(untyped(filed.triples), one.value)
    ) {
      const [was] = recordersOf(before.triples);
      const [now] = recordersOf(filed.triples);
      throw new Refusal(
        was !== now
          ? `${one.value} names a judgment the pod holds already, recorded by ${was ?? "no one"}, and this one is recorded by ${now ?? "no one"}: a different recorder is a different statement`
          : `${one.value} names a judgment the pod holds already, and this one states something else: a retry states the same`,
      );
    }
    return done;
  }
  context.writes.add(path, filed.changed ? filed.triples : judgment.bytes);
  return done;
}

const MESSAGE_NAME =
  /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * A message of a conversation, filed under the name its input gives it (A22), where the layout files a
 * `cascade:ConversationMessage`. Kept again with the same statements it writes nothing.
 *
 * @throws Refusal when the file holds other than one message, names it other than by a lower-case `urn:uuid:`, names it
 * as the pod holds something else, or states under a name the pod holds a message other than what that message states.
 */
export async function fileMessage(
  context: StepContext,
  file: StepFile,
): Promise<void> {
  const graph = await parseStepFile(file, context.newStore);
  const kind = iri(`${CASCADE}ConversationMessage`);
  const messages = graph.subjects(`${RDF}type`, kind);
  const [one] = messages;
  if (messages.length !== 1 || one === undefined)
    throw new Refusal(
      `${file.name} holds ${messages.length} messages, not one`,
    );
  const name = one.value;
  if (one.termType !== "NamedNode" || !MESSAGE_NAME.test(name))
    throw new Refusal(
      `${file.name} names its message ${name}: a message is named by a lower-case urn:uuid:`,
    );
  const stated = context.held.statedOf([name]);
  if (
    stated.length > 0 &&
    !stated.some(
      ([, p, o]) => p.value === `${RDF}type` && o.value === kind.value,
    )
  )
    throw new Refusal(
      `${name} is the name of something else in the pod already: a message is named with an IRI nothing else has`,
    );
  const path = context.layout.place(kind.value).path(name);
  const held = await context.pod.read(path);
  if (held === undefined) {
    context.writes.add(path, file.bytes);
    return;
  }
  const before = await parseStepFile(
    { ...file, bytes: held },
    context.newStore,
  );
  if ((await canonical(before.triples)) !== (await canonical(graph.triples)))
    throw new Refusal(
      `${name} names a message the pod holds already, and this one states something else: a message kept again states the same`,
    );
}

/**
 * `triples` with an association in `cascade:EntererRole` on the act of `statement`, whose agent is `recorder`, unless
 * the act has one or `statement` names no act. A retraction is its own act. The recorder is typed a person only where
 * neither the file nor the pod types it, so a model that runs the pod stays a software agent.
 */
async function recordedBy(
  stated: StatedOnce,
  triples: readonly Triple[],
  statement: Triple[0],
  retracting: boolean,
  recorder: string | null,
): Promise<Triple[]> {
  const graph = new Graph(triples);
  const [act] = retracting
    ? [statement]
    : graph.objects(statement, `${PROV}wasGeneratedBy`);
  const role = iri(`${CASCADE}EntererRole`);
  const named =
    act !== undefined &&
    act.termType !== "Literal" &&
    graph
      .objects(act, `${PROV}qualifiedAssociation`)
      .some((each) => graph.match(each, `${PROV}hadRole`, role).length > 0);
  if (named) return [...triples];
  if (recorder === null)
    throw new Refusal(
      "the judgment names no recorder, and no one is recorded as asking: every judgment, note and retraction needs an author",
    );
  if (act === undefined || act.termType === "Literal") return [...triples];
  const association = blank("recorder");
  const typed =
    graph.match(iri(recorder), `${RDF}type`).length > 0 ||
    (await stated.statedOf([recorder])).some(
      ([, p]) => p.value === `${RDF}type`,
    );
  return [
    ...triples,
    [act, iri(`${PROV}qualifiedAssociation`), association],
    [association, iri(`${PROV}agent`), iri(recorder)],
    [association, iri(`${PROV}hadRole`), role],
    ...(typed
      ? []
      : [[iri(recorder), iri(`${RDF}type`), iri(`${PROV}Person`)] as Triple]),
  ];
}

/** The agents of the associations in `cascade:EntererRole` in `triples`. */
function recordersOf(triples: readonly Triple[]): string[] {
  const graph = new Graph(triples);
  const role = iri(`${CASCADE}EntererRole`);
  return graph
    .match(undefined, `${PROV}hadRole`, role)
    .flatMap(([association]) =>
      graph.objects(association, `${PROV}agent`).map((agent) => agent.value),
    );
}

/**
 * `triples` but the recorder's type as a person, which the first filing adds where nothing types the recorder and a
 * retry, meeting the pod that now types it, does not.
 */
function untyped(triples: readonly Triple[]): Triple[] {
  const recorders = new Set(recordersOf(triples));
  return triples.filter(
    ([s, p, o]) =>
      !(
        recorders.has(s.value) &&
        p.value === `${RDF}type` &&
        o.value === `${PROV}Person`
      ),
  );
}

/**
 * What a judgment states that a retry states again: every triple whose subject is named, but the judgment's own time and
 * the documents it was shown from (a retry meets a pod that may have changed, and may state no time), a blank node being
 * what it states, whatever its label: the qualified association that says who authored it and in what role is compared.
 */
function statedOf(triples: readonly Triple[], judgment: string): string {
  const own = new Set([
    `${PROV}wasDerivedFrom`,
    `${PROV}generatedAtTime`,
    `${PROV}startedAtTime`,
  ]);
  const described = (term: Term, visiting: readonly string[]): string => {
    if (term.termType !== "BlankNode") return written(term);
    if (visiting.includes(term.value)) return "_:";
    return `[${triples
      .filter(([s]) => s.termType === "BlankNode" && s.value === term.value)
      .map(
        ([, p, o]) =>
          `${written(p)} ${described(o, [...visiting, term.value])}`,
      )
      .sort()
      .join("; ")}]`;
  };
  return triples
    .filter(
      ([s, p]) =>
        s.termType === "NamedNode" &&
        !(s.value === judgment && own.has(p.value)),
    )
    .map(([s, p, o]) => `${written(s)} ${written(p)} ${described(o, [])}`)
    .sort()
    .join("\n");
}

/** A reference version's arrival: what the reference index states about it, filed by its name. */
export async function fileReference(
  context: StepContext,
  references: References,
  version: string,
): Promise<void> {
  if (!references.isVersion(version))
    throw new Refusal(
      `it names ${version}, a version references.ttl does not list`,
    );
  context.writes.add(
    context.layout.version(
      context.layout.place(`${CASCADE}ReferenceSeries`),
      version,
    ),
    await references.podDescription(version),
  );
}
