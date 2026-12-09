import type { Reported } from "@cascade-runtime/fhir-pull";
import {
  type AdaptersOf,
  type AdapterDocument,
  type Conversion,
  type ConvertOptions,
  isAdapterError,
  type Adapter,
  type NotCarriedRow,
} from "./adapter.js";
import { Graph, parseGraph } from "./graph.js";
import type { ExportDocument } from "./importer.js";
import { LAYOUT_GRAPH, type Layout, type Placement } from "./layout.js";
import {
  canonical,
  contentName,
  documentName,
  earlierInUtc,
  enteredRecordName,
  findingName,
  inUtc,
  normalisedBaseUrl,
  serverName,
  THIS_REVISION,
  THIS_VERSION,
} from "./names.js";
import type { Stated, StepWrites } from "./pod.js";
import {
  blank,
  type BlankNode,
  iri,
  type Literal,
  literal,
  type NamedNode,
  ntriples,
  RDF,
  type Term,
  type Triple,
  written,
  XSD,
} from "./rdf.js";
import {
  type HeldRevision,
  type HeldState,
  type OnProgress,
  parseStepFile,
  CASCADE,
  recorderIri,
  Refusal,
  type StepContext,
  type StepFile,
  typedInPod,
} from "./step.js";
import type { Shapes } from "./shapes.js";
import { podFiles } from "./dataset.js";
import { DERIVED, derivationsOf, QUERIES } from "./derive.js";
import { probed, recorded, scanned, timedAside, timedSync } from "./probe.js";
import { type Dataset, Union } from "./store.js";

const PROV = "http://www.w3.org/ns/prov#";
const PAV = "http://purl.org/pav/";
const BRIDGE = "https://ns.cascadeprotocol.org/bridge/v1-draft#";
const TYPE = `${RDF}type`;
const SPECIALIZATION_OF = `${PROV}specializationOf`;
const ARRIVED_AS = `${BRIDGE}arrivedAs`;
const GENERATED_BY = `${PROV}wasGeneratedBy`;
const STARTED = `${PROV}startedAtTime`;
const USED = `${PROV}used`;
const DATE_TIME = `${XSD}dateTime`;
const HAS_SELECTOR = "http://www.w3.org/ns/oa#hasSelector";
const DRAFT = /^urn:cascade:output-(\d+)$/;
const OBSERVED_AS_OF = `${CASCADE}observedAsOf`;
const LAST_UPDATE_ON = `${PAV}lastUpdateOn`;
const DERIVED_FROM = `${PROV}wasDerivedFrom`;
const CURRENT_REVISIONS = `${QUERIES}derivations/current-revisions.rq`;
const LADDER_LENS = "everyday";
/**
 * The waves of an import's files (W1): its content-addressed files, then its revisions, then the findings that name them, then its act.
 * Two revisions of one record in a step, the second naming the first, share a wave and are written in no order, so a crash may leave the second
 * on disk without the first; harmless, because a step counts as finished only by its act's file, written after every wave.
 */
const CONTENT_WAVE = 1;
const REVISION_WAVE = 2;
const FINDING_WAVE = 3;
const SERVER = `${CASCADE}Server`;
const DOCUMENT_IMPORT = `${CASCADE}DocumentImport`;
const RDFS_LABEL = "http://www.w3.org/2000/01/rdf-schema#label";
const HAND_ENTRY_SESSION = `${CASCADE}HandEntrySession`;
const ENTERER_ROLE = `${CASCADE}EntererRole`;
const AGENT_VERSION = `${PAV}version`;
const SERVER_BASE_URL = `${CASCADE}serverBaseUrl`;
const PATIENT = `${CASCADE}patient`;
const OA = "http://www.w3.org/ns/oa#";
const FINDING = `${CASCADE}FindingForReview`;
const OLDER_STATES = `${CASCADE}SourceReportedOlderStates`;
const CONTRADICTED = `${CASCADE}contradictedEarlierRevision`;
const CLOCK_BEHIND = `${CASCADE}ClockBehind`;
const DAYS_BEHIND = `${CASCADE}writerClockBehindByAtLeastDays`;
const THIS_FINDING = "urn:cascade:this-finding";
const SOURCE_PLACE_NOT_CARRIED = `${CASCADE}SourcePlaceNotCarried`;
const CONFORMS_TO = "http://purl.org/dc/terms/conformsTo";
const RFC_6901 = "https://www.rfc-editor.org/rfc/rfc6901";
const DAY = 86_400_000;

/** One arrival of a record, as a revision would carry it (runtime/rules.md, N4). */
interface Arrival {
  readonly record: NamedNode;
  readonly place: Placement;
  readonly recordTriples: readonly Triple[];
  readonly version: NamedNode;
  readonly versionTriples: readonly Triple[];
  /**
   * Every statement on the arrival but `bridge:arrivedAs` and `prov:wasGeneratedBy`, made about
   * `urn:cascade:this-revision`, with its selector's node as `urn:cascade:this-revision#selector`.
   */
  readonly statements: readonly Triple[];
  /** The start of the import or the session, as an `xsd:dateTime`. */
  readonly at: string;
  /** When the source was observed saying the arrival's state (`cascade:observedAsOf`). */
  readonly observedAsOf: Term;
  /** The import or the session. */
  readonly by: string;
  /**
   * Whether its observation time is the writer's own clock: an entry's or a connect's, an act's start, or the retrieval
   * time of a live pull that names no transmitter.
   */
  readonly writersClock: boolean;
  /**
   * Of an arrival from a live pull (a document retrieved on a date that answers as of no other instant), the source it
   * is one with another pull of: its transmitter's IRI, or "" when it names none. Undefined for any other arrival, and
   * for a transmitter no IRI names, which is one with no other pull.
   */
  readonly pullSource?: string;
  /** Of a live pull that names no transmitter, the writer's own, when it was retrieved. */
  readonly retrievedByWriter?: string;
  /** Each source change time (`pav:lastUpdateOn`) the arrival stated that is no `xsd:dateTime` stating a time zone from -14:00 to +14:00, or whose instant in UTC is outside the years 0001 to 9999, as written, which its revision does not carry. */
  readonly changeTimesDropped?: readonly string[];
}

/** A source change time a revision carries: an `xsd:dateTime` that states a time zone from -14:00 to +14:00 and falls in UTC within the years 0001 to 9999 (`inUtc` throws on any other). */
function zonedChangeTime(term: Term): boolean {
  if (term.termType !== "Literal" || term.datatype.value !== DATE_TIME)
    return false;
  try {
    inUtc(term.value);
    return true;
  } catch {
    return false;
  }
}

/** Whether `later` is an instant after `earlier`, two `xsd:dateTime` values; never where either states no time zone. */
export function laterInUtc(later: string, earlier: string): boolean {
  try {
    return earlierInUtc(earlier, later);
  } catch {
    return false;
  }
}

/** A source change time an import's arrival stated and its revision does not carry: the record, and the value as N-Triples writes it. */
export interface ChangeTimeDropped {
  readonly record: string;
  readonly changeTime: string;
}

/** A place of a document that its adapter does not carry, as `Imported.notCarried` lists it. */
export interface NotCarried extends NotCarriedRow {
  readonly document: string;
  /** The document's file as the import knows it, so an app can say which file the row is about. */
  readonly path: string;
}

/** The gap of what a document breaks of the schema its format publishes. */
const SCHEMA_RULE_BROKEN =
  "https://ns.cascadeprotocol.org/bridge/v1-draft#schemaRuleUnnamed";

/** Something of its format's schema that a document breaks, as `Imported.schemaRulesBroken` lists it. */
export interface SchemaRuleBroken {
  readonly document: string;
  /** The document's file as the import knows it. */
  readonly path: string;
  /** Where in the document: a JSON Pointer, or an XPath for an XML document. */
  readonly at: string;
  /** What the schema's checker says of it, as an N-Triples literal. */
  readonly message: string;
}

/**
 * A document's rows of what its adapter does not carry (A10): each selects the first node at its place in the form an
 * arrival's selector has (N4), a fragment of a JSON document or an XPath of an XML one.
 */
