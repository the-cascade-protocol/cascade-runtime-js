import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { homedir, hostname, tmpdir } from "node:os";
import { basename, join } from "node:path";
import process from "node:process";
import { after, before, describe, it, mock } from "node:test";
import { inspect, promisify } from "node:util";
import {
  addUnlockMethod,
  checkPod,
  checkSecret,
  clearUnlockMethodsLock,
  type Diagnostics,
  type KeepStore,
  newPodKey,
  openPod,
  pullFiles,
  Refusal,
  removeUnlockMethod,
  replaceUnlockMethod,
  sixWords,
  typedWords,
  unlockMethods,
  Unopened,
} from "cascade-runtime";
import { kitDownload } from "cascade-runtime/fixtures";
import { keptStore } from "cascade-runtime/store";
import { EFF_LARGE_WORDLIST_LINES } from "../src/eff-wordlist.js";
import { claimingImport } from "./claiming.js";
import { openWithSession } from "./writing.js";

// A pod sealed with six words a person keeps, or with a key an app holds: what it writes in the clear, how it opens and
// why it does not, and `checkSecret`, which tells whether words open it without opening it. The records are Priya
// Natarajan's Kestrel Harbor C-CDA, claimed.

const WORDS = "t-shirt abacus yo-yo zoom drop-down felt-tip";
/** `WORDS` as a person might type them. */
const TYPED = " T-SHIRT, Abacus yo yo zoom drop down felt-tip ";
const TITLE = "Sealed Priya";
const HEADER = join("settings", "encryption.json");

let pods: string;
/** The sealed pod's folder, and its entries when it was made. */
let sealed: string;
/** The folder of what is kept beside the sealed pod: its `pod.json` and its store. */
let beside: string;
let entries: unknown[];
before(async () => {
  pods = await mkdtemp(join(tmpdir(), "pod-encryption-"));
  sealed = join(pods, "sealed");
  beside = join(pods, ".answers", "sealed");
  const { pod, session } = await openWithSession(sealed, {
    secret: WORDS,
    title: TITLE,
  });
  try {
    await claimingImport(
      pod,
      session,
      await kitDownload("priya-natarajan", "kestrel-harbor-health-summary.xml"),
    );
    entries = [...pod.store.entries().items];
  } finally {
    await pod.close();
  }
});
after(() => rm(pods, { recursive: true, force: true }));

/** Every file under `at`, with its size and when it was last written: what a write would change. */
async function stamps(at: string) {
  const files = await readdir(at, { recursive: true }).catch(() => []);
  return Promise.all(
    files.sort().map(async (file) => {
      const { mtimeMs, size, isFile } = await stat(join(at, file)).then(
        (each) => ({ ...each, isFile: each.isFile() }),
      );
      return [file, isFile ? mtimeMs : 0, isFile ? size : 0];
    }),
  );
}

/** The `Unopened` `opening` rejects with; a failure when it opens or throws anything else. */
async function unopenedBy(opening: Promise<{ close(): Promise<void> }>) {
  const pod = await opening.catch((error: unknown) => {
    if (error instanceof Unopened) return error;
    throw error;
  });
  if (pod instanceof Unopened) return pod;
  await pod.close();
  return assert.fail("it opened");
}

describe("Six words to seal a pod with · sixWords(), typedWords()", () => {
  it("gives six words of the EFF long word list, other words on each call", () => {
    const list = new Set(
      EFF_LARGE_WORDLIST_LINES.map((line) => line.split("\t")[1]),
    );
    const words = sixWords().split(" ");
    assert.equal(words.length, 6);
    for (const word of words) assert.ok(list.has(word), word);
    assert.notEqual(sixWords(), sixWords());
  });

  it("writes typed words as the list does: lower case, single spaces, no commas, a hyphenated word rejoined", () => {
    assert.equal(
      typedWords(" T-Shirt, yo YO drop-down "),
      "t-shirt yo-yo drop-down",
    );
  });
});

