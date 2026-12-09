import { Derivations, type SamesStillJoined, QUERIES } from "./derive.js";
import { ENTRY_PLACEHOLDER } from "./entries.js";
import { type Files, readText } from "./files.js";
import type { Layout } from "./layout.js";
import { counted, probed, timedAside } from "./probe.js";
import {
  blank,
  iri,
  type KeptLines,
  literal,
  ntriples,
  RDF,
  relativeTurtle,
  type Term,
  type Triple,
  XSD,
} from "./rdf.js";
import type { Union } from "./store.js";
export { ENTRY_PLACEHOLDER };

const PROV = "http://www.w3.org/ns/prov#";
const DCT = "http://purl.org/dc/terms/";
const SOLID = "http://www.w3.org/ns/solid/terms#";
const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const RDFS = "http://www.w3.org/2000/01/rdf-schema#";
const TYPE = `${RDF}type`;
const CURRENT_REFERENCE_VERSIONS = `${QUERIES}questions/pod/Which reference versions are current.rq`;

/** The pod a build is made for, as it stood after a step. */
export interface PodState {
  readonly address: string;
  /** The time of the step, an `xsd:dateTime`. */
  readonly at: string;
  /** None for a pod that was never titled: its manifest then holds no `dct:title`. */
  readonly title: string | undefined;
  /** The writer's last snapshot, which the manifest's build used. */
  readonly snapshot?: string;
  /** The hash of everything the build read, which the manifest names when a runtime may read the build back (C8). */
  readonly inputsHash?: string;
}

/** Adds the lens's derived state, and the files built from it, to a union holding a pod; returns those files. */
export type Derive = (
  union: Union,
  lens: string,
  pod: PodState,
  samesStillJoined?: SamesStillJoined,
) => Promise<ReadonlyMap<string, readonly Triple[]>>;

/** The software a pod's manifest says built it. */
export const RUNTIME = "cascade-runtime-js";

const ENTRY_MEMBER = "https://ns.cascadeprotocol.org/cascade#entryMember";

/** Each entry placeholder a view gives members (`cascade:entryMember`), by the view's address. */
function entryViews(
  views: readonly { view: string; triples: readonly Triple[] }[],
): Map<string, string> {
  const owner = new Map<string, string>();
  for (const { view, triples } of views)
    for (const [subject, predicate] of triples)
      if (
        predicate.value === ENTRY_MEMBER &&
        subject.value.startsWith(ENTRY_PLACEHOLDER)
      )
        owner.set(subject.value, view);
  return owner;
}

/**
 * A view's triples with each entry named in the view that holds it (N13): that view's address, `#`, and the hash its
 * placeholder carries, so an entry another view points to keeps its own view's name.
 */
function entriesInView(
  view: string,
  triples: readonly Triple[],
  owner: ReadonlyMap<string, string>,
): Triple[] {
  const named = (term: Term): Term =>
    term.termType === "NamedNode" && term.value.startsWith(ENTRY_PLACEHOLDER)
      ? iri(
          `${owner.get(term.value) ?? view}#${term.value.slice(ENTRY_PLACEHOLDER.length)}`,
        )
      : term;
  return triples.map(
    ([subject, predicate, object]) =>
      [named(subject), predicate, named(object)] as Triple,
  );
}

/**
 * A built file's bytes: a view as Turtle relative to itself, so that it holds no address of the pod; any other file as
 * N-Triples.
 */
export function builtFileBytes(
  layout: Layout,
  address: string,
  path: string,
  triples: Iterable<Triple>,
  kept?: KeptLines,
): Uint8Array {
  return layout.views.some(({ file }) => file === path)
    ? relativeTurtle(
        triples,
        address + path,
        layout.views.map(({ file }) => address + (file ?? "")),
        kept,
      )
    : ntriples(triples, kept);
}

/** A query's triples, with its file marked as a view built with these reference versions. */
function marked(
  file: string,
  triples: readonly Triple[],
  used: readonly string[],
): Triple[] {
  return [
    ...triples,
    [iri(file), iri(TYPE), iri(`${CASCADE}View`)],
    ...used.map((version): Triple => [
      iri(file),
      iri(`${PROV}wasDerivedFrom`),
      iri(version),
    ]),
  ];
}

/**
 * The type index of a pod at `address`: a registration for each view written, by default each the layout lists, and,
 * when any is, one for the views' folder, each named for the file or folder it registers, with its class, its file or folder, and
 * its title.
 */
