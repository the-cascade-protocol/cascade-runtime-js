import { counted } from "./probe.js";

export const XSD = "http://www.w3.org/2001/XMLSchema#";
export const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
export const XSD_STRING = `${XSD}string`;
export const RDF_LANG_STRING = `${RDF}langString`;

export interface NamedNode {
  readonly termType: "NamedNode";
  readonly value: string;
}

export interface BlankNode {
  readonly termType: "BlankNode";
  readonly value: string;
}

export interface Literal {
  readonly termType: "Literal";
  readonly value: string;
  readonly language: string;
  readonly datatype: NamedNode;
}

export type Term = NamedNode | BlankNode | Literal;

export type Triple = readonly [
  subject: NamedNode | BlankNode,
  predicate: NamedNode,
  object: Term,
];

export function iri(value: string): NamedNode {
  return { termType: "NamedNode", value };
}

/**
 * The IRI of a code in a code system: its URI space followed by the code percent-encoded as SPARQL's ENCODE_FOR_URI
 * does, every character but `A-Z a-z 0-9 - _ . ~` as `%` and two upper-case hexadecimal digits of its UTF-8.
 */
export function codeIri(uriSpace: string, code: string): string {
  return (
    uriSpace +
    encodeURIComponent(code).replace(
      /[!'()*]/g,
      (character) =>
        `%${(character.codePointAt(0) ?? 0).toString(16).toUpperCase()}`,
    )
  );
}

export function blank(value: string): BlankNode {
  return { termType: "BlankNode", value };
}

export function literal(
  value: string,
  datatypeOrLanguage?: string | { language: string },
): Literal {
  if (typeof datatypeOrLanguage === "object") {
    return {
      termType: "Literal",
      value,
      language: datatypeOrLanguage.language,
      datatype: iri(RDF_LANG_STRING),
    };
  }
  return {
    termType: "Literal",
    value,
    language: "",
    datatype: iri(datatypeOrLanguage ?? XSD_STRING),
  };
}

function quoted(text: string): string {
  const escaped = text
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r");
  return `"${escaped}"`;
}

/** Each term's written form, made once for a term that is asked for again, as a graph's terms are. */
const writtenOnce = new WeakMap<Term, string>();

/** The term as N-Triples writes it, which is also how two terms are told equal. */
export function written(term: Term): string {
  let made = writtenOnce.get(term);
  if (made === undefined) {
    made = writtenAnew(term);
    writtenOnce.set(term, made);
  }
  return made;
}

function writtenAnew(term: Term): string {
  switch (term.termType) {
    case "NamedNode":
      return `<${term.value}>`;
    case "BlankNode":
      return `_:${term.value}`;
    case "Literal":
      if (term.language) return `${quoted(term.value)}@${term.language}`;
      if (term.datatype.value === XSD_STRING) return quoted(term.value);
      return `${quoted(term.value)}^^<${term.datatype.value}>`;
  }
}

/** The triples as N-Triples, which every Turtle reader also reads. */
export function ntriples(
  triples: Iterable<Triple>,
  kept?: KeptLines,
  counting = true,
): Uint8Array {
  return lines(triples, written, kept, counting);
}

/**
 * The triples as Turtle, a triple to a line, with every IRI that is the file's own or a node inside it written
 * relative to it (`<>`, `<#…>`), and every IRI of one of `siblings` in the file's folder, or a node inside it, as its
 * name in that folder (`<variants.ttl#…>`), so the file holds no address of its own.
 */
export function relativeTurtle(
  triples: Iterable<Triple>,
  file: string,
  siblings: readonly string[] = [],
  kept?: KeptLines,
): Uint8Array {
  const folder = file.slice(0, file.lastIndexOf("/") + 1);
  const named = siblings.filter(
    (sibling) =>
      sibling !== file &&
      sibling.startsWith(folder) &&
      /^[^/:#?]+$/.test(sibling.slice(folder.length)),
  );
  return lines(
    triples,
    (term) => {
      if (term.termType !== "NamedNode") return written(term);
      if (term.value === file || term.value.startsWith(`${file}#`))
        return `<${term.value.slice(file.length)}>`;
      const sibling = named.find(
        (each) => term.value === each || term.value.startsWith(`${each}#`),
      );
      return sibling === undefined
        ? written(term)
        : `<${term.value.slice(folder.length)}>`;
    },
    kept,
  );
}

/**
 * What one written file is kept with across a pod's rebuilds: each triple's line by the triple, so
 * a triple written before (the same object, as a kept build hands back what did not change) is not written again; and
 * the lines last written, sorted, so the next writing sorts only the lines it adds and merges them in.
 */
export class KeptLines {
  readonly memo = new WeakMap<Triple, string>();
  sorted: readonly string[] | undefined;
  held: ReadonlySet<string> | undefined;
}

/** The `KeptLines` of each built file by its path, which hold only the paths a rebuild still builds. */
export class KeptFiles {
  readonly #of = new Map<string, KeptLines>();

  get size(): number {
    return this.#of.size;
  }

  of(path: string): KeptLines {
    let found = this.#of.get(path);
    if (found === undefined) {
      found = new KeptLines();
      this.#of.set(path, found);
    }
    return found;
  }

  /** Forgets the lines of each path not in `paths`: a file a rebuild no longer builds. */
  keepOnly(paths: ReadonlySet<string>): void {
    for (const path of [...this.#of.keys()])
      if (!paths.has(path)) this.#of.delete(path);
  }
}

/** The two sorted runs as one, in the order `sort()` gives. */
function merged(a: readonly string[], b: readonly string[]): string[] {
  const out = new Array<string>(a.length + b.length);
  let i = 0;
  let j = 0;
  let k = 0;
  while (i < a.length && j < b.length)
    out[k++] =
      (a[i] as string) <= (b[j] as string)
        ? (a[i++] as string)
        : (b[j++] as string);
  while (i < a.length) out[k++] = a[i++] as string;
  while (j < b.length) out[k++] = b[j++] as string;
  return out;
}

/** The triples' lines, sorted; given `kept`, as `KeptLines` says. */
function lines(
  triples: Iterable<Triple>,
  write: (term: Term) => string,
  kept?: KeptLines,
  counting = true,
): Uint8Array {
  const memo = kept?.memo;
  const found = new Set<string>();
  let serialised = 0;
  for (const triple of triples) {
    let line = memo?.get(triple);
    if (line === undefined) {
      const [subject, predicate, object] = triple;
      line = `${write(subject)} ${write(predicate)} ${write(object)} .
`;
      serialised += 1;
      memo?.set(triple, line);
    }
    found.add(line);
  }
  if (counting) {
    counted("built.lines.total", found.size);
    counted("built.lines.written", serialised);
  }
  let sorted: readonly string[];
  const before = kept?.held;
  if (kept?.sorted !== undefined && before !== undefined) {
    const added = [...found].filter((line) => !before.has(line)).sort();
    if (counting) counted("built.lines.sorted", added.length);
    const still =
      before.size + added.length === found.size
        ? kept.sorted
        : kept.sorted.filter((line) => found.has(line));
    sorted = added.length === 0 ? still : merged(still, added);
  } else {
    if (counting) counted("built.lines.sorted", found.size);
    sorted = [...found].sort();
  }
  if (kept !== undefined) {
    kept.sorted = sorted;
    kept.held = found;
  }
  return ENCODER.encode(sorted.join(""));
}

const ENCODER = new TextEncoder();