describe("Sealing a pod with six words · openPod(folder, { secret })", () => {
  it("writes nothing but its header in the clear: no file holds its title or any Turtle, nor does the store kept beside it", async () => {
    const files = (
      await Promise.all(
        [sealed, beside].map((folder) =>
          readdir(folder, { recursive: true, withFileTypes: true }),
        ),
      )
    )
      .flat()
      .filter((each) => each.isFile())
      .map((each) => join(each.parentPath, each.name))
      .filter((file) => file !== join(sealed, HEADER));
    assert.ok(files.length > 1);
    assert.ok(files.includes(join(beside, "store.db")));
    for (const file of files) {
      const text = await readFile(file, "latin1");
      for (const plain of ["@prefix", TITLE, "Natarajan"])
        assert.ok(!text.includes(plain), `${file} holds ${plain}`);
    }
  });

  it("opens again with its words as a person types them, and holds the entries it held when made; a store an app gives is given no place beside it, so keeps it in memory, never in the clear", async () => {
    const given: unknown[] = [];
    const appStore: KeepStore = (pod, address, at, inputs) => {
      given.push(at);
      return keptStore(pod, address, at, inputs);
    };
    for (const store of [undefined, appStore]) {
      const pod = await openPod(sealed, {
        secret: TYPED,
        ...(store === undefined ? {} : { store }),
      });
      try {
        assert.equal(pod.encrypted, true);
        assert.deepEqual(pod.store.entries().items, entries);
      } finally {
        await pod.close();
      }
    }
    assert.deepEqual(given, [undefined]);
  });

  it("keeps the day of a FHIR lab result whose time has no zone: 2025-03-04T09:30:00 reads as a lab result of that day, as written", async () => {
    const base = "https://fhir.zoneless.invalid/r4";
    const { pod, session } = await openWithSession(join(pods, "zoneless"), {
      secret: WORDS,
    });
    try {
      await claimingImport(
        pod,
        session,
        pullFiles(
          {
            fhirBase: base,
            patient: "p-zone",
            source: "Zoneless Clinic",
            retrievedAt: "2026-11-06T09:00:00Z",
            bundle: {
              resourceType: "Bundle",
              type: "collection",
              entry: [
                {
                  fullUrl: `${base}/Observation/o-zone`,
                  resource: {
                    resourceType: "Observation",
                    id: "o-zone",
                    status: "final",
                    category: [
                      {
                        coding: [
                          {
                            system:
                              "http://terminology.hl7.org/CodeSystem/observation-category",
                            code: "laboratory",
                          },
                        ],
                      },
                    ],
                    code: {
                      coding: [
                        {
                          system: "http://loinc.org",
                          code: "2823-3",
                          display: "Potassium",
                        },
                      ],
                    },
                    subject: { reference: "Patient/p-zone" },
                    effectiveDateTime: "2025-03-04T09:30:00",
                    valueQuantity: { value: 4.1, unit: "mmol/L" },
                  },
                },
              ],
            },
          },
          "pull",
        ),
      );
      assert.deepEqual(
        pod.store
          .entries({ kind: "lab-result", fields: ["date"] })
          .items.map(({ name, date }) => ({ name, date })),
        [{ name: "Potassium", date: "2025-03-04T09:30:00" }],
      );
    } finally {
      await pod.close();
    }
  });

  it("throws `Unopened`, `secret needed` with no words and `incorrect secret` with others, and writes nothing, its kept store left as it was", async () => {
    const before = [await stamps(sealed), await stamps(beside)];
    assert.equal((await unopenedBy(openPod(sealed))).outcome, "secret needed");
    assert.equal(
      (await unopenedBy(openPod(sealed, { secret: "a b c d e f" }))).outcome,
      "incorrect secret",
    );
    assert.deepEqual([await stamps(sealed), await stamps(beside)], before);
  });

  for (const [title, header, outcome] of [
    ["of a version it does not know", "2.0", "unsupported version"],
    ["that is a folder", undefined, "malformed"],
  ] as const)
    it(`throws \`Unopened\`, \`${outcome}\`, for a header ${title}, with words or none, and writes nothing`, async () => {
      const at = await mkdtemp(join(pods, "header-"));
      if (header === undefined)
        await mkdir(join(at, HEADER), { recursive: true });
      else {
        await mkdir(join(at, "settings"));
        await writeFile(
          join(at, HEADER),
          JSON.stringify({
            version: header,
            algorithm: "aes-256-gcm",
            wraps: [],
          }),
        );
      }
      const before = await stamps(at);
      for (const secret of [undefined, WORDS])
        assert.equal(
          (
            await unopenedBy(
              openPod(at, secret === undefined ? {} : { secret }),
            )
          ).outcome,
          outcome,
        );
      assert.deepEqual(await stamps(at), before);
    });

  it("throws `Unopened`, `not encrypted`, for words given to a plain pod on disk, and a `Refusal` for words given to a pod in memory", async () => {
    const plain = join(pods, "plain");
    await (await openPod(plain)).close();
    assert.equal(
      (await unopenedBy(openPod(plain, { secret: WORDS }))).outcome,
      "not encrypted",
    );
    await assert.rejects(
      openPod(undefined, { secret: WORDS }),
      (error) => error instanceof Refusal && !(error instanceof Unopened),
    );
  });
});

/** A copy of the sealed pod by the name, with what is kept beside it when `kept`. */
async function copied(name: string, kept: boolean): Promise<string> {
  const at = join(pods, name);
  await cp(sealed, at, { recursive: true });
  if (kept) await cp(beside, join(pods, ".answers", name), { recursive: true });
  return at;
}

/** What is stored under `sealed/` of the pod, its index aside, with each file's size. */
async function storedIn(at: string) {
  return (await stamps(join(at, "sealed")))
    .filter(([file, , size]) => !/^index/.test(String(file)) && size !== 0)
    .map(([file, , size]) => ({
      file: join(at, "sealed", String(file)),
      size: Number(size),
    }));
}

