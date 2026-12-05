import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  type Files,
  OxigraphStore,
  readText,
  type Triple,
  Union,
  type VocabularyBuild,
} from "@cascade-runtime/runtime";
import { kept, type PodSql } from "../src/index.js";

export const ADDRESS = "https://pod.example/";
export const FIXTURES = "tests/fixtures/";

/** A fixture's files as triples, by path: every Turtle file but its manifest. */
export async function fixtureFiles(
  vocabulary: Files,
  name: string,
): Promise<Map<string, Triple[]>> {
  const folder = `${FIXTURES}${name}/`;
  const files = new Map<string, Triple[]>();
  for (const path of (await vocabulary.list(folder)).sort()) {
    const relative = path.slice(folder.length);
    if (!relative.endsWith(".ttl") || relative === "manifest.ttl") continue;
    files.set(
      relative,
      await new OxigraphStore().parse(
        await readText(vocabulary, path),
        ADDRESS + relative,
      ),
    );
  }
  return files;
}

/**
 * What today's runtime derives from the files, put in the table `derived` beside the store's own statements, each row
 * with the derivation that added it: what the views are compared with.
 */
export async function deriveBeside(
  store: PodSql,
  files: ReadonlyMap<string, readonly Triple[]>,
  build: VocabularyBuild,
  lens: string,
): Promise<void> {
  const union = new Union(new OxigraphStore());
  for (const [path, triples] of files) await union.add(triples, ADDRESS + path);
  const steps = await build.derivations.derive(union, lens);
  store.db.exec(
    "CREATE TABLE derived (step TEXT, s TEXT, p TEXT, o TEXT, o_type TEXT, o_lang TEXT, o_instant TEXT)",
  );
  const insert = store.db.prepare(
    "INSERT INTO derived VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  store.db.transaction(() => {
    for (const { path, added } of steps)
      for (const triple of added) {
        // A blank node keeps the label of the file it came from, which the store was given.
        const row = kept(triple, "derived.");
        insert.run(
          path,
          row.s,
          row.p,
          row.o,
          row.o_type,
          row.o_lang,
          row.o_instant,
        );
      }
  });
}

/** One fact the views and today's derived state must agree on: two statements that answer the same columns. */
export interface Compared {
  readonly name: string;
  /** Over `derived`, what today's runtime says. */
  readonly expected: string;
  /** Over the views. */
  readonly actual: string;
}

const COMPARED = fileURLToPath(
  new URL("../../test/compared/", import.meta.url),
);

/**
 * The facts compared, read from each file of test/compared: a block is `-- name: …`, `-- expected` and its
 * statement, `-- actual` and its statement. Given words, only the files and the names that hold one of them.
 */
export function compared(words: readonly string[] = []): Compared[] {
  const found: Compared[] = [];
  for (const file of readdirSync(COMPARED).sort()) {
    const blocks = readFileSync(COMPARED + file, "utf8").split(/^-- name: /m);
    for (const block of blocks.slice(1)) {
      const [head = "", rest = ""] = block.split(/^-- expected\n/m);
      const [expected = "", actual = ""] = rest.split(/^-- actual\n/m);
      const name = head.trim();
      if (
        words.length === 0 ||
        words.some((word) => file.includes(word) || name.includes(word))
      )
        found.push({ name, expected: expected.trim(), actual: actual.trim() });
    }
  }
  return found;
}

/** The rows of each side the other lacks, as text; both empty when the two agree. */
export function difference(
  store: PodSql,
  { expected, actual }: Compared,
): { missing: string[]; extra: string[] } {
  const lines = (sql: string): Set<string> =>
    new Set(store.rows(sql).map((row) => Object.values(row).join(" | ")));
  const want = lines(expected);
  const got = lines(actual);
  return {
    missing: [...want].filter((line) => !got.has(line)).sort(),
    extra: [...got].filter((line) => !want.has(line)).sort(),
  };
}
