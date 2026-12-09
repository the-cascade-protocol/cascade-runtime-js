import type { Layout } from "./layout.js";
import {
  blank,
  iri,
  type KeptLines,
  literal,
  ntriples,
  RDF,
  relativeTurtle,
  type Triple,
  XSD,
} from "./rdf.js";

const PROV = "http://www.w3.org/ns/prov#";
const DCT = "http://purl.org/dc/terms/";
const SOLID = "http://www.w3.org/ns/solid/terms#";
const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const RDFS = "http://www.w3.org/2000/01/rdf-schema#";
const TYPE = `${RDF}type`;

/** The software a pod's manifest says built it. */
export const RUNTIME = "cascade-runtime-js";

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
