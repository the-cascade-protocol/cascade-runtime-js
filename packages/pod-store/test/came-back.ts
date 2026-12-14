import { canonical, type Triple, written } from "@cascade-runtime/runtime";
import type { PodStore } from "../src/index.js";

const hasBlank = ([s, , o]: Triple): boolean =>
  s.termType === "BlankNode" || o.termType === "BlankNode";
const line = (triple: Triple): string => triple.map(written).join(" ");

/**
 * How what a store gives back differs from the files it was given, one line for each difference and none when they
 * state the same. A statement that names no blank node must come back as itself, in its file. Those that name one
 * must come back as the same graph: as many, and equal once each blank node is named by what is said of it.
 */
export async function differences(
  store: PodStore,
  files: ReadonlyMap<string, readonly Triple[]>,
): Promise<string[]> {
  const back = new Map<string, Triple[]>();
  for (const [path, triple] of store.statements()) {
    const held = back.get(path);
    if (held === undefined) back.set(path, [triple]);
    else held.push(triple);
  }
  const found: string[] = [];
  for (const path of back.keys())
    if (!files.has(path)) found.push(`${path}: a file nothing was loaded from`);
  for (const [path, triples] of files) {
    const out = back.get(path) ?? [];
    const went = triples.filter((each) => !hasBlank(each)).map(line);
    const came = out.filter((each) => !hasBlank(each)).map(line);
    const cameOnce = new Set(came);
    const wentOnce = new Set(went);
    if (came.length !== cameOnce.size)
      found.push(`${path}: a statement came back twice`);
    for (const each of wentOnce)
      if (!cameOnce.has(each)) found.push(`${path}: lost ${each}`);
    for (const each of cameOnce)
      if (!wentOnce.has(each)) found.push(`${path}: gained ${each}`);
    const blankIn = triples.filter(hasBlank);
    const blankOut = out.filter(hasBlank);
    if (
      blankOut.length !== new Set(blankIn.map(line)).size ||
      (await canonical(blankOut)) !== (await canonical(blankIn))
    )
      found.push(`${path}: its statements of blank nodes differ`);
  }
  return found;
}
