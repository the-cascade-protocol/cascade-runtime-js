import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { open, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { byCodePoint } from "@cascade-runtime/runtime";
import { versionDatabases } from "../src/node/version-databases.js";
import { VersionDatabase } from "../src/tables/version-database.js";

// A version's database in the shared folder (step 2 of #1429): built once on the machine whichever process asks first,
// never read when it does not pass its check. Every folder here is under the test process's own shared folder
// (test/offline-main.ts), never the user's.

const STORE = process.env.CASCADE_TABLES_STORE;
if (STORE === undefined || STORE === "")
  throw new Error(
    "the tests run with CASCADE_TABLES_STORE set (test/offline-main.ts)",
  );

const RXNORM = "https://ns.cascadeprotocol.org/codes/rxnorm/";
const SKOS = "http://www.w3.org/2004/02/skos/core#";
const INPUTS = {
  uriSpaces: [RXNORM],
  foundBy: ["https://ns.cascadeprotocol.org/cascade#RowSubject"],
};
const STEM = "ab".repeat(32);
/** A version's N-Triples: a notation and a name for each of `codes` codes. */
function textOf(codes: number): string {
  return `${Array.from({ length: codes }, (_, at) => [
    `<${RXNORM}${at}> <${SKOS}notation> "${at}" .`,
    `<${RXNORM}${at}> <${SKOS}prefLabel> "Code ${at}" .`,
  ])
    .flat()
    .sort(byCodePoint)
    .join("\n")}\n`;
}

/** A folder of its own for a test, with the version's N-Triples in a file beside it. */
function folderFor(
  name: string,
  text: string,
): { folder: string; rows: string } {
  const folder = join(STORE!, "table-databases", name);
  mkdirSync(folder, { recursive: true });
  const rows = join(STORE!, "table-databases", `${name}.nt`);
  writeFileSync(rows, text);
  return { folder, rows };
}

const CHILD = fileURLToPath(
  new URL("./table-databases-child.js", import.meta.url),
);

/** A second process that opens the database once it is told to go: `go` tells it, `rows` is what it answered. */
async function child(
  folder: string,
  rows: string,
): Promise<{ go: () => void; rows: Promise<number> }> {
  const running = spawn(
    process.execPath,
    [CHILD, folder, STEM, rows, JSON.stringify(INPUTS), `${RXNORM}7`],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  let out = "";
  const ready = new Promise<void>((resolve) =>
    running.stdout.on("data", (chunk: Buffer) => {
      out += chunk.toString();
      if (out.startsWith("ready\n")) resolve();
    }),
  );
  const ended = new Promise<number>((resolve, reject) =>
    running.once("exit", (code) =>
      code === 0
        ? resolve(Number(out.split("\n")[1]))
        : reject(new Error(`the second process exited with ${code}`)),
    ),
  );
  await ready;
  return { go: () => running.stdin.end("go\n"), rows: ended };
}

async function names(folder: string): Promise<string[]> {
  return (await readdir(folder)).sort();
}

describe("A version's database · versionDatabases(folder).open()", () => {
  it("is built once when two processes ask for it at once: one good file, no file left being built", async () => {
    // Enough rows that a build takes a while, so the two build at once.
    const text = textOf(60_000);
    const { folder, rows } = folderFor("race", text);
    const other = await child(folder, rows);
    other.go();
    const db = await versionDatabases(folder).open(STEM, INPUTS, async () =>
      new TextEncoder().encode(text),
    );
    assert.equal(await other.rows, 2);
    assert.equal(
      new VersionDatabase(db!).lines(new Set([`${RXNORM}7`])).length,
      2,
    );
    const left = await names(folder);
    assert.equal(left.length, 1, left.join(", "));
    assert.match(left[0]!, new RegExp(`^${STEM}\\.[0-9a-f]{16}\\.sqlite$`));
  });

  it("is built again, and never read, when the file there does not pass its check", async () => {
    const damages: Record<string, (path: string) => Promise<void>> = {
      "a page overwritten": async (path) => {
        const file = await open(path, "r+");
        try {
          await file.write(Buffer.alloc(4096, 0xff), 0, 4096, 2 * 4096);
        } finally {
          await file.close();
        }
      },
      "cut short": async (path) => {
        const file = await open(path, "r+");
        try {
          await file.truncate(Math.floor((await stat(path)).size / 2));
        } finally {
          await file.close();
        }
      },
      "not a database": (path) => writeFile(path, "not a database"),
    };
    const text = textOf(2_000);
    for (const [damage, harm] of Object.entries(damages)) {
      const { folder, rows } = folderFor(damage.replaceAll(" ", "-"), text);
      const first = await child(folder, rows);
      first.go();
      assert.equal(await first.rows, 2);
      const [built] = await names(folder);
      await harm(join(folder, built!));
      const db = await versionDatabases(folder).open(STEM, INPUTS, async () =>
        new TextEncoder().encode(text),
      );
      assert.equal(
        new VersionDatabase(db!).lines(new Set([`${RXNORM}7`])).length,
        2,
        damage,
      );
      assert.deepEqual(await names(folder), [built], damage);
      const again = await child(folder, rows);
      again.go();
      assert.equal(await again.rows, 2, `${damage}: the rebuilt file reads`);
    }
  });
});