function notCarriedStatements(
  document: NamedNode,
  rows: readonly NotCarriedRow[],
  json: boolean,
): Triple[] {
  return rows.flatMap(({ place, count, first }, at): Triple[] => {
    const row = blank(`notCarried${at}`);
    const target = blank(`notCarried${at}Target`);
    const selector = blank(`notCarried${at}Selector`);
    return [
      [row, iri(TYPE), iri(`${OA}Annotation`)],
      [row, iri(`${OA}hasBody`), iri(SOURCE_PLACE_NOT_CARRIED)],
      [row, iri(`${OA}hasTarget`), target],
      [row, iri(`${CASCADE}placeInSourceSchema`), literal(place)],
      [
        row,
        iri(`${CASCADE}occurrenceCount`),
        literal(String(count), `${XSD}integer`),
      ],
      [target, iri(`${OA}hasSource`), document],
      [target, iri(HAS_SELECTOR), selector],
      [
        selector,
        iri(TYPE),
        iri(`${OA}${json ? "FragmentSelector" : "XPathSelector"}`),
      ],
      ...(json ? [[selector, iri(CONFORMS_TO), iri(RFC_6901)] as Triple] : []),
      [selector, iri(`${RDF}value`), literal(first)],
    ];
  });
}

/** What a document says of how it was reached. */
export interface Reached {
  readonly retrieved?: string;
  readonly answered: boolean;
  /** Its transmitter's IRI, "" when it names none, undefined when no one IRI names its transmitter. */
  readonly transmitter: string | undefined;
}

export function reachedIn(graph: Graph, document: Term): Reached {
  const named = new Map<string, Term>();
  for (const act of graph.objects(document, `${PROV}wasGeneratedBy`))
    for (const association of graph.objects(act, `${PROV}qualifiedAssociation`))
      if (
        graph.match(
          association,
          `${PROV}hadRole`,
          iri(`${CASCADE}TransmitterRole`),
        ).length > 0
      )
        for (const agent of graph.objects(association, `${PROV}agent`))
          named.set(`${agent.termType} ${agent.value}`, agent);
  const transmitters = [...named.values()];
  const [transmitter] = transmitters;
  return {
    ...(graph.objects(document, `${PAV}retrievedOn`).map(({ value }) => ({
      retrieved: value,
    }))[0] ?? {}),
    answered: graph.objects(document, `${CASCADE}answeredAsOf`).length > 0,
    transmitter:
      transmitter === undefined
        ? ""
        : transmitter.termType === "NamedNode" && transmitters.length === 1
          ? transmitter.value
          : undefined,
  };
}

/** The source a live pull is one with another of, as `Arrival.pullSource` gives it. */
function pullSourceOf(reached: Reached): string | undefined {
  return reached.retrieved !== undefined && !reached.answered
    ? reached.transmitter
    : undefined;
}

/** The whole days by which `earlier` precedes `later`, two xsd:dateTime values; none where either states no time zone. */
export function daysBefore(earlier: string, later: string): number {
  try {
    return Math.floor(
      (Date.parse(inUtc(later)) - Date.parse(inUtc(earlier))) / DAY,
    );
  } catch {
    return 0;
  }
}

/** One revision as the pod held it before the step. */
interface Held {
  readonly revision: string;
  readonly changed?: string;
}

/** A record an import found its source reporting at an older state: the revision holding it, and those it contradicts. */
interface WentBack {
  readonly older: string;
  readonly contradicted: readonly string[];
}

/** What the arrival states of itself by the property, as its revision will. */
function statedOnRevision(
  arrival: Arrival,
  property: string,
): string | undefined {
  return arrival.statements.find(
    ([s, p]) => s.value === THIS_REVISION && p.value === property,
  )?.[2].value;
}

function renamed(
  triples: Iterable<Triple>,
  from: Term,
  to: NamedNode,
): Triple[] {
  const swap = <T extends Term>(term: T): T | NamedNode =>
    term.termType === from.termType && term.value === from.value ? to : term;
  return [...triples].map(
    ([s, p, o]) => [swap(s), p, swap(o)] as unknown as Triple,
  );
}

/** The triples with the placeholder, and every node inside it (`<placeholder>#…`), under the name. */
function renamedWithin(
  triples: Iterable<Triple>,
  placeholder: string,
  name: string,
): Triple[] {
  const swap = <T extends Term>(term: T): T | NamedNode =>
    term.termType === "NamedNode" &&
    (term.value === placeholder || term.value.startsWith(`${placeholder}#`))
      ? iri(name + term.value.slice(placeholder.length))
      : term;
  return [...triples].map(
    ([s, p, o]) => [swap(s), p, swap(o)] as unknown as Triple,
  );
}

/** The arrival's selectors: each node, blank or named, that `oa:hasSelector` gives it. */
function selectorsOf(graph: Graph, arrival: Term): Term[] {
  return graph
    .objects(arrival, HAS_SELECTOR)
    .filter(({ termType }) => termType !== "Literal");
}

/** The arrival's statements as a revision carries them: its selector's node, with its statements, named inside the revision. */
function revisionStatements(graph: Graph, arrival: Term): Triple[] {
  const placeholder = iri(THIS_REVISION);
  const selector = iri(`${THIS_REVISION}#selector`);
  return graph
    .match(arrival)
    .filter(([, p]) => p.value !== ARRIVED_AS && p.value !== GENERATED_BY)
    .filter(([, p, o]) => p.value !== LAST_UPDATE_ON || zonedChangeTime(o))
    .flatMap(([, p, o]): Triple[] =>
      p.value === HAS_SELECTOR && o.termType !== "Literal"
        ? [
            [placeholder, p, selector],
            ...renamed(graph.closure(o), o, selector),
          ]
        : [[placeholder, p, o]],
    );
}

/** The arrival's statements as the named revision carries them, its selector's node `<revision>#selector` (N4). */
export function arrivalInRevision(
  graph: Graph,
  arrival: Term,
  revision: string,
): Triple[] {
  return renamedWithin(
    revisionStatements(graph, arrival),
    THIS_REVISION,
    revision,
  );
}

/** The arrival's selectors' nodes and every blank node inside them: a revision carries a selector as `<revision>#selector`, the blank nodes under it as they are. */
export function selectorNodes(graph: Graph, arrival: Term): Set<string> {
  return new Set(
    selectorsOf(graph, arrival).flatMap((selector) => [
      written(selector),
      ...graph
        .closure(selector)
        .flatMap(([, , o]) => (o.termType === "BlankNode" ? [written(o)] : [])),
    ]),
  );
}

