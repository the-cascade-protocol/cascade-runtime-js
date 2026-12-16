import type { PodStore } from "../src/index.js";
import { loadTurtle } from "./derived.js";
import { ShortReferences } from "../src/short-references.js";
import { labsStore } from "./lab-results.js";

/** A pod of 2,300 lab result entries, 1,100 of them noted once, the last 100 of those notes taken back: 1,000 notes stand. */
export async function notedStore(): Promise<PodStore> {
  const store = await labsStore(2300);
  const name = (n: number) =>
    `urn:uuid:00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const at = (n: number) =>
    new Date(Date.UTC(2026, 0, 1) + n * 7 * 3_600_000).toISOString();
  const notes = Array.from(
    { length: 1100 },
    (
      _,
      n,
    ) => `<${name(n)}> a oa:Annotation ; oa:motivatedBy oa:${n % 7 === 0 ? "questioning" : "commenting"} ;
      oa:hasTarget :r${n} ; oa:hasBody [ a oa:TextualBody ; rdf:value "Note ${n}" ] ;
      prov:wasAttributedTo :sally ; prov:generatedAtTime "${at(n).replace(".000Z", "Z")}"^^xsd:dateTime .`,
  );
  const taken = Array.from(
    { length: 100 },
    (
      _,
      n,
    ) => `:taking${n} a prov:Activity ; prov:invalidated <${name(1000 + n)}> ; prov:wasAssociatedWith :sally ;
      prov:startedAtTime "2026-12-01T00:00:00Z"^^xsd:dateTime .`,
  );
  await loadTurtle(
    store,
    "notes.ttl",
    `@prefix oa: <http://www.w3.org/ns/oa#> . @prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
     :sally a prov:Person .\n${notes.join("\n")}\n${taken.join("\n")}`,
  );
  new ShortReferences(store.db).workOut(0);
  return store;
}
