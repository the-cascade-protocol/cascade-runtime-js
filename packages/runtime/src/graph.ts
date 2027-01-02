import { scanned } from "./probe.js";
import { blank, iri, literal, type Term, type Triple, written } from "./rdf.js";
import type { StoreFactory } from "./store.js";

type Subject = Triple[0];

/** A graph's triples in memory, each once. */
export class Graph {
  readonly triples: readonly Triple[];
  /** The triples by their subject, as `written` gives it. */
  readonly #bySubject = new Map<string, Triple[]>();

  /** `unique` says the triples are each once already, as `readNTriples` gives them. */
  constructor(triples: Iterable<Triple>, unique = false) {
    if (unique) this.triples = [...triples];
    else {
      const once = new Map<string, Triple>();
      for (const triple of triples)
        once.set(triple.map(written).join(" "), triple);
      this.triples = [...once.values()];
    }
    for (const triple of this.triples) {
      const subject = written(triple[0]);
      const held = this.#bySubject.get(subject);
      if (held === undefined) this.#bySubject.set(subject, [triple]);
      else held.push(triple);
    }
  }

  /** The triples matching each term given; an undefined term matches any. */
  match(subject?: Term, predicate?: string, object?: Term): Triple[] {
    if (subject === undefined) scanned(this.triples.length);
    const from =
      subject === undefined
        ? this.triples
        : (this.#bySubject.get(written(subject)) ?? []);
    return from.filter(
      ([, p, o]) =>
        (predicate === undefined || p.value === predicate) &&
        (object === undefined || written(o) === written(object)),
    );
  }

  objects(subject: Term, predicate: string): Term[] {
    return this.match(subject, predicate).map(([, , o]) => o);
  }

  subjects(predicate: string, object?: Term): Subject[] {
    const found = new Map<string, Subject>();
    for (const [s] of this.match(undefined, predicate, object))
      found.set(written(s), s);
    return [...found.values()];
  }

  /** Made on first use. */
  #byName: Map<string, Triple[]> | undefined;

  /** The triples whose subject is the named node or a fragment of it (`name#…`), in the order of `triples`. */
  inName(name: string): Triple[] {
    if (this.#byName === undefined) {
      this.#byName = new Map();
      scanned(this.triples.length);
      for (const triple of this.triples) {
        const subject = triple[0];
        if (subject.termType !== "NamedNode") continue;
        const base = subject.value.split("#", 1)[0] ?? "";
        const held = this.#byName.get(base);
        if (held === undefined) this.#byName.set(base, [triple]);
        else held.push(triple);
      }
    }
    return (this.#byName.get(name.split("#", 1)[0] ?? "") ?? []).filter(
      ([s]) => s.value === name || s.value.startsWith(`${name}#`),
    );
  }

  /** The node's triples, and those of every blank node they lead to. */
  closure(node: Term): Triple[] {
    const found: Triple[] = [];
    const seen = new Set<string>();
    const visit = (from: Term): void => {
      if (seen.has(written(from))) return;
      seen.add(written(from));
      for (const triple of this.match(from)) {
        found.push(triple);
        if (triple[2].termType === "BlankNode") visit(triple[2]);
      }
    };
    visit(node);
    return found;
  }
}

/**
 * The Turtle as a graph, as it writes it: no literal is rewritten, as a store would. Turtle that is N-Triples, as an
 * adapter's conversion is, is read here without a store.
 */
export async function parseGraph(
  turtle: Uint8Array,
  base: string,
  newStore: StoreFactory,
): Promise<Graph> {
  const read = readNTriples(turtle);
  return read === undefined
    ? new Graph(await newStore().parse(turtle, base))
    : new Graph(read, true);
}

class NotNTriples extends Error {}

const ESCAPED: Readonly<Record<string, string>> = {
  t: "\t",
  b: "\b",
  n: "\n",
  r: "\r",
  f: "\f",
  '"': '"',
  "'": "'",
  "\\": "\\",
};

function unescaped(text: string): string {
  if (!text.includes("\\")) return text;
  return text.replace(
    /\\(?:u([0-9A-Fa-f]{4})|U([0-9A-Fa-f]{8})|(.))/g,
    (_, short?: string, long?: string, one?: string) => {
      if (short !== undefined) return String.fromCharCode(parseInt(short, 16));
      if (long !== undefined) return String.fromCodePoint(parseInt(long, 16));
      const character = ESCAPED[one ?? ""];
      if (character === undefined) throw new NotNTriples();
      return character;
    },
  );
}

/** An IRI with a scheme and no escape, which N-Triples reads as it is written. */
const ABSOLUTE = /^<[A-Za-z][A-Za-z0-9+.-]*:[^\\<>"{}|^`\s]*>$/;

const SPACE = 32;
const TAB = 9;
const LINE = 10;
const RETURN = 13;
const LESS = 60;
const UNDERSCORE = 95;
const COLON = 58;
const QUOTE = 34;
const BACKSLASH = 92;
const AT = 64;
const DOT = 46;

/**
 * The triples of a document written as N-Triples, a statement to a line and each term as N-Triples writes it, each
 * once, with every term written alike made once; or none for anything else, such as Turtle's prefixes, abbreviations and relative
 * IRIs, which a store reads instead.
 */
export function readNTriples(bytes: Uint8Array): Triple[] | undefined {
  const text = new TextDecoder().decode(bytes);
  const end = text.length;
  const terms = new Map<string, Term>();
  const triples: Triple[] = [];
  const held = new Map<Term, Map<Term, Set<Term>>>();
  let at = 0;
  const space = (): void => {
    let next = text.charCodeAt(at);
    while (next === SPACE || next === TAB) next = text.charCodeAt(++at);
  };
  const term = (): Term => {
    const from = at;
    const first = text.charCodeAt(at);
    if (first === LESS) {
      at = text.indexOf(">", at) + 1;
      if (at === 0) throw new NotNTriples();
    } else if (first === UNDERSCORE && text.charCodeAt(at + 1) === COLON) {
      let next = text.charCodeAt((at += 2));
      while (
        at < end &&
        next !== SPACE &&
        next !== TAB &&
        next !== LINE &&
        next !== RETURN
      )
        next = text.charCodeAt(++at);
      if (text.charCodeAt(at - 1) === DOT) throw new NotNTriples();
    } else if (first === QUOTE) {
      at++;
      for (;;) {
        const next = text.charCodeAt(at);
        if (Number.isNaN(next) || next === LINE || next === RETURN)
          throw new NotNTriples();
        if (next === QUOTE) break;
        at += next === BACKSLASH ? 2 : 1;
      }
      at++;
      if (text.startsWith("^^<", at)) {
        at = text.indexOf(">", at) + 1;
        if (at === 0) throw new NotNTriples();
      } else if (text.charCodeAt(at) === AT) {
        let next = text.charCodeAt(++at);
        while (
          (next >= 65 && next <= 90) ||
          (next >= 97 && next <= 122) ||
          (next >= 48 && next <= 57) ||
          next === 45
        )
          next = text.charCodeAt(++at);
      }
    } else throw new NotNTriples();
    const token = text.slice(from, at);
    const known = terms.get(token);
    if (known !== undefined) return known;
    const made = termOf(token);
    terms.set(token, made);
    return made;
  };
  try {
    for (;;) {
      space();
      const next = text.charCodeAt(at);
      if (Number.isNaN(next)) break;
      if (next === LINE || next === RETURN) {
        at++;
        continue;
      }
      const subject = term();
      space();
      const predicate = term();
      space();
      const object = term();
      space();
      if (text.charCodeAt(at) !== DOT) throw new NotNTriples();
      at++;
      space();
      const close = text.charCodeAt(at);
      if (!(Number.isNaN(close) || close === LINE || close === RETURN))
        throw new NotNTriples();
      if (subject.termType === "Literal" || predicate.termType !== "NamedNode")
        throw new NotNTriples();
      // Its terms are made once each, so a triple is told by the three of them.
      let byPredicate = held.get(subject);
      if (byPredicate === undefined)
        held.set(subject, (byPredicate = new Map()));
      let objects = byPredicate.get(predicate);
      if (objects === undefined)
        byPredicate.set(predicate, (objects = new Set()));
      if (objects.has(object)) continue;
      objects.add(object);
      triples.push([subject, predicate, object]);
    }
  } catch (error) {
    if (error instanceof NotNTriples) return undefined;
    throw error;
  }
  return triples;
}

/** A term from how N-Triples writes it, or none for text that is no such term. */
export function readTerm(token: string): Term | undefined {
  if (!/^(?:<|_:|"[^]*"(?:\^\^<[^>]*>|@[A-Za-z0-9-]+)?$)/.test(token))
    return undefined;
  try {
    return termOf(token);
  } catch (error) {
    if (error instanceof NotNTriples) return undefined;
    throw error;
  }
}

/** A term from how N-Triples writes it. */
function termOf(token: string): Term {
  if (token.startsWith("<")) {
    if (!ABSOLUTE.test(token)) throw new NotNTriples();
    return iri(token.slice(1, -1));
  }
  if (token.startsWith("_:")) return blank(token.slice(2));
  const close = token.lastIndexOf('"');
  const value = unescaped(token.slice(1, close));
  const tail = token.slice(close + 1);
  if (tail.startsWith("^^")) {
    const datatype = tail.slice(2);
    if (!ABSOLUTE.test(datatype)) throw new NotNTriples();
    return literal(value, datatype.slice(1, -1));
  }
  if (tail.startsWith("@")) {
    if (tail.length === 1) throw new NotNTriples();
    return literal(value, { language: tail.slice(1) });
  }
  return literal(value);
}
