import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { cp, open, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  byCodePoint,
  type Database,
  type Files,
  Refusal,
} from "@cascade-runtime/runtime";
import { openReadOnly } from "@cascade-runtime/runtime/node";
import {
  closeVersionDatabases,
  versionDatabases,
} from "../src/node/version-databases.js";
import { databaseDerivation } from "../src/tables/derived-names.js";
import { LISTING_FORMAT } from "../src/rows.js";
import { SqlReads, VersionDatabase } from "../src/tables/version-database.js";
import type { TablesContext } from "../src/tables/types.js";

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

  it("is built again, and never read, when the file there does not pass its cheap checks", async () => {
    const damages: Record<string, (path: string) => Promise<void>> = {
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

const UUID = "00000000-0000-4000-8000-000000000001";

/** The reads over a folder's databases, whose one version's rows come from `text`; `built` counts the times they are read. */
function readsOver(
  folder: string,
  text: string,
  built: { count: number },
  installed?: string,
): SqlReads {
  const context = {
    options: {},
    files: {
      read: async () => {
        built.count += 1;
        return new TextEncoder().encode(text);
      },
    } as unknown as Files,
    references: async () => ({
      seriesOf: () => undefined,
      kindOf: () => undefined,
    }),
    terms: async () => ({ uriSpaces: [RXNORM], foundBy: new Map() }),
  } as unknown as TablesContext;
  return new SqlReads(context, versionDatabases(folder, installed));
}

/** Overwrites the pages after the first of the folder's one database, as a disk that went bad would. */
async function damageIn(folder: string): Promise<void> {
  const [file] = await names(folder);
  const handle = await open(join(folder, file!), "r+");
  try {
    const { size } = await handle.stat();
    await handle.write(Buffer.alloc(size - 4096, 0xff), 0, size - 4096, 4096);
  } finally {
    await handle.close();
  }
}

describe("A version's database · reads over it", () => {
  it("is built again by the read that finds a page damaged, and the lookup answered once", async () => {
    const text = textOf(5_000);
    const { folder } = folderFor("damaged-on-read", text);
    const built = { count: 0 };
    const version = `urn:uuid:${UUID}`;
    const reads = readsOver(folder, text, built);
    assert.equal((await reads.rowsAbout(version, `${RXNORM}7`)).length, 2);
    assert.equal(built.count, 1);
    const [file] = await names(folder);
    const handle = await open(join(folder, file!), "r+");
    try {
      const { size } = await handle.stat();
      await handle.write(Buffer.alloc(size - 4096, 0xff), 0, size - 4096, 4096);
    } finally {
      await handle.close();
    }
    assert.equal((await reads.rowsAbout(version, `${RXNORM}4900`)).length, 2);
    assert.equal(built.count, 2, "the rows were read again to build it again");
    assert.equal((await reads.rowsAbout(version, `${RXNORM}7`)).length, 2);
    assert.equal(built.count, 2);
    assert.deepEqual(await names(folder), [file], "one file, built again");
    closeVersionDatabases();
  });

  it("reads a good installed file in place when a read finds the shared folder's file damaged, and builds none", async () => {
    const text = textOf(5_000);
    const { folder } = folderFor("damaged-with-installed", text);
    const built = { count: 0 };
    const version = `urn:uuid:${UUID}`;
    assert.equal(
      (await readsOver(folder, text, built).rowsAbout(version, `${RXNORM}7`))
        .length,
      2,
    );
    closeVersionDatabases();
    const installed = join(folder, "..", "damaged-with-installed-package");
    await cp(folder, installed, { recursive: true });
    const reads = readsOver(folder, text, built, installed);
    assert.equal((await reads.rowsAbout(version, `${RXNORM}7`)).length, 2);
    await damageIn(folder);
    // A page goes bad after the shared folder's file was opened: the read that reads it finds it.
    assert.equal((await reads.rowsAbout(version, `${RXNORM}4900`)).length, 2);
    assert.equal(built.count, 1, "the rows were read to build it again");
    assert.equal((await reads.rowsAbout(version, `${RXNORM}7`)).length, 2);
    closeVersionDatabases();
  });

  it("builds again when the installed file a read used is damaged in its turn", async () => {
    const text = textOf(5_000);
    const { folder } = folderFor("installed-damaged-on-read", text);
    const built = { count: 0 };
    const version = `urn:uuid:${UUID}`;
    assert.equal(
      (await readsOver(folder, text, built).rowsAbout(version, `${RXNORM}7`))
        .length,
      2,
    );
    closeVersionDatabases();
    const installed = join(folder, "..", "installed-damaged-package");
    await cp(folder, installed, { recursive: true });
    const [file] = await names(folder);
    await rm(join(folder, file!));
    const reads = readsOver(folder, text, built, installed);
    assert.equal((await reads.rowsAbout(version, `${RXNORM}7`)).length, 2);
    assert.equal(built.count, 1, "the installed file was read in place");
    await damageIn(installed);
    assert.equal((await reads.rowsAbout(version, `${RXNORM}4900`)).length, 2);
    assert.equal(
      built.count,
      2,
      "built into the shared folder, not read again",
    );
    assert.deepEqual(await names(folder), [file]);
    closeVersionDatabases();
  });

  it("answers lookups in flight together when a damaged file is built again under them, from one build", async () => {
    const text = textOf(5_000);
    const { folder } = folderFor("damaged-together", text);
    const built = { count: 0 };
    const version = `urn:uuid:${UUID}`;
    const reads = readsOver(folder, text, built);
    assert.equal((await reads.rowsAbout(version, `${RXNORM}7`)).length, 2);
    await damageIn(folder);
    const [about, maps, searched] = await Promise.all([
      reads.rowsAbout(version, `${RXNORM}4900`),
      reads.mapsTo(version, `${RXNORM}4900`),
      reads.search([version], [version], "code 49", 0, 10),
    ]);
    assert.equal(about.length, 2);
    assert.deepEqual(maps, []);
    assert.ok(searched.total > 0);
    assert.equal(built.count, 2, "one build for the three lookups");
    closeVersionDatabases();
  });

  it("refuses, with the build bounded, a file that is damaged again once built again", async () => {
    const text = textOf(5_000);
    const { folder } = folderFor("damaged-still", text);
    const built = { count: 0 };
    const version = `urn:uuid:${UUID}`;
    const real = versionDatabases(folder);
    const opened: Database[] = [];
    const reads = new SqlReads(
      {
        options: {},
        files: {
          read: async () => {
            built.count += 1;
            return new TextEncoder().encode(text);
          },
        } as unknown as Files,
        references: async () => ({
          seriesOf: () => undefined,
          kindOf: () => undefined,
        }),
        terms: async () => ({ uriSpaces: [RXNORM], foundBy: new Map() }),
      } as unknown as TablesContext,
      {
        open: async (stem, inputs, rows, damaged) => {
          const db = await real.open(stem, inputs, rows, damaged);
          if (damaged !== true) return db;
          // The file is damaged as it is built again: the meta read of the handle on it finds it.
          await damageIn(folder);
          const raw = openReadOnly(join(folder, (await names(folder))[0]!));
          opened.push(raw);
          return raw;
        },
      },
    );
    assert.equal((await reads.rowsAbout(version, `${RXNORM}7`)).length, 2);
    await damageIn(folder);
    await assert.rejects(
      reads.rowsAbout(version, `${RXNORM}4900`),
      (error: unknown) => error instanceof Refusal,
    );
    assert.ok(built.count <= 3, `built ${built.count} times`);
    closeVersionDatabases();
    // Windows refuses to remove the test's store while a handle is open on a file in it.
    for (const raw of opened) raw.close();
  });

  it("finalises the native iterator of a listing a consumer leaves early", () => {
    let returned = 0;
    const statement = {
      all: () => [{ key: "reads", value: "all" }],
      get: () => undefined,
      iterate: () => ({
        next: () => ({ done: false, value: { iri: "a", notation: "1" } }),
        return: () => {
          returned += 1;
          return { done: true, value: undefined };
        },
        [Symbol.iterator]() {
          return this;
        },
      }),
    };
    const db = new VersionDatabase({
      prepare: () => statement,
    } as unknown as ConstructorParameters<typeof VersionDatabase>[0]);
    const listing = db.listed();
    listing.next();
    listing.return(undefined);
    assert.equal(returned, 1);
  });

  it("finds a notation whatever its case, accented letters too", async () => {
    const accented = `${RXNORM}\u00c91`;
    const text = `${[
      `<${accented}> <${SKOS}notation> "\u00c91" .`,
      `<${accented}> <${SKOS}prefLabel> "Accent" .`,
    ].join("\n")}\n`;
    const { folder } = folderFor("accented", text);
    const db = await versionDatabases(folder).open(STEM, INPUTS, async () =>
      new TextEncoder().encode(text),
    );
    const version = new VersionDatabase(db!);
    assert.deepEqual(version.notedAs("\u00e91"), [accented]);
    assert.deepEqual(version.notedAs("\u00c91"), [accented]);
    assert.deepEqual(version.notedAs("e1"), []);
    closeVersionDatabases();
  });

  it("is named by the listing's format too, so another listing's file is never read", async () => {
    assert.notEqual(
      await databaseDerivation(INPUTS),
      await databaseDerivation(INPUTS, LISTING_FORMAT + 1),
    );
    assert.equal(
      await databaseDerivation(INPUTS),
      await databaseDerivation(INPUTS, LISTING_FORMAT),
    );
  });
});