describe("Telling which files of a sealed pod are harmed · checkPod(folder, opening), Unopened.harmed", () => {
  it("names each file of a changed pack, writing nothing, while the pod still opens with its kept store; an opening without it is refused with the same files", async () => {
    const at = await copied("changed", true);
    assert.deepEqual(await checkPod(at, { secret: TYPED }), []);
    const [pack] = (await storedIn(at)).sort((a, b) => b.size - a.size);
    assert.ok(pack !== undefined);
    await writeFile(pack.file, new Uint8Array(pack.size));
    const before = [await stamps(at), await stamps(pods)];
    const harmed = await checkPod(at, { secret: WORDS });
    assert.deepEqual([await stamps(at), await stamps(pods)], before);
    assert.ok(harmed.length > 1, inspect(harmed));
    assert.deepEqual(
      new Set(harmed.map(({ kind, why }) => `${kind} ${why}`)),
      new Set(["file changed"]),
    );
    await rm(join(pods, ".answers", "changed"), { recursive: true });
    const refused = await unopenedBy(openPod(at, { secret: WORDS }));
    assert.equal(refused.outcome, "changed outside the runtime");
    assert.deepEqual(refused.harmed, harmed);
    await rm(pack.file);
    const missing = await unopenedBy(openPod(at, { secret: WORDS }));
    assert.deepEqual(
      missing.harmed,
      harmed.map((each) => ({ ...each, why: "missing" })),
    );
  });

  it("throws `Unopened`, `incorrect secret` for other words and `not encrypted` for a folder with no header, which it does not make", async () => {
    const none = join(pods, "no-pod");
    for (const [at, secret, outcome] of [
      [sealed, "a b c d e f", "incorrect secret"],
      [none, WORDS, "not encrypted"],
    ] as const)
      await assert.rejects(
        checkPod(at, { secret }),
        (error) => error instanceof Unopened && error.outcome === outcome,
      );
    assert.equal(existsSync(none), false);
  });

  it("opens a pod whose mark is lost only when that is accepted, and says the newest changes may be missing; then opens as before", async () => {
    const at = await copied("marked", true);
    const [mark] = (await storedIn(at)).sort((a, b) => a.size - b.size);
    assert.ok(mark !== undefined);
    await rm(mark.file);
    const refused = await unopenedBy(openPod(at, { secret: WORDS }));
    assert.deepEqual(
      refused.harmed?.map(({ kind, why }) => ({ kind, why })),
      [{ kind: "mark", why: "missing" }],
    );
    assert.equal(
      (
        await unopenedBy(
          openPod(at, { secret: "a b c d e f", acceptMissingMark: true }),
        )
      ).outcome,
      "incorrect secret",
    );
    const said: boolean[] = [];
    for (const acceptMissingMark of [true, false]) {
      const pod = await openPod(at, { secret: WORDS, acceptMissingMark });
      try {
        said.push(pod.newestMayBeMissing);
        assert.equal(pod.newerFilesFound, false);
        assert.deepEqual(pod.store.entries().items, entries);
      } finally {
        await pod.close();
      }
    }
    assert.deepEqual(said, [true, false]);
  });

  it("says again that the newest changes may be missing after an accepted opening that failed on its way", async () => {
    const at = await copied("failing", false);
    const [mark] = (await storedIn(at)).sort((a, b) => a.size - b.size);
    assert.ok(mark !== undefined);
    await rm(mark.file);
    const accepting = { secret: WORDS, acceptMissingMark: true };
    // The store is opened after the sealed index is read, and before the pod is open.
    const failed = new Error("the store does not open");
    await assert.rejects(
      openPod(at, { ...accepting, store: () => Promise.reject(failed) }),
      (error) => error === failed,
    );
    assert.equal(existsSync(mark.file), false);
    const pod = await openPod(at, accepting);
    try {
      assert.equal(pod.newestMayBeMissing, true);
      assert.equal(existsSync(mark.file), true);
    } finally {
      await pod.close();
    }
  });
});

describe("Telling whether words open a pod · checkSecret(folder, secret)", () => {
  it("answers true for its words, as typed or cleaned, and false for others, and writes nothing", async () => {
    const before = await stamps(sealed);
    const answered = [];
    for (const secret of [WORDS, TYPED, "a b c d e f"])
      answered.push(await checkSecret(sealed, secret));
    assert.deepEqual(answered, [true, true, false]);
    assert.deepEqual(await stamps(sealed), before);
  });

  it("throws `Unopened`, `not encrypted`, for a pod with no header, and writes nothing", async () => {
    const plain = join(pods, "plain-checked");
    await (await openPod(plain)).close();
    const before = await stamps(plain);
    await assert.rejects(
      checkSecret(plain, WORDS),
      (error) => error instanceof Unopened && error.outcome === "not encrypted",
    );
    assert.deepEqual(await stamps(plain), before);
  });
});

