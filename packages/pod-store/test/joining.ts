import type { StoreRuleList } from "@cascade-runtime/runtime";
import { keepNegatives } from "../src/negatives.js";
import { newPodStore, PodIndex } from "../src/node.js";
import { entries, PREFIXES, reads } from "./derived.js";
import { ADDRESS, parsed, vocabulary } from "./fixtures.js";
import { meanings } from "./meanings.js";
import { matcherRules } from "./rule-list.js";

// Made-up files brought into a store one after the other, the matcher run on each import as a pod runs it: what one file
// says of each record, and the entries and the review they make.

/** One file's records, each by its name, as the class it is of and what the file says of it. */
export interface File {
  readonly from: string;
  /** The day the file was made, which orders what two files say of one record. */
  readonly made: string;
  readonly states: Readonly<Record<string, readonly [string, string]>>;
}

export const RULES: StoreRuleList = {
  version: "urn:uuid:2bb1663a-9588-4f16-a37c-bf5140f12a46",
  rules: await matcherRules(),
  negatives: meanings.negatives,
};

const unread = { read: () => Promise.resolve(undefined) };

/** A store that files are brought into. */
export class Joining {
  readonly index = new PodIndex(newPodStore(), unread, ADDRESS);
  /** How many files the matcher wrote, and how many of them at the last import. */
  readonly wrote: number[] = [];
  #imports = 0;
  readonly #last = new Map<string, string>();
  readonly #versions = new Map<string, string>();

  constructor(readonly rules: StoreRuleList = RULES) {
    keepNegatives(this.index.store.db, meanings.negatives);
  }

  async write(path: string, turtle: string): Promise<void> {
    await this.index.take([
      { path, triples: await parsed(PREFIXES + turtle, path) },
    ]);
  }

  /** Brings a file in, and runs the matcher on the import. A record the file says the same of as the last one is left. */
  async bring({ from, made, states }: File): Promise<void> {
    const at = this.#imports++;
    const act = `import${String(at)}`;
    const now = `"2026-07-01T00:${String(at).padStart(2, "0")}:00Z"^^xsd:dateTime`;
    let turtle = `:subject a cascade:Subject . :person a prov:Person . :${from} a cascade:Organization .
      :${act} a prov:Activity , cascade:DocumentImport ; prov:startedAtTime ${now} ; prov:used :d${String(at)} .
      :d${String(at)} a prov:Entity ; prov:wasAttributedTo :${from} ; prov:wasGeneratedBy [ prov:qualifiedAssociation [
        prov:hadRole cascade:CustodianRole ; prov:agent :${from} ] ] .\n`;
    for (const [record, [kind, says]] of Object.entries(states)) {
      const key = `${record} ${says}`;
      const held = this.#versions.get(key);
      const version = held ?? `${record}V${String(this.#versions.size)}`;
      if (held === undefined) {
        this.#versions.set(key, version);
        turtle += `:${record} a cascade:${kind} .
          :${version} prov:specializationOf :${record} ; cascade:patient :subject ${says} .\n`;
      }
      const revision = `${record}R${String(at)}`;
      const last = this.#last.get(record);
      turtle += `:${revision} a cascade:Revision ; cascade:revisionOf :${record} ; cascade:version :${version} ;
        prov:wasDerivedFrom :d${String(at)} ; prov:wasGeneratedBy :${act} ; prov:generatedAtTime ${now} ;
        ${last === undefined ? "" : `prov:wasRevisionOf :${last} ;`}
        cascade:observedAsOf "${made}T00:00:00Z"^^xsd:dateTime ; cascade:observedAsOfBasis cascade:ObservedFromDocumentCreated .\n`;
      this.#last.set(record, revision);
    }
    await this.write(`import${String(at)}.ttl`, turtle);
    const { files } = await this.index.held.match(
      `urn:x:${act}`,
      () => Promise.resolve(this.rules),
      vocabulary.layout,
    );
    this.wrote.push(files.length);
    await this.index.take(files);
  }

  /** What a person says of two records. */
  async judge(verdict: "Same" | "Different", a: string, b: string) {
    const name = `person${verdict}${a}${b}`;
    await this.write(
      `${name}.ttl`,
      `:${name} a cascade:Judgment ; cascade:verdict cascade:${verdict} ; prov:hadMember :${a} , :${b} ;
         prov:wasAttributedTo :person ; prov:generatedAtTime "2026-08-01T00:00:00Z"^^xsd:dateTime .`,
    );
  }

  /** Each entry's members, in order. */
  entries(): string[] {
    return entries(this.index.store);
  }

  /** What waits on the person, as its kind and what it names. */
  review(): string[] {
    return reads(this.index.store)
      .review()
      .map(
        ({ kind, names }) =>
          `${kind}: ${names
            .map((name) => name.iri.replace("urn:x:", ""))
            .sort()
            .join(" ")}`,
      )
      .sort();
  }
}

/** A store that took the files in the order given. */
export async function brought(
  files: readonly File[],
  rules = RULES,
): Promise<Joining> {
  const pod = new Joining(rules);
  for (const file of files) await pod.bring(file);
  return pod;
}

/** Every order of a few things. */
export const orders = <T>(of: readonly T[]): T[][] =>
  of.length < 2
    ? [[...of]]
    : of.flatMap((first, at) =>
        orders(of.filter((_, other) => other !== at)).map((rest) => [
          first,
          ...rest,
        ]),
      );
