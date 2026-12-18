import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it, mock } from "node:test";
import { promisify } from "node:util";
import {
  canonical,
  fileStem,
  rowsByCode,
  type Files,
  MemoryFiles,
  ntriples,
  OxigraphStore,
  References,
  tableTerms,
  type Triple,
} from "@cascade-runtime/runtime";
import {
  checkouts,
  findRoot,
  FolderFiles,
} from "@cascade-runtime/runtime/node";
import { partsOf, type ResolvedParts } from "../src/node/resolved.js";
import { heldTablesIn } from "../src/node/kits.js";
import { writeStarterDatabases } from "../src/node/starter-databases.js";
import { closeVersionDatabases } from "../src/node/version-databases.js";
import { CODES_FORMAT, derivationsOf } from "../src/tables/derived-names.js";
import { TablesFiles } from "../src/tables/references-index.js";
import { SplitFiles } from "../src/tables/split-files.js";
import { VersionIndexes } from "../src/tables/version-indexes.js";
import { Tables, versionName, writeStarterCopies } from "../src/tables.js";

// The version files of the reference tables are kept once per machine, in one folder shared by every pods folder; a
// pods folder keeps beside its pods only the state files (`references.ttl`, `tables.json`). Every test names its own
// store, a folder under the temporary one: nothing here touches the per-user folder.

const FEED = "https://tables.example/feed.ttl";
const SERIES = "urn:uuid:4a1e2c3d-4b5a-4c6d-8e7f-a1b2c3d4e5f6";
const LOINC = "http://loinc.org/rdf/";
const SKOS = "http://www.w3.org/2004/02/skos/core#";
const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const CODE_NAMES = "https://ns.cascadeprotocol.org/cascade#CodeNames";
const STATE = ["references.ttl", "tables.json"];
const TURTLE = `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> .
@prefix loinc: <${LOINC}> .
@prefix skos: <http://www.w3.org/2004/02/skos/core#> .
@prefix dcat: <http://www.w3.org/ns/dcat#> .
@prefix pav: <http://purl.org/pav/> .
@prefix prov: <http://www.w3.org/ns/prov#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix spdx: <http://spdx.org/rdf/terms#> .
`;
const POTASSIUM = `loinc:2823-3 skos:prefLabel "Potassium [Moles/volume] in Serum or Plasma" .`;
const SODIUM = `loinc:2951-2 skos:prefLabel "Sodium [Moles/volume] in Serum or Plasma" .`;

async function gzipped(text: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(
    await new Response(
      new Blob([text]).stream().pipeThrough(new CompressionStream("gzip")),
    ).arrayBuffer(),
  );
}

async function hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

interface Feed {
  readonly fetch: typeof fetch;
  /** The URLs of the rows files asked for, in order. */
  readonly downloads: string[];
  /** The version names, oldest first. */
  readonly versions: readonly string[];
}

/** A feed of one code names series whose versions hold the rows given, each the revision of the one before, the last current. */
async function feedOf(rows: readonly string[]): Promise<Feed> {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const versions: string[] = [];
  let turtle = `${TURTLE}<${SERIES}> a cascade:ReferenceSeries ; rdfs:label "Names" ; cascade:tableKind cascade:CodeNames .\n`;
  for (const [index, text] of rows.entries()) {
    const triples: Triple[] = await new OxigraphStore().parse(
      `${TURTLE}${text}`,
      "urn:test:rows",
    );
    const previous = versions.at(-1);
    const version = await versionName(SERIES, previous, triples);
    const bytes = await gzipped(
      (await canonical(triples))
        .split("\n")
        .filter((nt) => nt.trim() !== "")
        .map((nt) => `${nt.replace(/\s*\.\s*$/, "")} <${version}> .`)
        .sort()
        .join("\n"),
    );
    const url = `https://tables.example/rows/names-${index}.nq.gz`;
    files.set(url, bytes);
    turtle += `<${version}> prov:specializationOf <${SERIES}> ; pav:version "${index + 1}" ;
  ${previous === undefined ? "" : `prov:wasRevisionOf <${previous}> ;`}
  dcat:distribution [ dcat:downloadURL <${url}> ; spdx:checksum [ spdx:checksumValue "${await hex(bytes)}" ] ] .
`;
    versions.push(version);
  }
  turtle += `<${SERIES}> dcat:hasCurrentVersion <${versions.at(-1)}> .`;
  const catalog = await new OxigraphStore().parse(turtle, FEED);
  const downloads: string[] = [];
  return {
    versions,
    downloads,
    fetch: async (input) => {
      const url = String(input);
      if (url === FEED)
        return new Response(new TextDecoder().decode(ntriples(catalog)));
      const bytes = files.get(url);
      if (bytes === undefined) return new Response(null, { status: 404 });
      downloads.push(url);
      return new Response(bytes.slice());
    },
  };
}