/** The name of a version's or a revision's content (N3, N4); content that cannot be named is refused. */
async function named(
  triples: readonly Triple[],
  where: string,
): Promise<NamedNode> {
  try {
    return iri(await contentName(triples));
  } catch (error) {
    throw new Refusal(
      `${where}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** Where the layout files a record of the node's type; a type it files nowhere is refused (A14). */
function recordPlace(
  layout: Layout,
  graph: Graph,
  record: Term,
  where: string,
): { place: Placement; kind: NamedNode } {
  const filed = graph
    .objects(record, TYPE)
    .filter(
      (kind): kind is NamedNode =>
        kind.termType === "NamedNode" &&
        layout.records(kind.value) !== undefined,
    );
  const places = new Set(filed.map((kind) => layout.records(kind.value)));
  const [kind] = filed;
  const [place] = places;
  if (kind === undefined || place === undefined)
    throw new Refusal(
      `${where}: ${record.value} is of no type the pod files: ${graph
        .objects(record, TYPE)
        .map((type) => type.value)
        .join(", ")}`,
    );
  if (places.size > 1)
    throw new Refusal(
      `${where}: ${record.value} is of types the pod files apart`,
    );
  return { place, kind };
}

/** Frees what the union's store holds in Oxigraph's memory now, rather than when it is collected. */
function freed(union: Union): void {
  (union.store as { free?: () => void }).free?.();
}

/** `{ [name]: value }`, or nothing where there is no value. */
function optional<K extends string>(
  name: K,
  value: string | undefined,
): { [key in K]?: string } {
  return value === undefined
    ? {}
    : ({ [name]: value } as { [key in K]: string });
}

/** What an arrival is told apart by: its version, its source version and its source change time. */
function held(version: string, source?: string, changed?: string): string {
  return [version, source ?? "", changed ?? ""].join("\u0000");
}

/** Each record's revisions as the pod holds them, and the revisions a step adds after them. */
export class Revisions {
  /** Each record's heads: its revisions that none revises, one unless two writers revised it apart. */
  readonly #heads = new Map<
    string,
    readonly {
      readonly revision: string;
      readonly version: string;
      readonly observed?: string;
    }[]
  >();
  /** Each record's revisions as the pod held them before the step. */
  readonly #before = new Map<string, Held[]>();
  /** The revision holding what each record's arrivals are told apart by, as `held` keys it. */
  readonly #holding = new Map<string, Map<string, string>>();
  /** What each document the pod holds says of how it was reached, read once a step needs it. */
  readonly #reached = new Map<string, Reached>();
  /** The document each revision the pod held before the step was derived from. */
  readonly #documents = new Map<string, string>();
  /** Each revision the step wrote whose observation times show the writer's clock behind, and by how many whole days. */
  readonly clockBehind: { readonly revision: string; readonly days: number }[] =
    [];
  /** The patient profiles the versions of the revisions the step wrote name. */
  readonly patients = new Set<string>();
  /** The files the step wrote for each record it revised: the record, its version and its revision. */
  readonly filesOf = new Map<string, string[]>();
  /** Each record's versions, and what its revisions are told apart by. */
  readonly #versions = new Map<string, Set<string>>();
  readonly #held = new Map<string, Set<string>>();
  /** The pod's files holding each record and its revisions. */
  readonly #recordFiles = new Map<string, Set<string>>();
  /** The types the pod's record files give each record. */
  readonly #kinds = new Map<string, Set<string>>();
  readonly #files: [string, Stated][] = [];
  /** The files the step holds for each record it revised, until `write`: the record's and its new revisions'. */
  readonly #pending = new Map<
    string,
    {
      readonly path: string;
      readonly triples: readonly Triple[];
      readonly bytes: Uint8Array;
    }[]
  >();
  /** Each record's current version as the ladder picks it, read when an arrival needs it; dropped once the record is revised. */
  readonly #current = new Map<string, string | undefined>();
  /** The judgments, acts and documents every reading of the ladder reads, loaded once a step needs them. */
  #shared: Promise<Union> | undefined;

  /** The store kept beside the pod that what it holds is read from, record by record as arrivals name them; none reads every record's files at once. */
  readonly #store: HeldState | undefined;
  /** The records read from the store so far. */
  readonly #loaded = new Set<string>();

  private constructor(
    readonly layout: Layout,
    readonly context: Pick<
      StepContext,
      | "pod"
      | "newStore"
      | "layout"
      | "vocabulary"
      | "address"
      | "lastSnapshot"
      | "held"
    >,
    store?: HeldState,
  ) {
    this.#store = store;
  }

  /**
   * Read from the records' files in the dataset the pod keeps, which names each file by the pod's address plus its
   * path; else from the records' files loaded into a store of their own.
   */
  static async of(
    context: Pick<
      StepContext,
      | "pod"
      | "newStore"
      | "layout"
      | "vocabulary"
      | "address"
      | "lastSnapshot"
      | "keptDataset"
      | "held"
    >,
    batched = false,
  ): Promise<Revisions> {
    const { pod, layout } = context;
    if (batched && context.held !== undefined)
      return new Revisions(layout, context, context.held);
    const folders = layout.recordPlacements.map(({ folder }) => folder ?? "");
    const kept = await context.keptDataset();
    let dataset: Dataset;
    let base: string;
    let inRecords = "";
    if (kept === undefined) {
      const union = new Union(context.newStore());
      const listed = await Promise.all(
        folders.map((folder) => pod.list(folder)),
      );
      await timedAside("arrivals.records.podFiles", () =>
        podFiles(pod, layout, pod.iri, union, listed.flat()),
      );
      dataset = union;
      base = pod.iri;
    } else {
      dataset = kept;
      base = context.address;
      const under = folders.map(
        (folder) =>
          `STRSTARTS(STR(?file), "${base}${folder === "" || folder.endsWith("/") ? folder : `${folder}/`}")`,
      );
      const outside = [
        ...layout.rebuilt.map((path) => base + path),
        LAYOUT_GRAPH,
      ]
        .map((graph) => `<${graph}>`)
        .join(", ");
      inRecords = `FILTER ((${under.join(" || ")}) && ?file NOT IN (${outside}))`;
    }
    const [{ rows }, { rows: files }] = await Promise.all([
      dataset.select(`
        PREFIX cascade: <${CASCADE}>
        PREFIX prov: <${PROV}>
        PREFIX pav: <${PAV}>
        SELECT DISTINCT ?revision ?record ?version ?previous ?sourceVersion ?changed ?observed ?document WHERE {
          GRAPH ?file {
            ?revision a cascade:Revision ; cascade:revisionOf ?record ; cascade:version ?version .
            OPTIONAL { ?revision prov:wasRevisionOf ?previous }
            OPTIONAL { ?revision pav:version ?sourceVersion }
            OPTIONAL { ?revision pav:lastUpdateOn ?changed }
            OPTIONAL { ?revision cascade:observedAsOf ?observed }
            OPTIONAL { ?revision prov:wasDerivedFrom ?document }
          }
          ${inRecords}
        }`),
      dataset.select(`
        PREFIX cascade: <${CASCADE}>
        SELECT DISTINCT ?record ?file ?kind WHERE {
          ?revision cascade:revisionOf ?record .
          { GRAPH ?file { ?revision cascade:revisionOf ?record } } UNION { GRAPH ?file { ?record a ?kind } }
          ${inRecords}
        }`),
    ]);
    if (kept === undefined) freed(dataset as Union);
    const revisions = new Revisions(layout, context);
    for (const row of files) {
      const [record, file] = ["record", "file"].map(
        (name) => row.get(name)?.value ?? "",
      ) as [string, string];
      const held = revisions.#recordFiles.get(record) ?? new Set();
      held.add(file.slice(base.length));
      revisions.#recordFiles.set(record, held);
      const kind = row.get("kind")?.value;
      if (kind !== undefined)
        revisions.#kinds.set(
          record,
          (revisions.#kinds.get(record) ?? new Set()).add(kind),
        );
    }
    const byRevision = new Map<string, HeldRevision>();
    for (const row of rows) {
      const [record, revision, version] = ["record", "revision", "version"].map(
        (name) => row.get(name)?.value ?? "",
      ) as [string, string, string];
      const one = byRevision.get(revision) ?? {
        revision,
        record,
        version,
        previous: [],
        documents: [],
        ...optional("sourceVersion", row.get("sourceVersion")?.value),
        ...optional("changed", row.get("changed")?.value),
        ...optional("observed", row.get("observed")?.value),
      };
      const previous = row.get("previous")?.value;
      const document = row.get("document")?.value;
      byRevision.set(revision, {
        ...one,
        previous:
          previous === undefined || one.previous.includes(previous)
            ? one.previous
            : [...one.previous, previous],
        documents:
          document === undefined || one.documents.includes(document)
            ? one.documents
            : [...one.documents, document],
      });
    }
    revisions.#take([...byRevision.values()]);
    return revisions;
  }

  /** Takes the revisions the pod held before the step, every revision of each of their records among them. */
  #take(held: readonly HeldRevision[]): void {
    const revised = new Set(held.flatMap(({ previous }) => previous));
    for (const {
      record,
      revision,
      version,
      changed,
      observed,
      ...one
    } of held) {
      for (const document of one.documents)
        this.#documents.set(revision, document);
      this.#add(record, version, one.sourceVersion, changed, revision);
      const before = this.#before.get(record) ?? [];
      if (!before.some((each) => each.revision === revision))
        this.#before.set(record, [
          ...before,
          { revision, ...(changed === undefined ? {} : { changed }) },
        ]);
      if (revised.has(revision)) continue;
      const heads = this.#heads.get(record) ?? [];
      if (!heads.some((head) => head.revision === revision))
        this.#heads.set(record, [
          ...heads,
          {
            revision,
            version,
            ...(observed === undefined ? {} : { observed }),
          },
        ]);
    }
  }

  /** Reads, in one batch from the store kept beside the pod, what it holds of the records not read yet. */
  #load(records: readonly string[]): void {
    const store = this.#store;
    if (store === undefined) return;
    const unread = [...new Set(records)].filter(
      (record) => !this.#loaded.has(record),
    );
    if (unread.length === 0) return;
    const held = timedSync("arrivals.held.store", () =>
      store.revisionsOf(unread),
    );
    for (const record of unread) this.#loaded.add(record);
    for (const [record, files] of held.files)
      this.#recordFiles.set(record, new Set(files));
    for (const [record, kinds] of held.kinds)
      this.#kinds.set(record, new Set(kinds));
    this.#take(held.revisions);
  }

  /** The record's heads and the files that hold its revisions and its type, as read before the step. */
  held(record: string): {
    readonly heads: readonly string[];
    readonly files: readonly string[];
  } {
    return {
      heads: (this.#heads.get(record) ?? [])
        .map(({ revision }) => revision)
        .sort(),
      files: [...(this.#recordFiles.get(record) ?? [])].sort(),
    };
  }

  /** The types the pod's record files give the record, as read before the step. */
  kindsOf(record: string): readonly string[] {
    return [...(this.#kinds.get(record) ?? [])].sort();
  }

  /** Whether the record's one head is at the version (A4). */
  isCurrent(record: string, version: string): boolean {
    const heads = this.#heads.get(record) ?? [];
    return heads.length === 1 && heads[0]?.version === version;
  }

  #add(
    record: string,
    version: string,
    source: string | undefined,
    changed: string | undefined,
    revision: string,
  ) {
    const versions = this.#versions.get(record) ?? new Set();
    versions.add(version);
    this.#versions.set(record, versions);
    const told = this.#held.get(record) ?? new Set();
    told.add(held(version, source, changed));
    this.#held.set(record, told);
    const holding = this.#holding.get(record) ?? new Map<string, string>();
    holding.set(held(version, source, changed), revision);
    this.#holding.set(record, holding);
  }

  /** The revision of the record holding the arrival's version, source version and source change time, if one does. */
  holding(arrival: Arrival): string | undefined {
    return this.#holding
      .get(arrival.record.value)
      ?.get(
        held(
          arrival.version.value,
          statedOnRevision(arrival, `${PAV}version`),
          statedOnRevision(arrival, LAST_UPDATE_ON),
        ),
      );
  }

  /** What the document the pod holds says of how it was reached. */
  async #reachedBy(document: string): Promise<Reached> {
    const known = this.#reached.get(document);
    if (known !== undefined) return known;
    const { context } = this;
    const bytes = await context.pod.read(
      this.layout.place(`${PROV}Entity`).path(document),
    );
    const reached: Reached =
      bytes === undefined
        ? { answered: false, transmitter: undefined }
        : reachedIn(
            await parseGraph(bytes, document, context.newStore),
            iri(document),
          );
    this.#reached.set(document, reached);
    return reached;
  }

  /**
   * The revisions of the arrival's record that the pod held before the step and the arrival contradicts: each from a
   * live pull of the arrival's source whose source change time is later than the arrival's. None for an arrival with no
   * source change time, or that came by another path than a live pull.
   */
  async contradictedBy(arrival: Arrival): Promise<string[]> {
    const changed = statedOnRevision(arrival, LAST_UPDATE_ON);
    if (arrival.pullSource === undefined || changed === undefined) return [];
    const record = arrival.record.value;
    const later = (this.#before.get(record) ?? []).filter(
      (one) => one.changed !== undefined && laterInUtc(one.changed, changed),
    );
    if (later.length === 0) return [];
    const contradicted: string[] = [];
    for (const { revision } of later) {
      const document = this.#documents.get(revision);
      if (
        document !== undefined &&
        pullSourceOf(await this.#reachedBy(document)) === arrival.pullSource
      )
        contradicted.push(revision);
    }
    return contradicted.sort();
  }

  /**
   * The files of the set and the syncs every reading of the ladder reads whatever records it is for: the judgments,
   * the acts, which hold the snapshots, and the documents, which name their transmitters and when they were retrieved.
   */
  #sharedFiles(): Promise<Union> {
    this.#shared ??= (async () => {
      const { context, layout } = this;
      const folders = [
        ...layout.actFolders,
        layout.place(`${CASCADE}Judgment`).folder,
        layout.place(`${PROV}Entity`).folder,
      ].filter((folder): folder is string => folder !== undefined);
      const shared = (await context.pod.list(""))
        .filter(
          (path) => layout.inSnapshotSet(path) || layout.inSyncsFolder(path),
        )
        .filter((path) => folders.some((folder) => path.startsWith(folder)));
      const union = new Union(context.newStore());
      await timedAside("arrivals.shared.podFiles", () =>
        podFiles(context.pod, layout, context.address, union, shared),
      );
      return union;
    })();
    return this.#shared;
  }

  /**
   * Reads, for each of the records, its current version as the ladder picks it (C2), from the store kept beside the pod:
   * it holds the pod as it stood before the step, so the files the step holds for a record are taken in beside it. A
   * pod opened with no store reads it through queries/derivations/current-revisions.rq over its files instead.
   */
  async #readCurrent(asked: readonly string[]): Promise<void> {
    const ladder = this.#store ?? this.context.held;
    if (ladder === undefined) return this.#deriveCurrent(asked);
    const pending = asked.flatMap((record) => this.#pending.get(record) ?? []);
    const current = timedSync("arrivals.current.store", () =>
      pending.length === 0
        ? ladder.currentOf(asked)
        : ladder.currentWith(asked, pending),
    );
    for (const record of asked) this.#current.set(record, current.get(record));
  }

  /** `#readCurrent` over the pod's files and the files the step holds, through the vocabulary's derivation. */
  async #deriveCurrent(records: readonly string[]): Promise<void> {
    const { context } = this;
    const union = await this.#sharedFiles();
    const graphs: string[] = [];
    const paths = records.flatMap((record) => [
      ...(this.#recordFiles.get(record) ?? []),
    ]);
    await timedAside("arrivals.current.podFiles", () =>
      podFiles(context.pod, this.layout, context.address, union, paths),
    );
    graphs.push(...paths.map((path) => context.address + path));
    for (const record of records)
      for (const { path, bytes } of this.#pending.get(record) ?? []) {
        const graph = `${context.address}${path}#held`;
        await union.loadTurtle(bytes, graph);
        graphs.push(graph);
      }
    await (
      await derivationsOf(context.vocabulary)
    ).derive(union, LADDER_LENS, undefined, CURRENT_REVISIONS);
    const { rows } = await union.select(
      `SELECT ?record ?current WHERE {
        VALUES ?record { ${records.map((record) => `<${record}>`).join(" ")} }
        ?record <${PAV}hasCurrentVersion> ?current
      }`,
    );
    for (const graph of [...graphs, DERIVED + LADDER_LENS])
      await union.drop(graph);
    for (const record of records) this.#current.set(record, undefined);
    for (const row of rows)
      this.#current.set(
        row.get("record")?.value ?? "",
        row.get("current")?.value ?? "",
      );
  }

  /**
   * Whether the arrival can write nothing only by being at the record's current version: a revision of the record
   * holds its version but not with its source version and source change time, and it carries a source change time.
   */
  #readsTheLadder(arrival: Arrival): boolean {
    const record = arrival.record.value;
    const version = arrival.version.value;
    const changed = statedOnRevision(arrival, LAST_UPDATE_ON);
    const told = held(
      version,
      statedOnRevision(arrival, `${PAV}version`),
      changed,
    );
    return (
      !(this.#held.get(record)?.has(told) ?? false) &&
      (this.#versions.get(record)?.has(version) ?? false) &&
      changed !== undefined
    );
  }

  /** Reads the ladder once for every record among the arrivals that `repeats` will read it for. */
  async prepare(arrivals: readonly Arrival[]): Promise<void> {
    this.#load(arrivals.map(({ record }) => record.value));
    await this.#readCurrent([
      ...new Set(
        arrivals
          .filter((arrival) => this.#readsTheLadder(arrival))
          .map(({ record }) => record.value)
          .filter((record) => !this.#current.has(record)),
      ),
    ]);
  }

  /**
   * Whether the arrival writes nothing (A3, A4): a revision of the record holds its version, source version and source
   * change time; it carries no source change time and the record holds its version; or it is at the record's current
   * version. A version the record does not hold cannot be its current one, so the ladder is read only for an arrival
   * of a held version under a new stamp.
   */
  async repeats(arrival: Arrival): Promise<boolean> {
    const record = arrival.record.value;
    const version = arrival.version.value;
    if (this.#readsTheLadder(arrival)) {
      if (!this.#current.has(record)) await this.#readCurrent([record]);
      return this.#current.get(record) === version;
    }
    const told = held(
      version,
      statedOnRevision(arrival, `${PAV}version`),
      statedOnRevision(arrival, LAST_UPDATE_ON),
    );
    return (
      (this.#held.get(record)?.has(told) ?? false) ||
      (this.#versions.get(record)?.has(version) ?? false)
    );
  }

  /** Adds the record and its version, and holds the revision after each of the record's heads (A2, A5) until `write`. */
  async revise(arrival: Arrival, writes: StepWrites): Promise<string> {
    const record = arrival.record.value;
    const recordFiles =
      arrival.recordTriples.length > 0
        ? [
            {
              path: arrival.place.path(record),
              triples: arrival.recordTriples,
              bytes: ntriples(arrival.recordTriples),
            },
          ]
        : [];
    for (const { path, triples, bytes } of recordFiles)
      writes.add(path, { bytes, triples }, CONTENT_WAVE);
    writes.add(
      this.layout.version(arrival.place, arrival.version.value),
      arrival.versionTriples,
      CONTENT_WAVE,
      "version",
    );
    const placeholder = iri(THIS_REVISION);
    const previous = (this.#heads.get(record) ?? [])
      .map(({ revision }) => revision)
      .sort();
    const triples: Triple[] = [
      ...arrival.statements,
      [placeholder, iri(TYPE), iri(`${CASCADE}Revision`)],
      [placeholder, iri(`${CASCADE}revisionOf`), arrival.record],
      [placeholder, iri(`${CASCADE}version`), arrival.version],
      [
        placeholder,
        iri(`${PROV}generatedAtTime`),
        literal(arrival.at, DATE_TIME),
      ],
      [placeholder, iri(OBSERVED_AS_OF), arrival.observedAsOf],
      [placeholder, iri(GENERATED_BY), iri(arrival.by)],
      ...previous.map((head): Triple => [
        placeholder,
        iri(`${PROV}wasRevisionOf`),
        iri(head),
      ]),
    ];
    const { value: name } = await named(triples, `the revision of ${record}`);
    const stated = renamedWithin(triples, THIS_REVISION, name);
    const revision: [string, Uint8Array] = [
      this.layout.revision(arrival.place, name),
      ntriples(stated),
    ];
    this.#files.push([revision[0], { bytes: revision[1], triples: stated }]);
    const paths = this.filesOf.get(record) ?? [];
    paths.push(
      arrival.place.path(record),
      this.layout.version(arrival.place, arrival.version.value),
      revision[0],
    );
    this.filesOf.set(record, paths);
    for (const [subject, predicate, object] of arrival.versionTriples)
      if (
        subject.value === arrival.version.value &&
        predicate.value === PATIENT &&
        object.termType === "NamedNode"
      )
        this.patients.add(object.value);
    const pending = this.#pending.get(record) ?? recordFiles;
    this.#pending.set(record, [
      ...pending,
      { path: revision[0], triples: stated, bytes: revision[1] },
    ]);
    this.#current.delete(record);
    const observed = arrival.observedAsOf.value;
    const changed = statedOnRevision(arrival, LAST_UPDATE_ON);
    const heads = this.#heads.get(record) ?? [];
    const days = Math.max(
      0,
      ...(arrival.writersClock
        ? heads.map(({ observed: head }) =>
            head === undefined ? 0 : daysBefore(observed, head),
          )
        : []),
      ...(arrival.retrievedByWriter !== undefined && changed !== undefined
        ? [daysBefore(arrival.retrievedByWriter, changed)]
        : []),
    );
    if (days >= 1) this.clockBehind.push({ revision: name, days });
    this.#heads.set(record, [
      { revision: name, version: arrival.version.value, observed },
    ]);
    this.#add(
      record,
      arrival.version.value,
      statedOnRevision(arrival, `${PAV}version`),
      changed,
      name,
    );
    return name;
  }

  /** The findings the pod holds of each kind: each one's targets, and its contradicted revisions. */
  async #findingsHeld(): Promise<
    Map<
      string,
      { name: string; targets: Set<string>; contradicted: Set<string> }[]
    >
  > {
    const { context, layout } = this;
    const folder = layout.place(FINDING).folder ?? "";
    const held = new Map<
      string,
      { name: string; targets: Set<string>; contradicted: Set<string> }[]
    >();
    for (const path of await context.pod.list(folder)) {
      const bytes = await context.pod.read(path);
      if (bytes === undefined) continue;
      const graph = await parseGraph(
        bytes,
        context.address + path,
        context.newStore,
      );
      for (const finding of graph.subjects(TYPE, iri(FINDING)))
        for (const { value: kind } of graph.objects(finding, `${OA}hasBody`))
          held.set(kind, [
            ...(held.get(kind) ?? []),
            {
              name: finding.value,
              targets: new Set(
                graph
                  .objects(finding, `${OA}hasTarget`)
                  .map(({ value }) => value),
              ),
              contradicted: new Set(
                graph.objects(finding, CONTRADICTED).map(({ value }) => value),
              ),
            },
          ]);
    }
    return held;
  }

  /**
   * Whether an act in the first-parent ancestry of the writer's last snapshot filed one of the findings, by its path, that
   * no person's judgment answers: neither an Acknowledged of its kind nor a ClockDiscounted of that act stands, each
   * naming the act that filed it.
   */
  async #firstParentsFiledUnanswered(
    findings: ReadonlySet<string>,
  ): Promise<boolean> {
    const head = this.context.lastSnapshot;
    if (head === undefined || findings.size === 0) return false;
    const stands = (answer: string): string => `
          ?${answer} prov:wasAttributedTo/a prov:Person .
          FILTER NOT EXISTS { ?retraction prov:invalidated ?${answer} }
          FILTER NOT EXISTS {
            ?replacing dct:replaces ?${answer}
            FILTER NOT EXISTS { ?undoing prov:invalidated ?replacing }
          }`;
    return (await this.#sharedFiles()).ask(`
      PREFIX cascade: <${CASCADE}>
      PREFIX dct: <http://purl.org/dc/terms/>
      PREFIX prov: <${PROV}>
      ASK {
        VALUES ?path { ${[...findings].map((path) => `"${path}"`).join(" ")} }
        <${head}> cascade:firstParentSnapshot* ?snapshot .
        ?snapshot cascade:fileAddedToSet ?path ; prov:wasGeneratedBy ?act .
        FILTER NOT EXISTS {
          ?acknowledgement cascade:verdict cascade:Acknowledged ; cascade:answersWarningOfKind cascade:ClockBehind ;
            prov:hadMember ?act .${stands("acknowledgement")}
        }
        FILTER NOT EXISTS {
          ?discount cascade:verdict cascade:ClockDiscounted ; prov:hadMember ?act .${stands("discount")}
        }
      }`);
  }

  /** Adds a finding of the kind, its subject named by its triples (cascade:FindingNamingRule). */
  async #file(
    writes: StepWrites,
    content: (subject: NamedNode) => Triple[],
  ): Promise<void> {
    const name = await findingName(content(iri(THIS_FINDING)));
    writes.add(
      this.layout.place(FINDING).path(name),
      content(iri(name)),
      FINDING_WAVE,
      "finding",
    );
  }

  /**
   * Adds the step's findings, after the revisions they name (W1): one that its source reported older states, naming every
   * record that went back but those a finding the pod holds already names with each revision it contradicts; and one
   * that the writer's clock was behind, naming every revision the step wrote that shows it, unless an act in the
   * first-parent ancestry of the writer's last snapshot filed one that no person's judgment answers.
   */
  async #fileFindings(
    writes: StepWrites,
    wentBack: readonly WentBack[],
  ): Promise<void> {
    if (wentBack.length === 0 && this.clockBehind.length === 0) return;
    const held = await this.#findingsHeld();
    const fresh = wentBack.filter(
      ({ older, contradicted }) =>
        !(held.get(OLDER_STATES) ?? []).some(
          ({ targets, contradicted: named }) =>
            targets.has(older) && contradicted.every((one) => named.has(one)),
        ),
    );
    const classified = (subject: NamedNode, kind: string): Triple[] => [
      [subject, iri(TYPE), iri(FINDING)],
      [subject, iri(`${OA}hasBody`), iri(kind)],
      [subject, iri(`${OA}motivatedBy`), iri(`${OA}classifying`)],
    ];
    if (fresh.length > 0)
      await this.#file(writes, (subject) => [
        ...classified(subject, OLDER_STATES),
        ...fresh.flatMap(({ older, contradicted }): Triple[] => [
          [subject, iri(`${OA}hasTarget`), iri(older)],
          ...contradicted.map((one): Triple => [
            subject,
            iri(CONTRADICTED),
            iri(one),
          ]),
        ]),
      ]);
    const clocks = new Set(
      (held.get(CLOCK_BEHIND) ?? []).map(({ name }) =>
        this.layout.place(FINDING).path(name),
      ),
    );
    if (
      this.clockBehind.length > 0 &&
      !(await this.#firstParentsFiledUnanswered(clocks))
    )
      await this.#file(writes, (subject) => [
        ...classified(subject, CLOCK_BEHIND),
        [
          subject,
          iri(DAYS_BEHIND),
          literal(
            String(Math.max(...this.clockBehind.map(({ days }) => days))),
            `${XSD}integer`,
          ),
        ],
        ...this.clockBehind.map(({ revision }): Triple => [
          subject,
          iri(`${OA}hasTarget`),
          iri(revision),
        ]),
      ]);
  }

  /**
   * Adds the revisions held, after every file before them (W1), then the step's findings, and frees what the ladder was
   * read over.
   */
  async write(
    writes: StepWrites,
    wentBack: readonly WentBack[] = [],
  ): Promise<void> {
    for (const [path, triples] of this.#files)
      writes.add(path, triples, REVISION_WAVE, "revision");
    await this.#fileFindings(writes, wentBack);
    const shared = this.#shared;
    this.#shared = undefined;
    if (shared !== undefined) freed(await shared);
  }
}

/** Refuses a graph holding a statement about no record, version, arrival, document or import (A14). */
function refuseUnaccounted(graph: Graph, document: NamedNode, where: string) {
  if (graph.match(document, TYPE, iri(`${PROV}Entity`)).length === 0)
    throw new Refusal(`${where}'s graph does not describe its document`);
  // Each triple a graph gives is one of its own `triples`, so a triple is told by itself.
  const accounted = new Set<Triple>();
  const add = (triples: Iterable<Triple>): void => {
    for (const triple of triples) accounted.add(triple);
  };
  add(graph.closure(document));
  for (const activity of graph.subjects(USED, document))
    add(graph.closure(activity));
  for (const arrival of graph.subjects(ARRIVED_AS)) {
    add(graph.closure(arrival));
    for (const selector of selectorsOf(graph, arrival))
      add(graph.closure(selector));
  }
  for (const version of graph.subjects(SPECIALIZATION_OF)) {
    if (version.termType !== "NamedNode") continue;
    add(graph.inName(version.value));
    for (const record of graph.objects(version, SPECIALIZATION_OF))
      add(graph.match(record));
  }
  scanned(graph.triples.length);
  if (graph.triples.some((triple) => !accounted.has(triple)))
    throw new Refusal(
      `${where}'s graph holds a statement about no record, version, arrival, document or import`,
    );
}

/** Each record's arrival in a document's graph, in the order of their versions' names. */
function arrivals(
  layout: Layout,
  graph: Graph,
  by: string,
  where: string,
): Arrival[] {
  return graph
    .subjects(ARRIVED_AS)
    .flatMap((arrival) =>
      graph
        .objects(arrival, ARRIVED_AS)
        .map((version) => ({ arrival, version })),
    )
    .sort((a, b) => (a.version.value < b.version.value ? -1 : 1))
    .map(({ arrival, version }): Arrival => {
      const [record] = graph.objects(version, SPECIALIZATION_OF);
      if (version.termType !== "NamedNode" || record?.termType !== "NamedNode")
        throw new Refusal(
          `${where}: ${version.value} is the version of no record`,
        );
      const [at] = graph
        .objects(arrival, GENERATED_BY)
        .flatMap((activity) => graph.objects(activity, STARTED));
      if (at === undefined)
        throw new Refusal(
          `${where}: an arrival of ${record.value} came from no import that started`,
        );
      const documents = graph.objects(arrival, DERIVED_FROM);
      const answered = documents.flatMap((document) =>
        graph.objects(document, `${CASCADE}answeredAsOf`),
      );
      const retrieved = documents.flatMap((document) =>
        graph.objects(document, `${PAV}retrievedOn`),
      );
      const [observedAsOf = at] = [
        ...answered,
        ...retrieved,
        ...graph.objects(arrival, LAST_UPDATE_ON).filter(zonedChangeTime),
      ];
      const [reached] = documents.map((document) => reachedIn(graph, document));
      const pullSource =
        documents.length === 1 && reached !== undefined
          ? pullSourceOf(reached)
          : undefined;
      const retrievedByWriter =
        pullSource === "" ? reached?.retrieved : undefined;
      return {
        record,
        place: recordPlace(layout, graph, record, where).place,
        recordTriples: graph.match(record),
        version,
        versionTriples: graph.inName(version.value),
        statements: revisionStatements(graph, arrival),
        at: at.value,
        observedAsOf,
        by,
        writersClock:
          retrievedByWriter !== undefined ||
          (answered.length === 0 && observedAsOf === at),
        ...(pullSource === undefined ? {} : { pullSource }),
        ...(retrievedByWriter === undefined ? {} : { retrievedByWriter }),
        changeTimesDropped: graph
          .objects(arrival, LAST_UPDATE_ON)
          .filter((changed) => !zonedChangeTime(changed))
          .map(written),
      };
    });
}

/** The import's description the adapter gave with the document: its label, start and association, as `name`. */
function importDescription(
  graph: Graph,
  document: NamedNode,
  name: string,
  where: string,
): Triple[] {
  const [activity] = graph.subjects(USED, document);
  if (activity === undefined)
    throw new Refusal(
      `${where}'s graph names no import that used its document`,
    );
  return renamed(
    graph.closure(activity).filter(([, p]) => p.value !== USED),
    activity,
    iri(name),
  );
}

/** An act's description, stating once that the act is a `kind` (A11, A12). */
function typedAs(
  triples: readonly Triple[],
  act: NamedNode | BlankNode,
  kind: string,
): Triple[] {
  return [
    ...triples.filter(
      ([s, p, o]) =>
        !(
          s.termType === act.termType &&
          s.value === act.value &&
          p.value === TYPE &&
          o.value === kind
        ),
    ),
    [act, iri(TYPE), iri(kind)],
  ];
}

/** What the export says of a document; an export the importer cannot read is refused (A14). */
function read(found: ExportDocument, started: string): Uint8Array {
  try {
    return found.facts(started);
  } catch (error) {
    throw new Refusal(
      `${found.path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * The stages of a convert, as its adapter timed them, recorded as spans that sit inside `arrivals.convert`. A trace
 * draws them from `began`, when the convert did, end to end on one track, which is the order they ran in.
 */
function adapterSpans(conversion: Conversion, began: number): void {
  let stageAt = began;
  for (const [stage, seconds] of conversion.timings) {
    recorded(`adapter.stage:${stage}`, seconds * 1000, 1, {
      track: "Adapter stages",
      start: stageAt,
    });
    stageAt += seconds * 1000;
  }
}

/** The adapter's answer, a document failure being the document refused (A14). */
async function refusing<T>(path: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (isAdapterError(error) && error.kind === "document")
      throw new Refusal(`${path}: ${error.message}`);
    throw error;
  }
}

/** The refusal of a document no adapter of its media type accepts (A14). */
function unaccepted(found: ExportDocument): Refusal {
  return new Refusal(
    `${found.path}: no adapter of ${found.mediaType} accepts it`,
  );
}

/** The first adapter of the document's media type that accepts it; none accepting it refuses the step (A14). */
async function accepting(
  adapters: AdaptersOf,
  found: ExportDocument,
  document: AdapterDocument,
): Promise<Adapter> {
  for (const adapter of adapters(found.mediaType))
    if (await refusing(found.path, () => adapter.accepts(document)))
      return adapter;
  throw unaccepted(found);
}

/**
 * What `convert` gives for a document that its adapter, the only one of its media type, is not asked about first: a
 * conversion that fails with kind `document` says the adapter does not accept the document, which is refused (A14).
 */
async function convertedUnasked(
  found: ExportDocument,
  convert: () => Promise<Conversion>,
): Promise<Conversion> {
  try {
    return await convert();
  } catch (error) {
    if (isAdapterError(error) && error.kind === "document")
      throw unaccepted(found);
    throw error;
  }
}

/** A server's record, named by its base URL and stating it normalised (A16, A17), or none for a base that cannot be. */
async function serverRecord(
  layout: Layout,
  base: string,
): Promise<
  { record: NamedNode; place: Placement; triples: Triple[] } | undefined
> {
  const place = layout.records(SERVER);
  if (place === undefined)
    throw new Error(`the layout files no ${SERVER} under records/`);
  let record: NamedNode;
  let normalised: string;
  try {
    record = iri(await serverName(base));
    normalised = normalisedBaseUrl(base);
  } catch {
    return undefined;
  }
  return {
    record,
    place,
    triples: [
      [record, iri(TYPE), iri(SERVER)],
      [record, iri(SERVER_BASE_URL), literal(normalised)],
    ],
  };
}

/**
 * Files an export's documents, each converted by the first adapter of its media type that accepts it: A1 to A11, with
 * the import named by a new random ID (N7), and the refusals of A14. Every document whose bytes the pod does not keep
 * is kept, whether or not it wrote a revision (A10). `onProgress` is told of each conversion as its
 * adapter is found, which is as it begins where one adapter takes the document's media type: that one is not asked
 * whether it accepts the document, and refuses it, once converted, where its conversion says it does not. Where `asked.sourceSchema` is set, each document is also checked against the schema its format publishes.
 * The adapters are asked for only once a document is found that the pod does not keep, and the pod's revisions are read
 * once the first such document is converted: an export whose documents it keeps all makes no import, and gives no name.
 * Gives the import's name, the patient profiles the versions of its new revisions name, the files it wrote for each
 * record it revised, and each source change time an arrival stated that its revision does not carry, being no
 * `xsd:dateTime` that states its time zone.
 */
export async function fileExport(
  context: StepContext,
  documents: readonly ExportDocument[],
  adapters: () => Promise<AdaptersOf>,
  onProgress?: OnProgress,
  asked: Pick<ConvertOptions, "sourceSchema"> = {},
): Promise<{
  readonly activity: string | undefined;
  readonly patients: string[];
  readonly filesOf: ReadonlyMap<string, readonly string[]>;
  readonly changeTimesDropped: readonly ChangeTimeDropped[];
  readonly notCarried: readonly NotCarried[];
  readonly schemaRulesBroken: readonly SchemaRuleBroken[];
}> {
  const { pod, writes, newStore, time } = context;
  const changeTimesDropped: ChangeTimeDropped[] = [];
  const notCarried: NotCarried[] = [];
  const schemaRulesBroken: SchemaRuleBroken[] = [];
  const name = time.newId();
  const started = time.now();
  const { layout } = context;
  let revisions: Revisions | undefined;
  let adaptersOf: AdaptersOf | undefined;
  const kept = new Map<string, Triple[]>();
  const wentBack: WentBack[] = [];
  const served = new Set<string>();
  for (const [done, found] of documents.entries()) {
    const documentIri = await documentName(found.bytes);
    if (
      kept.has(documentIri) ||
      (await pod.read(layout.storedBytes.path(documentIri))) !== undefined
    )
      continue;
    const document: AdapterDocument = {
      iri: documentIri,
      bytes: found.bytes,
      facts: { iri: `${documentIri}#facts`, bytes: read(found, started) },
    };
    const loaded = (adaptersOf ??= await adapters());
    const conversion = await (async () => {
      // The only adapter of a media type is not asked: its conversion says whether it accepts the document.
      const candidates = loaded(found.mediaType);
      const [only] = candidates.length === 1 ? candidates : [];
      const adapter =
        only ??
        (await timedAside("arrivals.accepting", () =>
          accepting(loaded, found, document),
        ));
      await onProgress?.({ part: "converting", done, of: documents.length });
      return timedAside("arrivals.convert", async () => {
        const began = probed() ? performance.now() : 0;
        const convert = () =>
          adapter.convert(document, {
            notCarried: true,
            ...(asked.sourceSchema && { sourceSchema: true }),
          });
        const converted =
          only === undefined
            ? await refusing(found.path, convert)
            : await convertedUnasked(found, convert);
        adapterSpans(converted, began);
        return converted;
      });
    })();
    const held = (revisions ??= await timedAside("arrivals.revisionsOf", () =>
      Revisions.of(context, true),
    ));
    const graph = await timedAside("arrivals.parseGraph", () =>
      parseGraph(conversion.graph, documentIri, newStore),
    );
    const subject = iri(documentIri);
    timedSync("arrivals.refuseUnaccounted", () =>
      refuseUnaccounted(graph, subject, found.path),
    );
    const arriving = timedSync("arrivals.arrivals", () =>
      arrivals(layout, graph, name, found.path),
    );
    for (const { record, changeTimesDropped: dropped = [] } of arriving)
      for (const changeTime of dropped)
        changeTimesDropped.push({ record: record.value, changeTime });
    await timedAside("arrivals.revisions", async () => {
      await timedAside("arrivals.revisions.prepare", () =>
        held.prepare(arriving),
      );
      for (const arrival of arriving) {
        const repeated = await held.repeats(arrival);
        const older = repeated
          ? held.holding(arrival)
          : await held.revise(arrival, writes);
        if (older === undefined) continue;
        const contradicted = await held.contradictedBy(arrival);
        if (contradicted.length > 0) wentBack.push({ older, contradicted });
      }
    });
    writes.add(
      layout.storedBytes.path(documentIri),
      found.bytes,
      CONTENT_WAVE,
      "storedDocument",
    );
    for (const { gap, record, at, value } of conversion.findings)
      if (gap === SCHEMA_RULE_BROKEN)
        schemaRulesBroken.push({
          document: documentIri,
          path: found.path,
          at: `${record}${at}`,
          message: value ?? "",
        });
    const rows = conversion.notCarried ?? [];
    notCarried.push(
      ...rows.map((row) => ({
        document: documentIri,
        path: found.path,
        ...row,
      })),
    );
    writes.add(
      layout.place(`${PROV}Entity`).path(documentIri),
      [
        ...graph.closure(subject),
        ...notCarriedStatements(
          subject,
          rows,
          found.mediaType.includes("json"),
        ),
      ],
      CONTENT_WAVE,
    );
    kept.set(documentIri, importDescription(graph, subject, name, found.path));
    for (const base of graph.objects(subject, SERVER_BASE_URL)) {
      if (served.has(base.value)) continue;
      served.add(base.value);
      const server = await serverRecord(layout, base.value);
      if (server !== undefined)
        writes.add(
          server.place.path(server.record.value),
          server.triples,
          CONTENT_WAVE,
          "serverRecord",
        );
    }
  }
  if (revisions === undefined || kept.size === 0)
    return {
      activity: undefined,
      patients: [],
      filesOf: new Map(),
      changeTimesDropped,
      notCarried,
      schemaRulesBroken,
    };
  const filing = revisions;
  await timedAside("arrivals.revisions.write", () =>
    filing.write(writes, wentBack),
  );
  const patients = [...revisions.patients].sort();
  const { filesOf } = revisions;
  const descriptions = [...kept.values()];
  const forms = new Set(await Promise.all(descriptions.map(canonical)));
  if (forms.size > 1)
    throw new Refusal(
      "its documents disagree on the import's label, start or association",
    );
  writes.act({
    name,
    path: layout.place(`${PROV}Activity`, [USED]).path(name),
    triples: [
      ...typedAs(descriptions[0] ?? [], iri(name), DOCUMENT_IMPORT),
      ...[...kept.keys()].map((document): Triple => [
        iri(name),
        iri(USED),
        iri(document),
      ]),
    ],
  });
  return {
    activity: name,
    patients,
    filesOf,
    changeTimesDropped,
    notCarried,
    schemaRulesBroken,
  };
}

/**
 * An entry's statements with its session's start given, once they name one session and conform to the vocabulary's shapes.
 *
 * @throws Refusal when they do not.
 */
async function entryGraph(
  { newStore, time }: Pick<StepContext, "newStore" | "time">,
  entry: StepFile,
  shapes: Shapes,
  recorder?: { iri: string; typedInPod: boolean },
): Promise<{ graph: Graph; session: Triple[0] }> {
  let graph = await parseStepFile(entry, newStore);
  const activities = [
    ...new Map(
      [`${PROV}Activity`, HAND_ENTRY_SESSION].flatMap((kind) =>
        graph.subjects(TYPE, iri(kind)).map((act) => [written(act), act]),
      ),
    ).values(),
  ];
  if (activities.length !== 1)
    throw new Refusal(
      `${entry.name} holds ${activities.length} activities, not one`,
    );
  const [session] = activities as [Triple[0]];
  if (session.value === "urn:cascade:this-entry")
    throw new Refusal(
      `${entry.name} names its session urn:cascade:this-entry: an app mints a urn:uuid: for each entry session once, and keeps it`,
    );
  if (session.termType !== "NamedNode")
    throw new Refusal(`${entry.name}'s session has no name`);
  let [at] = graph.objects(session, STARTED);
  if (at === undefined) {
    at = literal(time.now(), DATE_TIME);
    graph = new Graph([...graph.triples, [session, iri(STARTED), at]]);
  }
  try {
    inUtc(at.value);
  } catch (error) {
    throw new Refusal(
      `${entry.name}'s session's start: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (
    recorder !== undefined &&
    !graph
      .closure(session)
      .some(
        ([, p, o]) => p.value === `${PROV}hadRole` && o.value === ENTERER_ROLE,
      )
  ) {
    const association = blank("recorder");
    const typed =
      recorder.typedInPod ||
      graph.match(iri(recorder.iri)).some(([, p]) => p.value === TYPE);
    graph = new Graph([
      ...graph.triples,
      [session, iri(`${PROV}qualifiedAssociation`), association],
      [association, iri(`${PROV}agent`), iri(recorder.iri)],
      [association, iri(`${PROV}hadRole`), iri(ENTERER_ROLE)],
      ...(typed
        ? []
        : [[iri(recorder.iri), iri(TYPE), iri(`${PROV}Person`)] as Triple]),
    ]);
  }
  const unfit = await shapes.resultLines(graph.triples);
  if (unfit.length > 0)
    throw new Refusal(
      `${entry.name} does not conform to the vocabulary's shapes: ${unfit.join("; ")}`,
    );
  return { graph, session };
}

/**
 * What the pod would say to an entry without filing it: why the vocabulary refuses it, when it does, or else its
 * statements, with the label the vocabulary gives each term.
 */
export async function entryChecked(
  context: Pick<StepContext, "newStore" | "time">,
  entry: StepFile,
  shapes: Shapes,
): Promise<
  | { refused: string }
  | { statements: readonly Triple[]; labels: ReadonlyMap<string, string> }
> {
  let graph: Graph;
  try {
    ({ graph } = await entryGraph(context, entry, shapes));
  } catch (error) {
    if (error instanceof Refusal) return { refused: error.message };
    throw error;
  }
  const declared = new Set(
    shapes.terms.flatMap(([s]) =>
      s.termType === "NamedNode" ? [s.value] : [],
    ),
  );
  const undeclared = [
    ...new Set(
      graph.triples
        .map(([, p]) => p.value)
        .filter((predicate) => predicate !== TYPE && !declared.has(predicate)),
    ),
  ].sort();
  if (undeclared.length > 0)
    return {
      refused: `${entry.name} states ${undeclared.join(", ")}, which the vocabulary does not declare`,
    };
  const labels = new Map<string, string>();
  for (const [s, p, o] of shapes.terms)
    if (p.value === RDFS_LABEL && o.termType === "Literal")
      labels.set(s.value, o.value);
  return { statements: graph.triples, labels };
}

/**
 * An entry: its session's description, and each draft as a record (N2) with its version and first revision (A12). An
 * entry that names no association in `cascade:EntererRole` is recorded by `recorder`, whoever runs the pod.
 */
export async function fileEntry(
  context: StepContext,
  entry: StepFile,
  shapes: Shapes,
  recorder: string,
): Promise<string> {
  const { graph, session } = await entryGraph(context, entry, shapes, {
    iri: recorderIri(recorder),
    typedInPod: await typedInPod(context, recorder),
  });
  const [at] = graph.objects(session, STARTED) as [Literal];
  const revisions = await Revisions.of(context);
  const records = new Map<string, NamedNode>();
  for (const draft of graph.subjects(TYPE)) {
    if (draft.termType !== "NamedNode") continue;
    const position = DRAFT.exec(draft.value)?.[1];
    if (position !== undefined)
      records.set(
        draft.value,
        iri(await enteredRecordName(session.value, Number(position))),
      );
    else if (revisions.held(draft.value).heads.length > 0)
      records.set(draft.value, draft);
  }
  const { layout } = context;
  const sessions = layout.place(`${PROV}Activity`);
  const stated = layout.place(
    `${PROV}Activity`,
    graph.match(session).map(([, p]) => p.value),
  );
  if (stated !== sessions)
    throw new Refusal(
      `${entry.name}: its session states what the layout files in ${stated.folder}, not ${sessions.folder}`,
    );
  const drafts = graph
    .subjects(SPECIALIZATION_OF)
    .sort((a, b) => (a.value < b.value ? -1 : 1));
  for (const draftVersion of drafts) {
    const [draft] = graph.objects(draftVersion, SPECIALIZATION_OF);
    const record = draft === undefined ? undefined : records.get(draft.value);
    if (draft === undefined || record === undefined)
      throw new Refusal(
        `${entry.name}: ${draftVersion.value} is the version of no draft`,
      );
    const { place, kind } = recordPlace(layout, graph, draft, entry.name);
    const within = (term: Term): boolean =>
      term.termType === "NamedNode" &&
      (term.value === draftVersion.value ||
        term.value.startsWith(`${draftVersion.value}#`));
    const content = renamedWithin(
      graph.triples
        .filter(([s]) => within(s))
        .map(
          ([s, p, o]): Triple =>
            [
              s,
              p,
              o.termType === "NamedNode" ? (records.get(o.value) ?? o) : o,
            ] as unknown as Triple,
        ),
      draftVersion.value,
      THIS_VERSION,
    );
    const version = await named(
      content,
      `${entry.name}: ${draftVersion.value}`,
    );
    const edit = record.value === draft.value;
    if (edit) {
      const heldAs = revisions
        .kindsOf(record.value)
        .filter((type) => layout.records(type) !== undefined);
      if (heldAs.length > 0 && !heldAs.includes(kind.value))
        throw new Refusal(
          `${entry.name}: ${record.value} is held as ${heldAs.join(", ")}, and the entry types it as ${kind.value}`,
        );
      if (revisions.isCurrent(record.value, version.value)) continue;
    }
    await revisions.revise(
      {
        record,
        place,
        recordTriples: edit ? [] : [[record, iri(TYPE), kind]],
        version,
        versionTriples: renamedWithin(content, THIS_VERSION, version.value),
        statements: [],
        at: at.value,
        observedAsOf: at,
        by: session.value,
        writersClock: true,
      },
      context.writes,
    );
  }
  await revisions.write(context.writes);
  const act = graph.closure(session);
  const described = agentsDescribed(graph, act);
  context.writes.act({
    name: session.value,
    path: sessions.path(session.value),
    triples: [
      ...typedAs(
        typedAs(act, session, `${PROV}Activity`),
        session,
        HAND_ENTRY_SESSION,
      ),
      ...described,
    ],
  });
  return session.value;
}

/**
 * What `graph` says of each agent the associations in `act` name by an IRI: its types, its label and its version, which
 * the act's file holds so that it can be read alone.
 */
function agentsDescribed(graph: Graph, act: readonly Triple[]): Triple[] {
  const agents = new Map(
    act
      .filter(
        ([, p, o]) => p.value === `${PROV}agent` && o.termType === "NamedNode",
      )
      .map(([, , o]) => [o.value, o] as const),
  );
  return [...agents.values()].flatMap((agent) =>
    graph
      .match(agent)
      .filter(
        ([, p]) =>
          p.value === TYPE ||
          p.value === RDFS_LABEL ||
          p.value === AGENT_VERSION,
      ),
  );
}

/** The version property each fact a connect reports is held as (A16). */
const REPORTED: readonly (readonly [keyof Reported, string])[] = [
  ["selfAssertedBaseUrl", `${CASCADE}selfAssertedBaseUrl`],
  ["authorizationEndpoint", `${CASCADE}authorizationEndpoint`],
  ["softwareName", `${CASCADE}serverSoftwareName`],
  ["softwareVersion", `${CASCADE}serverSoftwareVersion`],
  ["clientId", `${CASCADE}connectClientId`],
];

/**
 * A connect (A16): its act, named by a new random ID (N7), and a version of its server's record holding what the
 * server reported, with a revision after the record's last; a connect whose version is the one the record is at writes
 * nothing.
 */
export async function fileConnect(
  context: StepContext,
  connect: Reported,
): Promise<string | undefined> {
  const { writes, time, layout } = context;
  const name = time.newId();
  const started = time.now();
  const server = await serverRecord(layout, connect.fhirBase);
  if (server === undefined)
    throw new Refusal("the connect's FHIR base cannot be normalised");
  const placeholder = iri(THIS_VERSION);
  const content: Triple[] = [
    [placeholder, iri(SPECIALIZATION_OF), server.record],
    ...REPORTED.flatMap(([fact, property]): Triple[] => {
      const value = connect[fact];
      return value === undefined
        ? []
        : [[placeholder, iri(property), literal(value)]];
    }),
  ];
  const version = await named(content, "the connect's version");
  const revisions = await Revisions.of(context);
  const arrival: Arrival = {
    record: server.record,
    place: server.place,
    recordTriples: server.triples,
    version,
    versionTriples: renamed(content, placeholder, version),
    statements: [],
    at: started,
    observedAsOf: literal(started, DATE_TIME),
    by: name,
    writersClock: true,
  };
  if (await revisions.repeats(arrival)) return undefined;
  await revisions.revise(arrival, writes);
  await revisions.write(writes);
  const act = iri(name);
  writes.act({
    name,
    path: layout.place(`${PROV}Activity`).path(name),
    triples: [
      [act, iri(TYPE), iri(`${PROV}Activity`)],
      [act, iri(TYPE), iri(`${CASCADE}ConnectToServer`)],
      [act, iri(STARTED), literal(started, DATE_TIME)],
    ],
  });
  return name;
}
