// The mechanical half of an answer's evidence: a cited pod entry followed to the records merged into it, their
// revisions and the documents they came in; a cited file to its passage and its download's date. Lookups only: what
// links one record to another is what the agent wrote, or what the pod joined when it was built.
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { observedAsOfBasis } from "@cascade-runtime/runtime";
import type { Cite } from "cascade-runtime";
import { type EntryProvenance, PASSAGE_CAP, type Passage } from "./results.js";

interface Triple {
  readonly s: string;
  readonly p: string;
  readonly o?: string;
  readonly literal?: string;
}

const TRIPLE = /^(\S+) <([^>]+)> (.+) \.\s*$/;
const LITERAL = /^"((?:[^"\\]|\\.)*)"(?:\^\^<[^>]+>|@\S+)?$/;
const ESCAPES: Record<string, string> = {
  t: "\t",
  n: "\n",
  r: "\r",
  b: "\b",
  f: "\f",
  '"': '"',
  "'": "'",
  "\\": "\\",
};

/** A Turtle string literal's text with its backslash escapes undone. */
export const unescaped = (text: string | undefined) =>
  text?.replace(/\\(.)/g, (whole, char: string) => ESCAPES[char] ?? whole);

const local = (iri: string) => iri.replace(/^.*[#/]/, "");

async function turtleFiles(folder: string): Promise<string[]> {
  const entries = await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  });
  return entries
    .filter((it) => it.isFile() && it.name.endsWith(".ttl"))
    .map((it) => join(it.parentPath, it.name));
}

/** One row of an entry as the pod's store gives it: a field, its value, and the record it came from. */
export interface EntryRow {
  readonly field: string;
  readonly value: string;
  readonly record: string;
}

/**
 * A pod's entries, each given by its rows in the pod's store and followed through the pod's files from each record its
 * rows came from: `revisionOf` to the record's revisions, `wasDerivedFrom` to the source document, its `retrievedOn` or `receivedOn`,
 * server and author. A pod writes one triple a line; a blank node is its file's own, and `<#…>` is its file's IRI.
 */
export async function podProvenance(
  pod: string,
): Promise<
  (entry: string, rows: readonly EntryRow[]) => EntryProvenance | undefined
> {
  const manifest = join(pod, "manifest.ttl");
  const base = existsSync(manifest)
    ? /^<(pod:\/\/[^/]+\/)/.exec(await readFile(manifest, "utf8"))?.[1]
    : undefined;
  const bySubject = new Map<string, Triple[]>();
  const byObject = new Map<string, Triple[]>();
  for (const path of existsSync(pod) ? await turtleFiles(pod) : []) {
    const file = relative(pod, path).replaceAll("\\", "/");
    const name = (term: string) =>
      term.startsWith("<#")
        ? `${base ?? ""}${file}${term.slice(1, -1)}`
        : term.startsWith("_:")
          ? `${file}${term}`
          : term.replace(/^<|>$/g, "");
    for (const line of (await readFile(path, "utf8")).split("\n")) {
      const match = TRIPLE.exec(line);
      if (match === null) continue;
      const [, s, p, o] = match as unknown as [string, string, string, string];
      const literal = unescaped(LITERAL.exec(o)?.[1]);
      const triple: Triple = {
        s: name(s),
        p: local(p),
        ...(literal === undefined ? { o: name(o) } : { literal }),
      };
      (
        bySubject.get(triple.s) ?? bySubject.set(triple.s, []).get(triple.s)!
      ).push(triple);
      if (triple.o !== undefined)
        (
          byObject.get(triple.o) ?? byObject.set(triple.o, []).get(triple.o)!
        ).push(triple);
    }
  }
  const of = (s: string) => bySubject.get(s) ?? [];
  const value = (s: string, p: string) =>
    of(s).find((it) => it.p === p && it.literal !== undefined)?.literal;
  const node = (s: string, p: string) => of(s).find((it) => it.p === p)?.o;
  const nodes = (s: string, p: string) =>
    of(s)
      .filter((it) => it.p === p && it.o !== undefined)
      .map((it) => it.o!);
  const document = (iri: string) => {
    const attributed = nodes(iri, "wasAttributedTo");
    const authors = nodes(iri, "wasGeneratedBy")
      .flatMap((act) => nodes(act, "qualifiedAssociation"))
      .filter((association) =>
        nodes(association, "hadRole").some(
          (role) => local(role) === "AuthorRole",
        ),
      )
      .flatMap((association) => nodes(association, "agent"));
    const agent =
      attributed.find((it) => authors.includes(it)) ?? attributed[0];
    const padded = nodes(iri, "paddedDateTime").find(
      (it) => local(node(it, "paddedDateTimeProperty") ?? "") === "created",
    );
    return {
      iri,
      ...pick({
        created: value(iri, "created"),
        createdAsWritten:
          padded === undefined ? undefined : value(padded, "timeAsWritten"),
        retrievedOn: value(iri, "retrievedOn"),
        receivedOn: value(iri, "receivedOn"),
        author: agent === undefined ? undefined : value(agent, "label"),
        server: value(iri, "serverBaseUrl"),
        answeredAsOf: value(iri, "answeredAsOf"),
      }),
    };
  };
  return (entry, rows) => {
    if (rows.length === 0) return undefined;
    return {
      entry,
      fields: rows.map((it) => [it.field, it.value] as const),
      members: [...new Set(rows.map((it) => it.record))].map((record) => ({
        record,
        ...pick({
          sourceId: value(record, "sourceRecordId"),
          sourceUrl: node(record, "sourceUrl"),
        }),
        revisions: (byObject.get(record) ?? [])
          .filter((it) => it.p === "revisionOf")
          .map(({ s: revision }) => {
            const selector = node(revision, "hasSelector");
            const from =
              node(revision, "wasDerivedFrom") ?? node(revision, "hasSource");
            return {
              revision,
              ...pick({
                version: value(revision, "version"),
                observedAsOf: value(revision, "observedAsOf"),
                observedAsOfBasis: observedAsOfBasis(
                  node(revision, "observedAsOfBasis") ?? "",
                ),
                selector:
                  selector === undefined ? undefined : value(selector, "value"),
              }),
              ...(from === undefined ? {} : { document: document(from) }),
            };
          })
          .sort((a, b) => instant(a.observedAsOf) - instant(b.observedAsOf)),
      })),
    };
  };
}

