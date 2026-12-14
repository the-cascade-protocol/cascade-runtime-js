import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const PACKAGE = ["packages", "cascade-runtime"];

const methodsOf = async (
  root: string,
  file: string,
  declared: string,
): Promise<string[]> => {
  const source = ts.createSourceFile(
    file,
    await readFile(join(root, ...PACKAGE, "src", file), "utf8"),
    ts.ScriptTarget.Latest,
  );
  return source.statements
    .filter(ts.isInterfaceDeclaration)
    .filter(({ name }) => name.text === declared)
    .flatMap(({ members }) => members.filter(ts.isMethodSignature))
    .map(({ name }) => name.getText(source));
};

/**
 * The calls a session makes, as `src/session.ts` and `src/writes.ts` declare them: its own (`import`, `connect`) and
 * those of `session.write` (`enter`, `judge`, `annotate`, `retract`).
 */
export async function sessionCallNames(
  root: string,
): Promise<ReadonlySet<string>> {
  return new Set([
    ...(await methodsOf(root, "session.ts", "Session")),
    ...(await methodsOf(root, "writes.ts", "SessionWrites")),
  ]);
}

/**
 * The calls of `cascade-runtime`, read from the package and never listed by hand: the functions its index exports, as the
 * built index has them, the methods of the `Pod` interface an app opens, as `src/pod.ts` declares them, and the session's
 * (`sessionCallNames`). A class is not a call. The package must be built, as `tsc -b` leaves it.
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
  return new Set([
    ...exported,
    ...(await methodsOf(root, "pod.ts", "Pod")),
    ...(await sessionCallNames(root)),
  ]);
}