describe("Sealing a pod with an app's key · openPod(folder, { key })", () => {
  it("opens again with the key alone, holding what it held, and with no key throws `Unopened`", async () => {
    const at = join(pods, "keyed");
    const key = crypto.getRandomValues(new Uint8Array(32));
    const pod = await openPod(at, { key, title: TITLE });
    const made = pod.encrypted;
    await pod.close();
    const again = await openPod(at, { key });
    try {
      assert.deepEqual([made, again.encrypted], [true, true]);
    } finally {
      await again.close();
    }
    assert.equal((await unopenedBy(openPod(at))).outcome, "secret needed");
  });

  it("refuses, before reading the folder, a key that is not 32 bytes with a TypeError, and a key with words with a `Refusal`", async () => {
    const at = join(pods, "never-made");
    await assert.rejects(openPod(at, { key: new Uint8Array(16) }), TypeError);
    await assert.rejects(
      openPod(at, {
        key: crypto.getRandomValues(new Uint8Array(32)),
        secret: WORDS,
      }),
      Refusal,
    );
    await assert.rejects(stat(at), { code: "ENOENT" });
  });
});

describe("Changing how a sealed pod opens · unlockMethods(), addUnlockMethod(), replaceUnlockMethod(), removeUnlockMethod()", () => {
  const OTHER = "zoom yo-yo abacus t-shirt felt-tip drop-down";
  /** A copy of the sealed pod of its own, with the store beside it. */
  async function copied(name: string) {
    const at = join(pods, name);
    await cp(sealed, at, { recursive: true, preserveTimestamps: true });
    await cp(beside, join(pods, ".answers", name), { recursive: true });
    return at;
  }
  const kinds = async (at: string) =>
    (await unlockMethods(at)).map(({ by }) => by);
  const rest = async (at: string) =>
    (await stamps(at)).filter(
      ([file]) => file !== HEADER && file !== "settings",
    );

  it("adds a key beside the words, writing the header alone: the pod opens with either and holds what it held", async () => {
    const at = await copied("two-ways");
    const key = newPodKey();
    const before = await rest(at);
    const added = await addUnlockMethod(at, { secret: TYPED }, { key });
    assert.deepEqual(await rest(at), before);
    const methods = await unlockMethods(at);
    assert.deepEqual(
      methods.map(({ by }) => by),
      ["passphrase", "key"],
    );
    assert.deepEqual(methods[1], added);
    for (const opening of [{ key }, { secret: WORDS }]) {
      const pod = await openPod(at, opening);
      try {
        assert.deepEqual([...pod.store.entries().items], entries);
      } finally {
        await pod.close();
      }
    }
  });

  it("writes nothing when what it adds opens the pod already, and gives the method that does", async () => {
    const at = await copied("added-again");
    const key = newPodKey();
    const added = await addUnlockMethod(at, { secret: WORDS }, { key });
    const before = await stamps(at);
    assert.deepEqual(await addUnlockMethod(at, { key }, { key }), added);
    assert.deepEqual(await stamps(at), before);
  });

  it("replaces the words, opened with them: the new open the pod, the old do not", async () => {
    const at = await copied("new-words");
    const [words] = await unlockMethods(at);
    assert.ok(words?.id !== undefined);
    const replaced = await replaceUnlockMethod(
      at,
      { secret: WORDS },
      words.id,
      { secret: OTHER },
    );
    assert.notEqual(replaced.id, words.id);
    assert.deepEqual(
      [await checkSecret(at, OTHER), await checkSecret(at, WORDS)],
      [true, false],
    );
    assert.deepEqual(await kinds(at), ["passphrase"]);
  });

  it("removes a method, opened with one that stays", async () => {
    const at = await copied("one-way");
    const key = newPodKey();
    const added = await addUnlockMethod(at, { secret: WORDS }, { key });
    assert.ok(added.id !== undefined);
    const remove = () => removeUnlockMethod(at, { secret: WORDS }, added.id!);
    assert.equal(await remove(), true);
    assert.equal(await remove(), false, "removed already");
    assert.equal(
      (await unopenedBy(openPod(at, { key }))).outcome,
      "incorrect secret",
    );
    assert.equal(await checkSecret(at, WORDS), true);
  });

  it("refuses, writing nothing, what would leave the pod with no way in shown to work, or what it does not hold", async () => {
    const at = await copied("refused");
    const key = newPodKey();
    const [words] = await unlockMethods(at);
    assert.ok(words?.id !== undefined);
    const { id } = words;
    const last = await stamps(at);
    await assert.rejects(
      removeUnlockMethod(at, { secret: WORDS }, id),
      (error) => error instanceof Refusal && /last/.test(error.message),
    );
    assert.deepEqual(await stamps(at), last);
    await addUnlockMethod(at, { secret: WORDS }, { key });
    const before = await stamps(at);
    for (const [change, why] of [
      [() => removeUnlockMethod(at, { secret: WORDS }, id), /with another/],
      [() => removeUnlockMethod(at, { key }, "none"), /of that id/],
      [
        () => replaceUnlockMethod(at, { key }, "none", { secret: OTHER }),
        /of that id/,
      ],
      // What `unlockMethods` gives as the id of a kind it does not know, in an app with no types.
      [
        () => removeUnlockMethod(at, { key }, undefined as unknown as string),
        /by its id/,
      ],
      [
        () =>
          replaceUnlockMethod(at, { key }, undefined as unknown as string, {
            secret: OTHER,
          }),
        /by its id/,
      ],
      [() => addUnlockMethod(at, { key }, { secret: " " }), /never blank/],
      [
        () => addUnlockMethod(at, { secret: OTHER }, { secret: OTHER }),
        /opens none/,
      ],
      [
        () => addUnlockMethod(at, { key: newPodKey() }, { secret: OTHER }),
        /opens none/,
      ],
    ] as const)
      await assert.rejects(
        change,
        (error) => error instanceof Refusal && why.test(error.message),
        String(why),
      );
    assert.deepEqual(await stamps(at), before);
  });

  /** Where the lock on a change to the pod's unlock methods goes. */
  const lockOf = (at: string) =>
    join(pods, ".answers", basename(at), "unlock-methods.lock");

  it("is made again by the same call: a method replaced, opened with the words it replaced, and one removed; and keeps labels", async () => {
    const at = await copied("made-again");
    const [words] = await unlockMethods(at);
    assert.ok(words?.id !== undefined);
    const { id } = words;
    const replace = () =>
      replaceUnlockMethod(at, { secret: WORDS }, id, { secret: OTHER });
    const replaced = await replace();
    assert.equal(replaced.label, words.label);
    const key = newPodKey();
    const added = await addUnlockMethod(
      at,
      { secret: OTHER },
      { key },
      { label: "keyring" },
    );
    assert.equal(added.label, "keyring");
    const before = await stamps(at);
    assert.deepEqual(await replace(), replaced);
    await removeUnlockMethod(at, { key }, id);
    assert.deepEqual(await stamps(at), before);
  });

  it("keeps words however they are typed: a new pod's, and a method's, open with them as the list writes them", async () => {
    const at = join(pods, "typed");
    await (await openPod(at, { secret: TYPED })).close();
    assert.equal(await checkSecret(at, WORDS), true);
    const [words] = await unlockMethods(at);
    await replaceUnlockMethod(at, { secret: TYPED }, words!.id!, {
      secret: OTHER.toUpperCase().replaceAll(" ", ", "),
    });
    assert.equal(await checkSecret(at, OTHER), true);
    const phrase = join(pods, "phrase");
    await (await openPod(phrase, { secret: "My Own Phrase" })).close();
    assert.equal(await checkSecret(phrase, "my own phrase"), false);
  });

  it("loses no change it said was made, when processes change one pod at once and each tries again when refused", async () => {
    const script = `
      const [entry, at, own, go] = process.argv.slice(1);
      const { addUnlockMethod, newPodKey } = await import(entry);
      const { existsSync } = await import("node:fs");
      const key = Uint8Array.from(Buffer.from(own, "hex"));
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      while (!existsSync(go)) await wait(1);
      for (let n = 0; n < 3; n++) {
        const mine = newPodKey();
        for (;;)
          try {
            await addUnlockMethod(at, { key }, { key: mine });
            break;
          } catch (error) {
            if (error.code !== "change-in-progress" && error.code !== "header-changed" && error.name !== "Unconfirmed") throw error;
            await wait(Math.random() * 10);
          }
        console.log(Buffer.from(mine).toString("hex"));
      }`;
    const own = newPodKey();
    const lost: string[] = [];
    for (const round of [1, 2, 3]) {
      const at = await copied(`at-once-${round}`);
      await addUnlockMethod(at, { secret: WORDS }, { key: own });
      const [words] = await unlockMethods(at);
      await removeUnlockMethod(at, { key: own }, words!.id!);
      const go = join(pods, `go-${round}`);
      const writers = [1, 2, 3].map(() =>
        promisify(execFile)(process.execPath, [
          "--input-type=module",
          "-e",
          script,
          import.meta.resolve("cascade-runtime"),
          at,
          Buffer.from(own).toString("hex"),
          go,
        ]),
      );
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await writeFile(go, "");
      for (const { stdout } of await Promise.all(writers))
        for (const key of stdout.trim().split("\n"))
          await addUnlockMethod(
            at,
            { key: Uint8Array.from(Buffer.from(key, "hex")) },
            { key: own },
          ).catch(() => lost.push(key));
      assert.equal((await unlockMethods(at)).length, 10);
    }
    assert.deepEqual(lost, []);
  });

  it("reads the header once it holds the lock, so that it adds to a change made while it was taking it", async () => {
    const at = await copied("read-late");
    const [first, second] = [newPodKey(), newPodKey()];
    const fs = createRequire(import.meta.url)("node:fs/promises") as {
      link: (from: string, to: string) => Promise<void>;
    };
    const link = fs.link;
    let meanwhile: (() => Promise<unknown>) | undefined = () =>
      addUnlockMethod(at, { secret: WORDS }, { key: first });
    const linking = mock.method(
      fs,
      "link",
      async (from: string, to: string) => {
        const run = meanwhile;
        meanwhile = undefined;
        await run?.();
        return link(from, to);
      },
    );
    syncBuiltinESMExports();
    try {
      await addUnlockMethod(at, { secret: WORDS }, { key: second });
    } finally {
      linking.mock.restore();
      syncBuiltinESMExports();
    }
    assert.deepEqual(await kinds(at), ["passphrase", "key", "key"]);
  });

  it("starts no program and opens no connection, whether a change is made, refused or cleared", async () => {
    const at = await copied("no-programs");
    const require = createRequire(import.meta.url);
    const tried: string[] = [];
    const refusing = (of: object, names: readonly string[]) =>
      names.map((name) =>
        mock.method(of as Record<string, () => never>, name, () => {
          tried.push(name);
          throw new Error(`${name} is forbidden here`);
        }),
      );
    // Which commit runs, which a checkout asks of git once and an installed package reads, is asked before.
    await assert.rejects(unlockMethods(join(pods, "none")), Unopened);
    const mocks = [
      ...refusing(require("node:child_process") as object, [
        "spawn",
        "spawnSync",
        "exec",
        "execSync",
        "execFile",
        "execFileSync",
        "fork",
      ]),
      ...refusing(require("node:net") as object, ["connect"]),
      ...refusing(require("node:dns") as object, ["lookup"]),
      ...refusing(globalThis, ["fetch"]),
    ];
    syncBuiltinESMExports();
    try {
      const [words] = await unlockMethods(at);
      const key = newPodKey();
      await addUnlockMethod(at, { secret: WORDS }, { key });
      await replaceUnlockMethod(at, { key }, words!.id!, { secret: OTHER });
      await writeFile(lockOf(at), "left by another");
      const remove = async () =>
        removeUnlockMethod(
          at,
          { key },
          (await unlockMethods(at)).find(({ by }) => by === "passphrase")!.id!,
        );
      await assert.rejects(remove, { code: "change-in-progress" });
      await clearUnlockMethodsLock(at, { key });
      await remove();
    } finally {
      for (const each of mocks) each.mock.restore();
      syncBuiltinESMExports();
    }
    assert.deepEqual(tried, []);
    assert.deepEqual(await kinds(at), ["key"]);
  });

  it("does not say that a change is there until storage confirms it, however often it is asked", async () => {
    const at = await copied("not-flushed");
    const key = newPodKey();
    const add = () => addUnlockMethod(at, { secret: WORDS }, { key });
    const added = await add();
    const fs = createRequire(import.meta.url)("node:fs/promises") as {
      open: (path: string, flags: unknown) => Promise<unknown>;
    };
    const { open } = fs;
    const opening = mock.method(
      fs,
      "open",
      async (path: string, flags: unknown) => {
        if (/^r\+?$/.test(String(flags)) && path.endsWith("encryption.json"))
          throw Object.assign(new Error("EIO"), {
            code: "EIO",
            syscall: "fsync",
          });
        return open(path, flags);
      },
    );
    syncBuiltinESMExports();
    try {
      for (const time of [1, 2])
        await assert.rejects(add, { code: "unconfirmed" }, `time ${time}`);
    } finally {
      opening.mock.restore();
      syncBuiltinESMExports();
    }
    assert.deepEqual(await add(), added);
    if (process.platform === "win32") return;
    await chmod(join(at, HEADER), 0o444);
    assert.deepEqual(await add(), added, "a header that can only be read");
  });

  it("writes no header once its lock no longer stands, as when the drive was pulled out and put back", async (t) => {
    if (process.platform !== "darwin") return t.skip("held so on macOS");
    const at = await copied("pulled-out");
    const header = await readFile(join(at, HEADER), "utf8");
    const fs = createRequire(import.meta.url)("node:fs/promises") as {
      open: (path: string, flags: unknown) => Promise<unknown>;
    };
    const { open } = fs;
    const opening = mock.method(
      fs,
      "open",
      async (path: string, flags: unknown) => {
        if (/encryption\.json\..*writing$/.test(path)) {
          const { maker } = JSON.parse(await readFile(lockOf(at), "utf8")) as {
            maker: { file: string };
          };
          const held = join(lockOf(at), "..", maker.file);
          await rm(held);
          await writeFile(held, "");
        }
        return open(path, flags);
      },
    );
    syncBuiltinESMExports();
    const key = newPodKey();
    const add = () => addUnlockMethod(at, { secret: WORDS }, { key });
    try {
      await assert.rejects(add, { code: "unconfirmed" });
    } finally {
      opening.mock.restore();
      syncBuiltinESMExports();
    }
    assert.equal(await readFile(join(at, HEADER), "utf8"), header);
    await add();
  });

  it("refuses a change whose lock was cleared while it was slow, and leaves the header another change wrote since", async () => {
    const at = await copied("slow");
    const [own, key] = [newPodKey(), newPodKey()];
    await addUnlockMethod(at, { secret: WORDS }, { key: own });
    const [slow, go] = [join(pods, "slow-now"), join(pods, "slow-go")];
    // A process that stops, its lock held and its new header written under another name, until it is told to go on.
    const script = `
      const [entry, at, own, added, slow, go] = process.argv.slice(1);
      const { createRequire, syncBuiltinESMExports } = await import("node:module");
      const { existsSync, writeFileSync } = await import("node:fs");
      const fs = createRequire(entry)("node:fs/promises");
      const { open } = fs;
      fs.open = async (path, ...rest) => {
        const handle = await open(path, ...rest);
        if (/encryption\\.json\\..*writing$/.test(path)) {
          writeFileSync(slow, "");
          while (!existsSync(go)) await new Promise((resolve) => setTimeout(resolve, 5));
        }
        return handle;
      };
      syncBuiltinESMExports();
      const { addUnlockMethod } = await import(entry);
      const key = (hex) => ({ key: Uint8Array.from(Buffer.from(hex, "hex")) });
      console.log(await addUnlockMethod(at, key(own), key(added)).then(() => "made", ({ code }) => code));`;
    const writer = promisify(execFile)(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        script,
        import.meta.resolve("cascade-runtime"),
        at,
        ...[own, newPodKey()].map((each) => Buffer.from(each).toString("hex")),
        slow,
        go,
      ],
      { timeout: 60_000 },
    );
    while (!(await stat(slow).catch(() => undefined)))
      await new Promise((resolve) => setTimeout(resolve, 5));
    const add = () => addUnlockMethod(at, { key: own }, { key });
    await assert.rejects(add, { code: "change-in-progress" });
    await clearUnlockMethodsLock(at, { secret: WORDS });
    await add();
    const header = await readFile(join(at, HEADER), "utf8");
    await writeFile(go, "");
    assert.equal((await writer).stdout.trim(), "header-changed");
    assert.equal(await readFile(join(at, HEADER), "utf8"), header);
    await (await openPod(at, { key })).close();
  });

  it("refuses at once while another change holds the pod's lock, by any path to the pod, until a secret that opens the pod clears it", async () => {
    const at = await copied("locked");
    const key = newPodKey();
    const lock = `${JSON.stringify({ host: "another", pid: 1, at: 0 })}\n`;
    await writeFile(lockOf(at), lock);
    const link = join(pods, "by-another-name");
    await symlink(at, link, "junction");
    const before = await stamps(at);
    for (const path of [at, link])
      await assert.rejects(addUnlockMethod(path, { secret: WORDS }, { key }), {
        code: "change-in-progress",
      });
    await assert.rejects(clearUnlockMethodsLock(at, { key }), {
      code: "incorrect-secret",
    });
    assert.equal(await readFile(lockOf(at), "utf8"), lock);
    assert.deepEqual(await stamps(at), before);
    await (await openPod(at, { secret: WORDS })).close();
    await clearUnlockMethodsLock(link, { secret: WORDS });
    await clearUnlockMethodsLock(at, { secret: WORDS });
    await addUnlockMethod(link, { secret: WORDS }, { key });
    await assert.rejects(readFile(lockOf(at)), { code: "ENOENT" });
  });

  it("gives every failure a code, and diagnostics that hold no path, secret, label, computer's name or part of the header", async () => {
    const at = await copied("maya-sorrel-private");
    const key = newPodKey();
    const label = "Grandmother Sorrel's phone";
    const { id } = await addUnlockMethod(
      at,
      { secret: WORDS },
      { key },
      { label },
    );
    const [words] = await unlockMethods(at);
    const header = await readFile(join(at, HEADER), "utf8");
    const plain = join(pods, "maya-sorrel-plain");
    await mkdir(plain);
    const put = (path: string, text: string) => writeFile(path, text);
    const add = (secret = OTHER) =>
      addUnlockMethod(at, { key }, { secret }, { label });
    /** An add on a disk where making a link fails so, its error naming the folder. */
    const linkFails = async (code: string) => {
      const fs = createRequire(import.meta.url)("node:fs/promises") as {
        link: (from: string, to: string) => Promise<void>;
      };
      const linking = mock.method(fs, "link", async (from: string) => {
        throw Object.assign(new Error(`${code}: link '${from}'`), {
          code,
          syscall: "link",
          path: from,
        });
      });
      syncBuiltinESMExports();
      return add().finally(() => {
        linking.mock.restore();
        syncBuiltinESMExports();
      });
    };
    const cases: [string, () => Promise<unknown>, (() => Promise<unknown>)?][] =
      [
        ["not-encrypted", () => unlockMethods(plain)],
        [
          "incorrect-secret",
          () => removeUnlockMethod(at, { secret: OTHER }, id!),
        ],
        ["invalid-change", () => add(" ")],
        [
          "invalid-change",
          () =>
            addUnlockMethod(at, { key }, { key: new Uint8Array(3) }, { label }),
        ],
        ["unknown-method", () => removeUnlockMethod(at, { key }, OTHER)],
        ["opened-by-the-removed", () => removeUnlockMethod(at, { key }, id!)],
        [
          "malformed",
          () => add(),
          () => put(join(at, HEADER), header.replace('"wraps"', `"${WORDS}"`)),
        ],
        [
          "change-in-progress",
          () => add(),
          async () => {
            await put(join(at, HEADER), header);
            await put(lockOf(at), JSON.stringify({ host: WORDS, pid: 1 }));
          },
        ],
        [
          "unreadable-path",
          () => add(),
          async () => {
            await rm(lockOf(at));
            await mkdir(lockOf(at));
          },
        ],
        [
          "unreadable-path",
          () => add(),
          async () => {
            await rm(join(pods, ".answers", basename(at)), { recursive: true });
            await put(join(pods, ".answers", basename(at)), "");
          },
        ],
        [
          "unsupported-disk",
          () => linkFails("ENOTSUP"),
          () => rm(join(pods, ".answers", basename(at))),
        ],
        ["storage-failed", () => linkFails("EIO")],
      ];
    const never = [
      pods,
      "maya",
      "sorrel",
      hostname(),
      homedir(),
      WORDS,
      OTHER,
      label,
      Buffer.from(key).toString("base64"),
      Buffer.from(key).toString("hex"),
      ...[...header.matchAll(/"(?:salt|wrappedDek)": "([^"]+)"/g)].map(
        ([, value]) => value!,
      ),
      words!.id!,
    ];
    const ids = new Set<string>();
    for (const [code, failing, first] of cases) {
      await first?.();
      const error = await failing().then(
        () => assert.fail(`${code}: it was made`),
        (thrown: Error & { code?: string; diagnostics?: Diagnostics }) =>
          thrown,
      );
      assert.equal(error.code, code, error.message);
      const { diagnostics } = error;
      assert.equal(diagnostics?.code, code);
      assert.ok(diagnostics?.call && diagnostics.step && diagnostics.system);
      ids.add(diagnostics.id);
      delete error.stack;
      const said = inspect(error, { depth: 9, showHidden: true });
      for (const each of never)
        assert.ok(
          !said.toLowerCase().includes(each.toLowerCase()),
          `${code} holds ${each}: ${said}`,
        );
    }
    assert.equal(ids.size, cases.length);
  });

  it("throws `Unopened`, `not encrypted`, for a pod with no header", async () => {
    const plain = join(pods, "plain-methods");
    await (await openPod(plain)).close();
    for (const asked of [
      () => unlockMethods(plain),
      () => addUnlockMethod(plain, { secret: WORDS }, { secret: OTHER }),
    ])
      await assert.rejects(
        asked,
        (error) =>
          error instanceof Unopened && error.outcome === "not encrypted",
      );
  });
});