export function typeIndex(
  address: string,
  layout: Layout,
  written: ReadonlySet<string> = new Set(
    layout.views.flatMap(({ file }) => file ?? []),
  ),
): Triple[] {
  const index = address + layout.typeIndex;
  const folder = layout.viewsPlacement;
  const views = layout.views
    .filter(({ file }) => written.has(file ?? ""))
    .map((view) => ({
      placement: view,
      listing: `${SOLID}instance`,
      path: view.file ?? "",
    }));
  const registered =
    views.length === 0
      ? []
      : [
          ...views,
          {
            placement: folder,
            listing: `${SOLID}instanceContainer`,
            path: folder.folder ?? "",
          },
        ];
  return [
    [iri(index), iri(TYPE), iri(`${SOLID}TypeIndex`)],
    [iri(index), iri(TYPE), iri(`${SOLID}UnlistedDocument`)],
    ...registered.flatMap(({ placement, listing, path }): Triple[] => {
      const name = path
        .replace(/\/$/, "")
        .replace(/^.*\//, "")
        .replace(/\.ttl$/, "");
      const registration = iri(`${index}#${name}`);
      return [
        [registration, iri(TYPE), iri(`${SOLID}TypeRegistration`)],
        [registration, iri(`${SOLID}forClass`), iri(placement.kind ?? "")],
        [registration, iri(listing), iri(address + path)],
        [registration, iri(`${DCT}title`), literal(placement.title ?? "")],
      ];
    }),
  ];
}

/** The triples of a pod's manifest. */
export function manifest(
  file: string,
  title: string | undefined,
  at: string,
  snapshot?: string,
  inputsHash?: string,
): Triple[] {
  const manifest = iri(`${file}#manifest`);
  const activity = blank("activity");
  const agent = blank("agent");
  const created = literal(at, `${XSD}dateTime`);
  return [
    [manifest, iri(TYPE), iri(`${CASCADE}PodManifest`)],
    ...(title === undefined
      ? []
      : [[manifest, iri(`${DCT}title`), literal(title)] as Triple]),
    [manifest, iri(`${DCT}created`), created],
    [manifest, iri(`${PROV}wasGeneratedBy`), activity],
    [activity, iri(TYPE), iri(`${PROV}Activity`)],
    [activity, iri(`${PROV}startedAtTime`), created],
    [activity, iri(`${PROV}wasAssociatedWith`), agent],
    ...(snapshot === undefined
      ? []
      : [[activity, iri(`${PROV}used`), iri(snapshot)] as Triple]),
    ...(inputsHash === undefined
      ? []
      : [
          [
            activity,
            iri(`${CASCADE}buildInputsHash`),
            literal(inputsHash),
          ] as Triple,
        ]),
    [agent, iri(TYPE), iri(`${PROV}SoftwareAgent`)],
    [agent, iri(`${RDFS}label`), literal(RUNTIME)],
  ];
}

/** The files the build's queries write, and the views among them that are written. */
export interface QueriedFiles {
  readonly files: ReadonlyMap<string, readonly Triple[]>;
  readonly held: ReadonlySet<string>;
}

/** The vocabulary's derivations, and the queries that write the layout's files, read once, run as they are. */
export interface VocabularyBuild {
  readonly derivations: Derivations;
  /** The texts of the queries the build runs, besides the derivations. */
  readonly queries: readonly string[];
  /** Adds the files the build writes to a union holding a pod and its derived state; returns them. */
  files(
    union: Union,
    pod: PodState,
  ): Promise<ReadonlyMap<string, readonly Triple[]>>;
  /**
   * The files the layout's queries write over a union holding a pod and its derived state, each added to the union
   * under its address as it is made, so the labels read the views: each view held, those `held` names when given, else
   * those the layout marks written always and those of a kind the union holds a record of.
   */
  queried(
    union: Union,
    address: string,
    held?: ReadonlySet<string>,
  ): Promise<QueriedFiles>;
  /** The views written: those `previous` names, those the layout marks written always, and those of a kind the union holds a record of. */
  held(
    union: Union,
    previous?: ReadonlySet<string>,
  ): Promise<ReadonlySet<string>>;
  /** The type index registering the views written, and the manifest. */
  closing(
    pod: PodState,
    held: ReadonlySet<string>,
  ): ReadonlyMap<string, readonly Triple[]>;
}

export async function vocabularyBuild(
  vocabulary: Files,
  layout: Layout,
): Promise<VocabularyBuild> {
  const derivations = await Derivations.of(vocabulary);
  const queries = new Map<string, string>();
  const read = async (path: string): Promise<void> => {
    queries.set(path, await readText(vocabulary, path));
  };
  await read(CURRENT_REFERENCE_VERSIONS);
  for (const { writtenBy } of layout.built) await read(QUERIES + writtenBy);
  const query = (path: string): string => queries.get(path) ?? "";
  const views = layout.views.map(({ file }) => file);
  // The views only: the labels are not worked out (#1124). Each view is held in the union, and no file is written.
  const groups = [layout.built.filter(({ file }) => views.includes(file))].map(
    (group) =>
      group
        .map(({ file, writtenBy }) => ({
          file: file ?? "",
          query: QUERIES + (writtenBy ?? ""),
        }))
        .sort((a, b) => (a.file < b.file ? -1 : 1)),
  );

  const viewsHeld = async (
    union: Union,
    previous: ReadonlySet<string> = new Set(),
  ): Promise<Set<string>> => {
    const held = new Set([
      ...previous,
      ...layout.views
        .filter(({ writtenAlways }) => writtenAlways)
        .flatMap(({ file }) => file ?? []),
    ]);
    const unheld = layout.views.filter(({ file }) => !held.has(file ?? ""));
    if (unheld.length > 0) {
      const { rows: kinds } = await union.select(
        `SELECT DISTINCT ?kind WHERE { VALUES ?kind { ${unheld.map(({ kind }) => `<${kind}>`).join(" ")} } ?record a ?kind }`,
      );
      const found = new Set(kinds.map((row) => row.get("kind")?.value));
      for (const { file, kind } of unheld)
        if (found.has(kind)) held.add(file ?? "");
    }
    return held;
  };

  const queried = (
    union: Union,
    address: string,
    given?: ReadonlySet<string>,
  ): Promise<QueriedFiles> =>
    timedAside("build.queried", async () => {
      const { rows } = await timedAside("build.queried.currentVersions", () =>
        union.select(query(CURRENT_REFERENCE_VERSIONS)),
      );
      const used = [
        ...new Set(rows.flatMap((row) => row.get("version")?.value ?? [])),
      ];
      const held =
        given ??
        (await timedAside("build.queried.viewsHeld", () => viewsHeld(union)));
      const files = new Map<string, readonly Triple[]>();
      for (const group of groups) {
        const todo = group.filter(
          ({ file }) => !views.includes(file) || held.has(file),
        );
        const make = async ({ file, query: path }: (typeof todo)[number]) => ({
          file,
          view: address + file,
          triples: await timedAside(`build.query:${file}`, async () => {
            const rows = await union.construct(query(path));
            counted(`build.query:${file}.rows`, rows.length);
            return rows;
          }),
        });
        // A probe times each view alone: run together they wait on one another and each span holds the others.
        const made: Awaited<ReturnType<typeof make>>[] = [];
        if (probed()) for (const one of todo) made.push(await make(one));
        else made.push(...(await Promise.all(todo.map(make))));
        await timedAside("build.queried.written", async () => {
          const owner = entryViews(
            made.filter(({ file }) => views.includes(file)),
          );
          for (const { file, view, triples } of made) {
            const written = marked(
              view,
              views.includes(file)
                ? entriesInView(view, triples, owner)
                : triples,
              used,
            );
            files.set(file, written);
            await union.add(written, address + file);
          }
        });
      }
      return { files, held };
    });

  const closing = (pod: PodState): ReadonlyMap<string, readonly Triple[]> =>
    new Map([
      // No view file is written into the pod (#1124), so the type index registers none.
      [layout.typeIndex, typeIndex(pod.address, layout, new Set())],
      [
        layout.manifest,
        manifest(
          pod.address + layout.manifest,
          pod.title,
          pod.at,
          pod.snapshot,
          pod.inputsHash,
        ),
      ],
    ]);

  const written = async (
    union: Union,
    pod: PodState,
  ): Promise<ReadonlyMap<string, readonly Triple[]>> => {
    const { files } = await queried(union, pod.address);
    const all = new Map(files);
    for (const [path, triples] of closing(pod)) {
      all.set(path, triples);
      await union.add(triples, pod.address + path);
    }
    return all;
  };
  return {
    derivations,
    queries: [...queries.values()],
    files: written,
    queried,
    held: viewsHeld,
    closing,
  };
}

/** The vocabulary's derivations and the queries that write the layout's files, read once, run as they are. */
export async function vocabularyDerive(
  vocabulary: Files,
  layout: Layout,
): Promise<Derive> {
  return deriveWith(await vocabularyBuild(vocabulary, layout));
}

/** The build's derivations and then its files, over a union. */
export function deriveWith(build: VocabularyBuild): Derive {
  return async (union, lens, pod, samesStillJoined) => {
    await build.derivations.derive(union, lens, samesStillJoined);
    return build.files(union, pod);
  };
}