/** A time as the instant it names, so times with offsets sort by time; a missing one sorts first. */
const instant = (time: string | undefined) =>
  time === undefined ? 0 : Date.parse(time);

function pick<T extends Record<string, string | undefined>>(
  values: T,
): { [K in keyof T]?: string } {
  return Object.fromEntries(
    Object.entries(values).filter(([, it]) => it !== undefined),
  ) as { [K in keyof T]?: string };
}

/**
 * Where the value a JSON pointer names sits in a JSON text: its first and past-last character, whatever the text's
 * layout (a download is often one minified line). Undefined when the pointer names nothing.
 */
export function spanOf(
  text: string,
  pointer: readonly (string | number)[],
): [number, number] | undefined {
  let at = 0;
  const space = () => {
    while (/\s/.test(text[at] ?? "")) at++;
  };
  const string = () => {
    const start = at++;
    while (at < text.length && text[at] !== '"')
      at += text[at] === "\\" ? 2 : 1;
    at++;
    return JSON.parse(text.slice(start, at)) as string;
  };
  const skip = (): void => {
    space();
    const open = text[at];
    if (open === '"') {
      string();
      return;
    }
    if (open !== "{" && open !== "[") {
      while (at < text.length && !/[,\]}\s]/.test(text[at]!)) at++;
      return;
    }
    at++;
    space();
    if (text[at] === (open === "{" ? "}" : "]")) {
      at++;
      return;
    }
    for (;;) {
      if (open === "{") {
        space();
        string();
        space();
        at++;
      }
      skip();
      space();
      if (text[at++] !== ",") return;
    }
  };
  const find = (depth: number): [number, number] | undefined => {
    space();
    if (depth === pointer.length) {
      const start = at;
      skip();
      return [start, at];
    }
    const open = text[at];
    if (open !== "{" && open !== "[") return undefined;
    at++;
    for (let index = 0; ; index++) {
      space();
      if (text[at] === "}" || text[at] === "]") return undefined;
      let name: string | number = index;
      if (open === "{") {
        name = string();
        space();
        at++;
      }
      if (name === pointer[depth]) return find(depth + 1);
      skip();
      space();
      if (text[at++] !== ",") return undefined;
    }
  };
  return find(0);
}

/**
 * The passage a grab-bag citation names: for a FHIR resource, its text exactly as the file holds it, the lines it
 * spans and its JSON pointer; for a line, that line. With the download's source and date from its folder's
 * `pull.json`, when it has one.
 */
export async function passageOf(
  downloads: string,
  cite: Cite,
): Promise<Passage | undefined> {
  if (!("file" in cite)) return undefined;
  const root = resolve(downloads);
  const path = resolve(root, cite.file);
  const inside = relative(root, path);
  if (inside.startsWith("..") || isAbsolute(inside) || !existsSync(path))
    return undefined;
  const text = await readFile(path, "utf8");
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const pull = join(root, cite.file.split("/")[0]!, "pull.json");
  let download: Passage["download"];
  if (existsSync(pull)) {
    const { source, retrievedAt } = JSON.parse(
      await readFile(pull, "utf8"),
    ) as { source?: string; retrievedAt?: string };
    download = pick({ source, retrievedAt });
  }
  const lineAt = (offset: number) => text.slice(0, offset).split("\n").length;
  const passage = (
    rest: Partial<Passage> & Pick<Passage, "from" | "to" | "text">,
  ) => ({
    file: cite.file,
    ...rest,
    text: rest.text.slice(0, PASSAGE_CAP),
    ...(rest.text.length > PASSAGE_CAP ? { truncated: true } : {}),
    ...(download === undefined ? {} : { download }),
  });
  if ("line" in cite)
    return Number.isInteger(cite.line) &&
      cite.line >= 1 &&
      cite.line <= lines.length
      ? passage({
          line: cite.line,
          from: cite.line,
          to: cite.line,
          text: lines[cite.line - 1]!,
        })
      : undefined;
  let parsed: { resourceType?: string; id?: string; entry?: unknown };
  try {
    parsed = JSON.parse(text) as typeof parsed;
  } catch {
    return undefined;
  }
  const named = (it: unknown) => {
    const { resourceType, id } = (it ?? {}) as Record<string, unknown>;
    return `${String(resourceType)}/${String(id)}` === cite.resource;
  };
  const at = named(parsed)
    ? undefined
    : (Array.isArray(parsed.entry) ? parsed.entry : []).findIndex((it) =>
        named((it as { resource?: unknown }).resource),
      );
  if (at === -1) return undefined;
  const pointer = at === undefined ? [] : ["entry", at, "resource"];
  const span = spanOf(text, pointer);
  if (span === undefined) return undefined;
  return passage({
    resource: cite.resource,
    pointer: pointer.map((it) => `/${it}`).join(""),
    from: lineAt(span[0]),
    to: lineAt(span[1]),
    text: text.slice(span[0], span[1]),
  });
}