describe("Writing a sealed pod · session.write.judge, pod.close()", () => {
  it("commits the pod's sealed index once for a write call: its step, its manifest and its audit record; and once more, whole, when the pod closes", async () => {
    const at = join(pods, "counted");
    await cp(sealed, at, { recursive: true });
    await cp(beside, join(pods, ".answers", "counted"), { recursive: true });
    const stored = async () =>
      (await readdir(join(at, "sealed", "index")))
        .map(Number)
        .sort((one, other) => one - other);
    const { pod, session } = await openWithSession(at, { secret: WORDS });
    let judged: number;
    try {
      await pod.opened;
      const [medication] = pod.store.entries({ kind: "medication" }).items;
      assert.ok(medication?.ref !== undefined, "the pod holds no medication");
      const [member] = pod.store.entry(medication.ref)?.members ?? [];
      assert.ok(member?.ref !== undefined);
      judged = pod.store.audit().items.length;
      const [before] = (await stored()).slice(-1);
      assert.ok(before !== undefined);
      await session.write.judge({
        id: `urn:uuid:${crypto.randomUUID()}`,
        verdict: "taking",
        members: [member.ref],
      });
      assert.deepEqual((await stored()).slice(-1), [before + 1]);
    } finally {
      await pod.close();
    }
    assert.equal((await stored()).length, 1);
    const again = await openPod(at, { secret: WORDS });
    try {
      assert.equal(again.store.audit().items.length, judged + 1);
    } finally {
      await again.close();
    }
  });
});
