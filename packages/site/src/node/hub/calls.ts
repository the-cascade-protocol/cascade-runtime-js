import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const PACKAGE = ["packages", "cascade-runtime"];

/** The interfaces whose methods are calls an app makes, by the file of `src` that declares them. */
const INTERFACES = [
  ["pod.ts", "Pod"],
  ["session.ts", "Session"],
] as const;

/**
 * The calls of `cascade-runtime`, read from the package and never listed by hand: the functions its index exports, as the
 * built index has them, and the methods of the `Pod` interface an app opens and of the `Session` it writes on, as
 * `src/pod.ts` and `src/session.ts` declare them. A class is not a call. The package must be built, as `tsc -b` leaves it.
 */
export async function callNames(root: string): Promise<ReadonlySet<string>> {
  const index = (await import(
    pathToFileURL(join(root, ...PACKAGE, "dist", "src", "index.js")).href
  )) as Record<string, unknown>;
  const exported = Object.entries(index)
    .filter(
      ([, value]) =>
        typeof value === "function" &&
        !/^class\b/.test(Function.prototype.toString.call(value)),
    )
    .map(([name]) => name);
  const methods: string[] = [];
  for (const [file, interfaceName] of INTERFACES) {
    const source = ts.createSourceFile(
      file,
      await readFile(join(root, ...PACKAGE, "src", file), "utf8"),
      ts.ScriptTarget.Latest,
    );
    methods.push(
      ...source.statements
        .filter(ts.isInterfaceDeclaration)
        .filter(({ name }) => name.text === interfaceName)
        .flatMap(({ members }) => members.filter(ts.isMethodSignature))
        .map(({ name }) => name.getText(source)),
    );
  }
  return new Set([...exported, ...methods]);
}
