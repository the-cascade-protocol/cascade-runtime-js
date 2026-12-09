import type { Layout } from "./layout.js";
import { blank, iri, literal, RDF, type Triple, XSD } from "./rdf.js";

const PROV = "http://www.w3.org/ns/prov#";
const DCT = "http://purl.org/dc/terms/";
const SOLID = "http://www.w3.org/ns/solid/terms#";
const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const RDFS = "http://www.w3.org/2000/01/rdf-schema#";
const TYPE = `${RDF}type`;

/** The software a pod's manifest says built it. */
export const RUNTIME = "cascade-runtime-js";

/** The type index of a pod at `address`: it registers nothing, as the pod holds no view (A15). */
export function typeIndex(address: string, layout: Layout): Triple[] {
  const index = address + layout.typeIndex;
  return [
    [iri(index), iri(TYPE), iri(`${SOLID}TypeIndex`)],
    [iri(index), iri(TYPE), iri(`${SOLID}UnlistedDocument`)],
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