const components = await checkouts(
  findRoot(dirname(fileURLToPath(import.meta.url))),
);
let scratch: string;
let first: Feed;
let second: Feed;
let starter: MemoryFiles;

/** What `partsOf` gives for the starter copies of the first feed, the shared tables kept in the store named. */
function partsOver(
  store: string,
  feed: Feed,
  given: MemoryFiles | undefined = starter,
): Promise<ResolvedParts> {
  return partsOf(components, {
    ...(given === undefined ? {} : { starter: given }),
    store,
    fetch: feed.fetch,
    tables: { feeds: [FEED] },
  });
}

before(async () => {
  scratch = await mkdtemp(join(tmpdir(), "cascade-shared-tables-"));
  first = await feedOf([POTASSIUM]);
  second = await feedOf([POTASSIUM, `${POTASSIUM}\n${SODIUM}`]);
  const base = await partsOf(components);
  starter = new MemoryFiles("urn:test:starter/");
  await writeStarterCopies(
    {
      feeds: [FEED],
      vocabulary: base.vocabulary,
      newStore: base.newStore,
      fetch: first.fetch,
    },
    (path, bytes) => starter.write(path, bytes),
  );
});

after(() => {
  // Windows refuses to remove a database a connection holds open.
  closeVersionDatabases();
  return rm(scratch, { recursive: true, force: true });
});

/** The files in the folder, however they are named, a file being written among them. */
const everything = (folder: string): Promise<string[]> =>
  readdir(folder).then((names) => names.sort());

/** Of one version filled by two at once: its files are all in the store, one of each, and none is half written. */
async function assertFilledOnce(store: string, version: string): Promise<void> {
  const stem = fileStem(version);
  const names = await everything(store);
  assert.deepEqual(
    names.filter((name) => name.startsWith(stem)),
    names,
    "something else is in the store",
  );
  assert.equal(names.filter((name) => name === `${stem}.ttl`).length, 1);
  assert.deepEqual(
    names.filter((name) => /\.writing$/.test(name)),
    [],
  );
}

