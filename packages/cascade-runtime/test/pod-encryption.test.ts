import assert from "node:assert/strict";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import {
  addUnlockMethod,
  checkSecret,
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
    await removeUnlockMethod(at, { secret: WORDS }, added.id);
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