describe("Keeping the reference tables once for the machine · the shared store", () => {
  describe("given two pods folders on one store", () => {
    it("writes each version's files once, and leaves only the state files beside the pods", async () => {
      const store = join(scratch, "once", "store");
      const parts = await partsOver(store, first);
      const one = join(scratch, "once", "one", ".tables");
      const two = join(scratch, "once", "two", ".tables");
      await parts.tablesIn(one).start();
      const shared = new FolderFiles(store);
      const written = await shared.list("");
      assert.ok(
        written.some((path) => path.endsWith(".ttl")),
        "the store holds no version's rows",
      );
      // Each version's rows and its database, named by the version: no listing, no index, nothing that changes.
      assert.deepEqual(
        written.filter(
          (path) => !/^[\da-f]{64}\.(ttl|[\da-f]{16}\.sqlite)$/.test(path),
        ),
        [],
      );
      assert.ok(written.some((path) => path.endsWith(".sqlite")));
      const before = await shared.identities(written);
      const second = parts.tablesIn(two);
      await second.start();
      assert.deepEqual(await shared.identities(written), before);
      assert.deepEqual(await new FolderFiles(one).list(""), STATE);
      assert.deepEqual(await new FolderFiles(two).list(""), STATE);
      assert.deepEqual(
        (await second.search(SERIES, "potassium")).found.map(
          ({ code }) => code,
        ),
        [`${LOINC}2823-3`],
      );
    });
  });

  describe("given a feed update one pods folder kept", () => {
    it("is found by another pods folder on the store without a download", async () => {
      const store = join(scratch, "update", "store");
      const parts = await partsOver(store, second);
      const one = parts.tablesIn(join(scratch, "update", "one", ".tables"));
      const two = parts.tablesIn(join(scratch, "update", "two", ".tables"));
      const [, newer] = second.versions;
      await one.start();
      assert.deepEqual((await one.check())[0]?.kept, [newer]);
      const downloaded = second.downloads.length;
      assert.equal(downloaded, 1);
      assert.deepEqual((await two.check())[0]?.kept, [newer]);
      assert.equal(second.downloads.length, downloaded);
      assert.ok((await two.current()).includes(newer!));
      assert.deepEqual(
        await new FolderFiles(join(scratch, "update", "two", ".tables")).list(
          "",
        ),
        STATE,
      );
      const { found } = await two.search(SERIES, "sodium");
      assert.equal(found.length, 1);
    });
  });

  describe("given two fills of the same version at once", () => {
    it("leaves one good file of each, and no file being written", async () => {
      const store = join(scratch, "race", "store");
      const [one, two] = [
        (await partsOver(store, first)).tablesIn(
          join(scratch, "race", "one", ".tables"),
        ),
        (await partsOver(store, first)).tablesIn(
          join(scratch, "race", "two", ".tables"),
        ),
      ];
      await Promise.all([one.start(), two.start()]);
      await assertFilledOnce(store, first.versions[0]!);
      assert.equal((await one.search(SERIES, "potassium")).found.length, 1);
      assert.equal((await two.search(SERIES, "potassium")).found.length, 1);
    });

    it("does the same when the other fill is in another process", async () => {
      const store = join(scratch, "processes", "store");
      const folder = join(scratch, "processes", "starter");
      const copies = new FolderFiles(folder);
      for (const path of await starter.list(""))
        await copies.write(path, (await starter.read(path))!);
      const child = promisify(execFile)(
        process.execPath,
        [
          fileURLToPath(new URL("./shared-tables-child.js", import.meta.url)),
          folder,
          store,
          join(scratch, "processes", "child", ".tables"),
        ],
        { env: { ...process.env, CASCADE_TABLES_STORE: store } },
      );
      const mine = (await partsOver(store, first)).tablesIn(
        join(scratch, "processes", "mine", ".tables"),
      );
      await Promise.all([child, mine.start()]);
      await assertFilledOnce(store, first.versions[0]!);
      assert.equal((await mine.search(SERIES, "potassium")).found.length, 1);
    });
  });

  describe("given a rows file in the store that is not the version's rows", () => {
    for (const [what, planted] of [
      ["empty", () => ""],
      ["cut short", (rows: string) => rows.slice(0, 50)],
    ] as const)
      it(`is not taken for them when it is ${what}: the rows are downloaded, verified and written over it`, async () => {
        const feed = await feedOf([POTASSIUM, `${POTASSIUM}\n${SODIUM}`]);
        const [older, newer] = feed.versions;
        const store = join(scratch, "planted", what, "store");
        const tables = (await partsOver(store, feed)).tablesIn(
          join(scratch, "planted", what, "pods", ".tables"),
        );
        await tables.start();
        const shared = new FolderFiles(store);
        const rows = new TextDecoder().decode(
          (await shared.read(`${fileStem(older!)}.ttl`))!,
        );
        await shared.write(
          `${fileStem(newer!)}.ttl`,
          new TextEncoder().encode(planted(rows)),
        );
        assert.deepEqual((await tables.check())[0]?.kept, [newer]);
        assert.equal(feed.downloads.length, 1, "the rows held were trusted");
        assert.equal((await tables.search(SERIES, "sodium")).found.length, 1);
        assert.equal(
          (await tables.search(SERIES, "potassium")).found.length,
          1,
        );
      });
  });

  describe("given two vocabularies that find a kind's rows by different properties, on one store", () => {
    it("each keeps and reads the index built for its own", async () => {
      const store = join(scratch, "vocabularies", "store");
      const pods = join(scratch, "vocabularies", "pods", ".tables");
      await (await partsOver(store, first)).tablesIn(pods).start();
      const base = await partsOf(components);
      const found = await tableTerms(base.vocabulary, base.newStore);
      const [version] = first.versions;
      const open = async (foundBy: string[]): Promise<VersionIndexes> => {
        const terms = {
          ...found,
          foundBy: new Map([[CODE_NAMES, foundBy]]),
          uriSpaces: [LOINC],
        };
        const derived = await derivationsOf(terms);
        const files = new SplitFiles(
          new FolderFiles(pods),
          new FolderFiles(store),
          async () => derived,
        );
        const references = await References.of(
          new TablesFiles(files, base.vocabulary),
          "",
          base.newStore,
          undefined,
          { canonical: true },
        );
        return new VersionIndexes({
          options: {
            files,
            feeds: [],
            vocabulary: base.vocabulary,
            newStore: base.newStore,
          },
          files,
          references: async () => references,
          terms: async () => terms,
        });
      };
      const code = `${LOINC}2823-3`;
      const byLabel = [`${CASCADE}RowSubject`, `${SKOS}prefLabel`];
      const byOther = [`${SKOS}altLabel`];
      assert.ok((await (await open(byLabel)).codesIn(version!)).has(code));
      assert.equal((await (await open(byOther)).codesIn(version!)).size, 0);
      assert.ok((await (await open(byLabel)).codesIn(version!)).has(code));
      assert.equal(
        (await everything(store)).filter((name) => name.endsWith(".codes.json"))
          .length,
        2,
        "two vocabularies wrote one file",
      );
    });
  });

  describe("given a listing that cannot be written", () => {
    it("is read all the same, from the rows, and the failure is said without a path", async () => {
      const folder = join(scratch, "unwritable", ".tables");
      const inner = new FolderFiles(folder);
      let refusing = false;
      const files: Files = {
        iri: inner.iri,
        read: (path) => inner.read(path),
        list: (path) => inner.list(path),
        write: async (path, bytes) => {
          if (refusing && path.endsWith(".listed.json"))
            throw Object.assign(new Error("held by another program"), {
              code: "EPERM",
            });
          return inner.write(path, bytes);
        },
      };
      const base = await partsOf(components);
      const options = {
        files,
        feeds: [FEED],
        vocabulary: base.vocabulary,
        newStore: base.newStore,
      };
      await new Tables({ ...options, starter }).start();
      await inner.remove([`${fileStem(first.versions[0]!)}.listed.json`]);
      const tables = new Tables(options);
      refusing = true;
      const warned = mock.method(globalThis.console, "warn", () => undefined);
      try {
        const { found } = await tables.search(SERIES, "potassium");
        assert.deepEqual(
          found.map(({ code }) => code),
          [`${LOINC}2823-3`],
        );
        assert.ok(warned.mock.callCount() > 0, "the failure was not said");
        for (const { arguments: said } of warned.mock.calls)
          assert.ok(!String(said[0]).includes(scratch), "a path was said");
      } finally {
        warned.mock.restore();
      }
    });
  });

  describe("given a shared folder that refuses a write of rows", () => {
    it("writes them as any other file only where it holds no hard links, and stops for any other error", async () => {
      const outcome = async (code: string): Promise<string> => {
        const written: string[] = [];
        const shared = {
          iri: "urn:test:shared/",
          read: async () => undefined,
          list: async () => [],
          write: async (path: string) => {
            written.push(path);
          },
          writeNew: async () => {
            throw Object.assign(new Error(code), { code });
          },
        } as Files;
        const files = new SplitFiles(
          new MemoryFiles("urn:test:state/"),
          shared,
        );
        try {
          await files.write("x.ttl", new Uint8Array([1]));
        } catch (error) {
          return `stopped ${(error as NodeJS.ErrnoException).code}`;
        }
        return `wrote ${written.join()}`;
      };
      for (const code of [
        "EXDEV",
        "EPERM",
        "ENOTSUP",
        "EISDIR",
        "EINVAL",
        "EACCES",
      ])
        assert.equal(await outcome(code), "wrote x.ttl", code);
      for (const code of ["ENOSPC", "EDQUOT"])
        assert.equal(await outcome(code), `stopped ${code}`, code);
    });
  });

  describe("given the index of rows by code", () => {
    it("pins the index shape to CODES_FORMAT: change the shape, bump the number, then update both here", () => {
      const row = (s: string, p: string, o: string) =>
        [{ value: s }, { value: p }, { value: o }] as const;
      const bytes = rowsByCode(
        [row("urn:a", "urn:code", "c1"), row("urn:b", "urn:code", "c1")],
        ["urn:code"],
      );
      assert.deepEqual(JSON.parse(new TextDecoder().decode(bytes)), {
        foundBy: ["urn:code"],
        rows: { c1: ["urn:a", "urn:b"] },
      });
      assert.equal(CODES_FORMAT, 1);
    });
  });

  describe("given a pods folder in the old layout, its version files in its own `.tables/`", () => {
    it("opens, answers lookups from them, and copies none of them into the store, where only their databases are built", async () => {
      const old = join(scratch, "old", "pods", ".tables");
      const base = await partsOf(components);
      await new Tables({
        files: new FolderFiles(old),
        feeds: [FEED],
        vocabulary: base.vocabulary,
        newStore: base.newStore,
        starter,
      }).start();
      assert.ok((await new FolderFiles(old).list("")).length > STATE.length);
      const store = join(scratch, "old", "store");
      const tables = (await partsOver(store, first, undefined)).tablesIn(old);
      const { found } = await tables.search(SERIES, "potassium");
      assert.deepEqual(
        found.map(({ code }) => code),
        [`${LOINC}2823-3`],
      );
      assert.equal((await tables.held()).length, 1, "the series is not held");
      assert.deepEqual(
        (await new FolderFiles(store).list("")).filter(
          (name) => !name.endsWith(".sqlite"),
        ),
        [],
      );
    });
  });

  describe("given the package's databases of its versions, in an install folder that cannot be written", () => {
    it("reads each in place and builds none, and builds into the store only what the install lacks or holds damaged, never writing the install", async () => {
      const base = await partsOf(components);
      const built = join(scratch, "install", "built");
      const copies = new FolderFiles(built);
      for (const path of await starter.list(""))
        await copies.write(path, (await starter.read(path))!);
      const databases = await writeStarterDatabases(
        { vocabulary: base.vocabulary, newStore: base.newStore },
        built,
      );
      assert.equal(databases.length, 1, "the install holds no database");
      const [database] = databases as [string];
      const damages: Record<string, (path: string) => Promise<void>> = {
        intact: async () => undefined,
        absent: (path) => rm(path),
        "cut short": async (path) => {
          const file = await open(path, "r+");
          try {
            await file.truncate(Math.floor((await stat(path)).size / 2));
          } finally {
            await file.close();
          }
        },
        "damaged in its pages": async (path) => {
          const file = await open(path, "r+");
          try {
            const { size } = await file.stat();
            await file.write(
              Buffer.alloc(size - 4096, 0xff),
              0,
              size - 4096,
              4096,
            );
          } finally {
            await file.close();
          }
        },
      };
      for (const [damage, harm] of Object.entries(damages)) {
        const at = join(scratch, "install", damage.replaceAll(" ", "-"));
        await cp(built, at, { recursive: true });
        await harm(join(at, database));
        const install = new FolderFiles(at);
        const held = await install.list("");
        await Promise.all(held.map((path) => chmod(join(at, path), 0o444)));
        await chmod(at, 0o555);
        try {
          const before = await install.identities(held);
          const store = join(scratch, "install", `${damage}-store`);
          const tables = (
            await partsOf(components, {
              starter: install,
              store,
              fetch: first.fetch,
              tables: { feeds: [FEED] },
            })
          ).tablesIn(join(scratch, "install", `${damage}-pods`, ".tables"));
          await tables.start();
          const { found } = await tables.search(SERIES, "potassium");
          assert.deepEqual(
            found.map(({ code }) => code),
            [`${LOINC}2823-3`],
            damage,
          );
          const inStore = await everything(store).catch(() => []);
          assert.deepEqual(
            inStore.filter((name) => name.endsWith(".sqlite")),
            damage === "intact" ? [] : [database],
            `${damage}: the databases built into the store`,
          );
          if (damage === "intact")
            assert.deepEqual(inStore, [], "the versions were copied");
          assert.deepEqual(await install.list(""), held, damage);
          assert.deepEqual(await install.identities(held), before, damage);
        } finally {
          closeVersionDatabases();
          await chmod(at, 0o755);
          await Promise.all(held.map((path) => chmod(join(at, path), 0o644)));
        }
      }
    });
  });

  describe("given the package's starter copies, built into databases", () => {
    /** The starter copies and the database of their version, in a folder of their own. */
    async function built(name: string): Promise<string> {
      const base = await partsOf(components);
      const folder = join(scratch, name);
      const copies = new FolderFiles(folder);
      for (const path of await starter.list(""))
        await copies.write(path, (await starter.read(path))!);
      await writeStarterDatabases(
        { vocabulary: base.vocabulary, newStore: base.newStore },
        folder,
      );
      closeVersionDatabases();
      return folder;
    }

    it("builds them from the rows alone, so the package need not carry the listings", async () => {
      const folder = await built("no-listings-source");
      const bare = join(scratch, "no-listings");
      await cp(folder, bare, { recursive: true });
      for (const name of await everything(bare))
        if (name.endsWith(".listed.json")) await rm(join(bare, name));
      assert.ok(
        !(await everything(bare)).some((name) => name.endsWith(".listed.json")),
      );
      const tables = (
        await partsOf(components, {
          starter: new FolderFiles(bare),
          store: join(scratch, "no-listings-store"),
          fetch: first.fetch,
          tables: { feeds: [FEED] },
        })
      ).tablesIn(join(scratch, "no-listings-pods", ".tables"));
      await tables.start();
      const { found } = await tables.search(SERIES, "potassium");
      assert.deepEqual(
        found.map(({ code }) => code),
        [`${LOINC}2823-3`],
      );
      closeVersionDatabases();
    });

    it("refuses to be built when a current version of the copies has no database", async () => {
      const base = await partsOf(components);
      const folder = join(scratch, "no-database");
      await mkdir(folder, { recursive: true });
      const copies = new FolderFiles(folder);
      for (const path of await starter.list(""))
        await copies.write(path, (await starter.read(path))!);
      // Its rows are gone, so there is nothing to build its database from.
      for (const name of await everything(folder))
        if (name.endsWith(".nq.gz")) await rm(join(folder, name));
      await assert.rejects(
        writeStarterDatabases(
          { vocabulary: base.vocabulary, newStore: base.newStore },
          folder,
        ),
        /the starter copies give no database of/,
      );
      closeVersionDatabases();
    });

    it("builds a held pods folder's version from the copies' rows when the installed database is damaged", async () => {
      const base = await partsOf(components);
      const folder = await built("held-source");
      const pods = join(scratch, "held", "pods", ".tables");
      await (
        await partsOf(components, {
          starter: new FolderFiles(folder),
          store: join(scratch, "held", "store-first"),
          fetch: first.fetch,
          tables: { feeds: [FEED] },
        })
      )
        .tablesIn(pods)
        .start();
      closeVersionDatabases();
      const [database] = (await everything(folder)).filter((name) =>
        name.endsWith(".sqlite"),
      );
      const file = await open(join(folder, database!), "r+");
      try {
        await file.truncate(Math.floor((await file.stat()).size / 2));
      } finally {
        await file.close();
      }
      const held = heldTablesIn(pods, {
        vocabulary: base.vocabulary,
        newStore: base.newStore,
        store: join(scratch, "held", "store-second"),
        installed: folder,
      });
      const { found } = await held.search(SERIES, "potassium");
      assert.deepEqual(
        found.map(({ code }) => code),
        [`${LOINC}2823-3`],
      );
      closeVersionDatabases();
    });
  });

  describe("given files being written in the store that were left behind", () => {
    it("removes those more than a day old, and nothing else", async () => {
      const { removeStaleTemporaries } =
        await import("../src/node/shared-tables.js");
      const store = join(scratch, "stale");
      await mkdir(store, { recursive: true });
      const day = 24 * 60 * 60 * 1000;
      const now = Date.now();
      for (const [name, age] of [
        ["a.ttl.10.1.writing", 2 * day],
        ["b.ttl.10.2.writing", day / 2],
        ["c.ttl", 3 * day],
      ] as const) {
        await writeFile(join(store, name), "x");
        const at = new Date(now - age);
        await utimes(join(store, name), at, at);
      }
      await removeStaleTemporaries(store, now);
      assert.deepEqual(await everything(store), [
        "b.ttl.10.2.writing",
        "c.ttl",
      ]);
    });
  });

  describe("given Node's permission model, with the store not writable", () => {
    it("refuses a write by naming the store to set, not by a bare ERR_ACCESS_DENIED", async () => {
      const store = join(scratch, "unwritable", "store");
      const allowed = join(scratch, "unwritable", "own");
      await mkdir(allowed, { recursive: true });
      const repository = fileURLToPath(
        new URL("../../../../", import.meta.url),
      );
      const script = `
        import { sharedTables } from ${JSON.stringify(new URL("../src/node/shared-tables.js", import.meta.url).href)};
        try {
          await sharedTables(process.argv[1]).write("a.ttl", new TextEncoder().encode("x"));
          console.log("written");
        } catch (error) {
          console.log(JSON.stringify({ code: error.code, message: error.message }));
        }
      `;
      const { stdout } = await promisify(execFile)(process.execPath, [
        "--permission",
        `--allow-fs-read=${repository}`,
        `--allow-fs-read=${scratch}`,
        `--allow-fs-write=${allowed}`,
        "--input-type=module",
        "--eval",
        script,
        store,
      ]);
      const refused = JSON.parse(stdout) as { code?: string; message: string };
      assert.match(refused.message, /CASCADE_TABLES_STORE/);
      assert.match(refused.message, /--allow-fs-write/);
      assert.ok(
        refused.message.includes(store),
        "the refusal names the folder it could not write",
      );
    });
  });

  describe("given an app that names no store", () => {
    it("is kept where the system keeps an app's local data, and an override wins", async () => {
      const { tablesStoreFolder } =
        await import("../src/node/shared-tables.js");
      const at = (
        platform: NodeJS.Platform,
        env: Record<string, string>,
        configured?: string,
      ) =>
        tablesStoreFolder({
          platform,
          env,
          home: join(scratch, "home"),
          ...(configured === undefined ? {} : { configured }),
        });
      const home = join(scratch, "home");
      assert.equal(
        at("win32", { LOCALAPPDATA: join(scratch, "local") }),
        join(scratch, "local", "cascade-runtime", "tables"),
      );
      assert.equal(
        at("win32", {}),
        join(home, "AppData", "Local", "cascade-runtime", "tables"),
      );
      assert.equal(
        at("darwin", {}),
        join(
          home,
          "Library",
          "Application Support",
          "cascade-runtime",
          "tables",
        ),
      );
      assert.equal(
        at("linux", { CASCADE_TABLES_STORE: "relative/store" }),
        resolve("relative/store"),
      );
      assert.equal(
        at("linux", { XDG_DATA_HOME: join(scratch, "data") }),
        join(scratch, "data", "cascade-runtime", "tables"),
      );
      assert.equal(
        at("linux", {}),
        join(home, ".local", "share", "cascade-runtime", "tables"),
      );
      const named = join(scratch, "named");
      assert.equal(
        at("linux", { CASCADE_TABLES_STORE: join(scratch, "env") }),
        join(scratch, "env"),
      );
      assert.equal(
        at("linux", { CASCADE_TABLES_STORE: join(scratch, "env") }, named),
        named,
      );
    });
  });
});
