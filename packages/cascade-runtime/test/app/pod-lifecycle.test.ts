import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it, mock } from "node:test";
import { loadHospital } from "@the-cascade-protocol/sandbox/node";
import { ConnectionFailure, Unopened } from "cascade-runtime";
import { IDLE_LOCK_MS, nodeHost, podApi, WAIT_MS } from "cascade-runtime/app";
import { type Loaded, routed, rowOf } from "../hospitals.js";
import { gone } from "../settled.js";
import {
  type PodTable,
  standIn,
  type StandInOptions,
} from "./stand-in-host.js";

// A pod's life in PodApi, over a host that is no runtime: made, made encrypted once the person types back two of its six
// words, unlocked, locked by hand or when no request comes, and deleted. The stand-in records what PodApi asked of it.

const SEALED = "sealed";
const WORDS = "acorn brisk cedar dune ember fjord";

let north: Loaded;
before(async () => {
  north = await loadHospital("cascade-north");
});

const made: ReturnType<typeof podApi>[] = [];
after(() => Promise.all(made.map((api) => api.close())));

function over(
  table: Record<string, PodTable> = {},
  options: StandInOptions = {},
  clock?: () => number,
) {
  const s = standIn(table, options);
  const api = podApi(s.host, clock === undefined ? {} : { clock });
  made.push(api);
  return { s, api };
}

/** What `call` rejected with; a failure when it did not reject. */
const caught = (call: Promise<unknown>) =>
  call.then(
    () => assert.fail("it did not reject"),
    (error: Error & { outcome?: string }) => error,
  );
const unopened = (error: unknown, outcome: string) =>
  error instanceof Unopened && error.outcome === outcome;
const names = async (api: ReturnType<typeof podApi>) =>
  (await api.pods({})).pods.map(({ name }) => name);

/** Words 2 and 5 of `words` typed back, with the Password and Pod fields a page sends as the password manager saw them. */
const typedBack = (words: string, pod: string) => {
  const [, word2, , , word5] = words.split(" ");
  return { pod, word2, word5, password: words, username: pod };
};

/** An encrypted pod `pod` made through the wait, and the words it opens with. */
async function sealed(api: ReturnType<typeof podApi>, person: string) {
  const { pod } = await api.makePod({ person, encrypt: true });
  const { words } = await api.waitingWords({ pod });
  await api.confirmWords(typedBack(words, pod));
  return { pod, words };
}

/** Cascade North, whose sign-in waits for a person who never comes, until it is stopped; `signals` gets each stop. */
function parked(signals: AbortSignal[]) {
  return {
    directory: async () => [rowOf(north)],
    registration: {
      clientId: "cascade-app",
      redirectUri: "https://app.test.invalid/callback",
    },
    fetch: routed([north], { requests: [], secrets: new Set() }),
    ready: async () => undefined,
    signIn:
      (_row: unknown, _at: unknown, report: (href: string) => void) =>
      (authorize: URL, signal?: AbortSignal) =>
        new Promise<URL>((_, reject) => {
          signals.push(signal!);
          report(authorize.href);
          signal!.addEventListener("abort", () =>
            reject(new ConnectionFailure("cancelled", "stopped")),
          );
        }),
    pullName: () => "north",
  };
}

describe("Making a pod · api.makePod()", () => {
  it("makes a pod named from the person's name, titled as typed, and returns `made: true`", async () => {
    const { api } = over();
    assert.deepEqual(await api.makePod({ person: " Rowan Ellery Marsh " }), {
      pod: "rowan-ellery-marsh",
      made: true,
    });
    assert.deepEqual((await api.pods({})).pods, [
      { name: "rowan-ellery-marsh", title: "Rowan Ellery Marsh" },
    ]);
  });

  it("returns `made: false` for a pod there already is, and leaves it as it was", async () => {
    const { s, api } = over({ ada: { title: "Ada L." } });
    assert.deepEqual(await api.makePod({ person: "Ada" }), {
      pod: "ada",
      made: false,
    });
    assert.equal(s.table.ada?.title, "Ada L.");
  });

  it("copies the host's sample of that name, once, and returns `loaded: true`, then `made: false`", async () => {
    const { s, api } = over({}, { samples: ["sample"] });
    const [first, second] = await Promise.all([
      api.makePod({ person: "Sample" }),
      api.makePod({ person: "Sample" }),
    ]);
    assert.deepEqual(first, { pod: "sample", loaded: true });
    assert.deepEqual(second, { pod: "sample", loaded: true });
    assert.deepEqual(await api.makePod({ person: "Sample" }), {
      pod: "sample",
      made: false,
    });
    assert.equal(s.of("copySample").length, 1);
  });

  it("with `encrypt: true`, returns `waiting: true` and makes nothing until words 2 and 5 are typed back", async () => {
    const { s, api } = over();
    assert.deepEqual(await api.makePod({ person: "Ines", encrypt: true }), {
      pod: "ines",
      waiting: true,
    });
    assert.deepEqual(await names(api), []);
    assert.deepEqual(s.of("pods.open"), []);
  });

  for (const [title, table, samples, refused] of [
    [
      "a sample's name, saying a sample is not encrypted, and copies nothing",
      {},
      ["sample"],
      /sample is not encrypted/,
    ],
    [
      "a sample already copied, and leaves it unencrypted",
      { sample: {} },
      ["sample"],
      /sample is not encrypted/,
    ],
    [
      "a pod there is that is not encrypted, saying so",
      { sample: { title: "Sample" } },
      [],
      /exists already, and it is not encrypted/,
    ],
  ] as const)
    it(`refuses \`encrypt: true\` for ${title}`, async () => {
      const { s, api } = over({ ...table }, { samples: [...samples] });
      const error = await caught(
        api.makePod({ person: "Sample", encrypt: true }),
      );
      assert.equal(error.name, "Refusal");
      assert.match(error.message, refused);
      assert.equal(s.of("copySample").length, 0);
      assert.equal(s.table.sample?.secret, undefined);
    });
});

describe("Waiting for the six words to be typed back · api.waitingWords(), api.waiting(), api.confirmWords()", () => {
  it("gives the six words of a waiting pod, with the person's name as typed", async () => {
    const { api } = over();
    await api.makePod({ person: "Ines", encrypt: true });
    const { person, words } = await api.waitingWords({ pod: "ines" });
    assert.equal(person, "Ines");
    assert.equal(words.split(" ").length, 6);
  });

  it("shows the words once: asked again it refuses without saying them, and the pod stops waiting", async () => {
    const { api } = over();
    await api.makePod({ person: "Once", encrypt: true });
    const { words } = await api.waitingWords({ pod: "once" });
    const again = await caught(api.waitingWords({ pod: "once" }));
    assert.match(again.message, /shown once/);
    assert.ok(!again.message.includes(words));
    await assert.rejects(api.waiting({ pod: "once" }), /not waiting/);
  });

  it("gives new words when the pod is made again after that", async () => {
    const { api } = over();
    await api.makePod({ person: "Once", encrypt: true });
    const { words } = await api.waitingWords({ pod: "once" });
    await caught(api.waitingWords({ pod: "once" }));
    await api.makePod({ person: "Once", encrypt: true });
    assert.notEqual((await api.waitingWords({ pod: "once" })).words, words);
  });

  it("says a pod is waiting, with the person's name and without its words, however often it is asked and after wrong words", async () => {
    const { api } = over();
    await api.makePod({ person: "Peek", encrypt: true });
    assert.deepEqual(await api.waiting({ pod: "peek" }), {
      pod: "peek",
      person: "Peek",
    });
    const { words } = await api.waitingWords({ pod: "peek" });
    await caught(api.confirmWords({ ...typedBack(words, "peek"), word5: "x" }));
    assert.deepEqual(await api.waiting({ pod: "peek" }), {
      pod: "peek",
      person: "Peek",
    });
  });

  it("makes the pod encrypted with the six words as its secret once words 2 and 5 are typed back, and it stops waiting", async () => {
    const { s, api } = over();
    const { pod, words } = await sealed(api, "Ines");
    assert.equal(s.table[pod]?.secret, words);
    assert.equal(s.table[pod]?.title, "Ines");
    assert.equal((await api.pod({ pod })).encrypted, true);
    await assert.rejects(api.waiting({ pod }), /not waiting/);
    await assert.rejects(api.waitingWords({ pod }), /not waiting/);
  });

  it("accepts words typed back in another case and with spaces around them", async () => {
    const { api } = over();
    await api.makePod({ person: "Ines", encrypt: true });
    const { words } = await api.waitingWords({ pod: "ines" });
    const typed = typedBack(words, "ines");
    assert.deepEqual(
      await api.confirmWords({
        ...typed,
        word2: ` ${typed.word2!.toUpperCase()} `,
      }),
      { pod: "ines", made: true },
    );
  });

  it("refuses when a pod of that name was made in the meantime, and stops waiting", async () => {
    const { api } = over();
    await api.makePod({ person: "Taken", encrypt: true });
    const { words } = await api.waitingWords({ pod: "taken" });
    await api.makePod({ person: "Taken" });
    await assert.rejects(
      api.confirmWords(typedBack(words, "taken")),
      /exists already/,
    );
    await assert.rejects(api.waiting({ pod: "taken" }), /not waiting/);
  });

  type Api = ReturnType<typeof podApi>;
  /** Each sentence a person is given while a pod is made, and the call it is given for, over a pod `ines` waiting. */
  const REFUSED: [
    string,
    (api: Api, words: string) => Promise<unknown>,
    RegExp,
  ][] = [
    [
      "a name with no letter or digit",
      (api) => api.makePod({ person: "!!!" }),
      /at least one letter/,
    ],
    [
      "`Con`, a name Windows keeps for a device",
      (api) => api.makePod({ person: "Con" }),
      /Windows keeps for itself/,
    ],
    [
      "`COM1`, a name Windows keeps for a device",
      (api) => api.makePod({ person: "COM1" }),
      /Windows keeps for itself/,
    ],
    [
      "`lpt9`, a name Windows keeps for a device",
      (api) => api.makePod({ person: "lpt9" }),
      /Windows keeps for itself/,
    ],
    [
      "the words of a pod that is not waiting",
      (api) => api.waitingWords({ pod: "nobody" }),
      /not waiting any more/,
    ],
    [
      "a pod that is not waiting",
      (api) => api.waiting({ pod: "nobody" }),
      /not waiting any more/,
    ],
    [
      "a word 2 that is not the one given",
      (api, words) =>
        api.confirmWords({ ...typedBack(words, "ines"), word2: "x" }),
      /aren't words 2 and 5/,
    ],
    [
      "a Password field that is not the six words",
      (api, words) =>
        api.confirmWords({ ...typedBack(words, "ines"), password: "x" }),
      /Password field/,
    ],
    [
      "a Pod field that is not the pod's name",
      (api, words) =>
        api.confirmWords({ ...typedBack(words, "ines"), username: "x" }),
      /Pod field/,
    ],
  ];
  for (const [title, call, refused] of REFUSED)
    it(`refuses ${title}`, async () => {
      const { api } = over();
      await api.makePod({ person: "Ines", encrypt: true });
      const { words } = await api.waitingWords({ pod: "ines" });
      const error = await caught(call(api, words));
      assert.equal(error.name, "Refusal");
      assert.match(error.message, refused);
    });
});

describe("Unlocking an encrypted pod · api.unlock(), api.pod()", () => {
  const locked = () => over({ [SEALED]: { secret: WORDS }, plain: {} });

  it('says a locked pod is `encrypted` and `locked: "secret needed"`, and a read of it throws `Unopened` with that outcome', async () => {
    const { api } = locked();
    assert.deepEqual(await api.pod({ pod: SEALED }), {
      name: SEALED,
      title: SEALED,
      encrypted: true,
      locked: "secret needed",
    });
    assert.ok(
      unopened(await caught(api.counts({ pod: SEALED })), "secret needed"),
    );
  });

  it("opens it with its six words, after which it reads, and is still said to be encrypted", async () => {
    const { api } = locked();
    assert.deepEqual(await api.unlock({ pod: SEALED, secret: WORDS }), {
      pod: SEALED,
      opened: true,
    });
    assert.deepEqual(await api.counts({ pod: SEALED }), { kinds: [] });
    assert.equal((await api.pod({ pod: SEALED })).encrypted, true);
    assert.equal((await api.pod({ pod: "plain" })).encrypted, false);
  });

  for (const [title, secret] of [
    ["other words", "not the words at all"],
    ["no word", "  "],
  ])
    it(`throws \`Unopened\` with \`incorrect secret\` for ${title}, locked or already open`, async () => {
      const { api } = locked();
      assert.ok(
        unopened(
          await caught(api.unlock({ pod: SEALED, secret })),
          "incorrect secret",
        ),
      );
      await api.unlock({ pod: SEALED, secret: WORDS });
      assert.ok(
        unopened(
          await caught(api.unlock({ pod: SEALED, secret })),
          "incorrect secret",
        ),
      );
    });

  it("checks the words of a pod already open without opening it again", async () => {
    const { s, api } = locked();
    await api.unlock({ pod: SEALED, secret: WORDS });
    const opens = s.of("pods.open").length;
    assert.deepEqual(await api.unlock({ pod: SEALED, secret: WORDS }), {
      pod: SEALED,
      opened: true,
    });
    assert.equal(s.of("pods.open").length, opens);
    assert.equal(s.of("pods.checkSecret").length, 1);
  });

  it("returns `opened: true` for a pod that is not encrypted, whatever the words", async () => {
    assert.deepEqual(
      await locked().api.unlock({ pod: "plain", secret: "any words" }),
      {
        pod: "plain",
        opened: true,
      },
    );
  });

  it("answers each of two calls at the same moment by its own words: the right ones open the pod, others throw `Unopened`", async () => {
    const { s, api } = locked();
    const holding = s.holding();
    const calls = Promise.allSettled([
      api.unlock({ pod: SEALED, secret: WORDS }),
      api.unlock({ pod: SEALED, secret: "not the words at all" }),
    ]);
    await holding.started(2);
    holding.release();
    const [right, wrong] = await calls;
    assert.deepEqual(right.status === "fulfilled" && right.value, {
      pod: SEALED,
      opened: true,
    });
    assert.ok(
      wrong.status === "rejected" && unopened(wrong.reason, "incorrect secret"),
    );
    assert.equal((await api.pod({ pod: SEALED })).locked, undefined);
  });

  it("keeps one opening and closes the other of two calls at the same moment with the right words", async () => {
    const { s, api } = locked();
    const holding = s.holding();
    const calls = Promise.all([
      api.unlock({ pod: SEALED, secret: WORDS }),
      api.unlock({ pod: SEALED, secret: WORDS }),
    ]);
    await holding.started(2);
    holding.release();
    await calls;
    const opens = s
      .of("pods.open")
      .filter(
        ({ args }) =>
          (args[1] as { secret?: string } | undefined)?.secret !== undefined,
      );
    assert.equal(opens.length - s.of("pod.close").length, 1);
  });

  it("refuses a locked pod on a host that opens no encrypted pod, saying where it is opened", async () => {
    const { api } = over(
      { [SEALED]: { secret: WORDS } },
      { opensEncrypted: false },
    );
    assert.equal((await api.pod({ pod: SEALED })).locked, "secret needed");
    const error = await caught(api.counts({ pod: SEALED }));
    assert.equal(error.name, "Refusal");
    assert.match(
      error.message,
      /^sealed is encrypted: open it in the app .* with its six words/,
    );
  });
});

describe("Locking the encrypted pods · api.lock()", () => {
  it("closes the encrypted pods open and names them, so each asks for its words again, and leaves a plain pod open", async () => {
    const { s, api } = over({ plain: {} });
    const { pod, words } = await sealed(api, "Lock Me");
    await api.counts({ pod: "plain" });
    const plainOpens = s
      .of("pods.open")
      .filter(({ args }) => args[0] === "plain").length;
    assert.deepEqual(await api.lock({}), { locked: [pod] });
    assert.deepEqual(
      s.of("pod.close").map((call) => call.pod),
      [pod],
    );
    assert.ok(unopened(await caught(api.counts({ pod })), "secret needed"));
    await api.counts({ pod: "plain" });
    assert.equal(
      s.of("pods.open").filter(({ args }) => args[0] === "plain").length,
      plainOpens,
    );
    await api.unlock({ pod, secret: words });
    assert.deepEqual(await api.counts({ pod }), { kinds: [] });
  });

  it("closes nothing, and names nothing, when no encrypted pod is open", async () => {
    const { s, api } = over({ plain: {} });
    await api.counts({ pod: "plain" });
    assert.deepEqual(await api.lock({}), { locked: [] });
    assert.deepEqual(s.of("pod.close"), []);
  });

  it("forgets the six words of a pod still waiting for them", async () => {
    const { api } = over();
    await api.makePod({ person: "Not Yet", encrypt: true });
    await api.lock({});
    await assert.rejects(api.waiting({ pod: "not-yet" }), /not waiting/);
  });
});

describe("Locking when no request comes for `IDLE_LOCK_MS`", () => {
  it("is 15 minutes", () => assert.equal(IDLE_LOCK_MS, 15 * 60 * 1000));

  /** An encrypted pod made through an instance whose clock the test moves. */
  async function clocked(options: StandInOptions = {}) {
    let now = 1_000_000;
    const { s, api } = over({}, options, () => now);
    const { pod, words } = await sealed(api, "Idle");
    return { s, api, pod, words, pass: (ms: number) => void (now += ms) };
  }

  it("keeps an encrypted pod open while each request comes within the time of the one before", async () => {
    const { s, api, pod, pass } = await clocked();
    pass(IDLE_LOCK_MS - 1);
    await api.counts({ pod });
    pass(IDLE_LOCK_MS - 1);
    await api.counts({ pod });
    assert.deepEqual(s.of("pod.close"), []);
  });

  it("keeps an encrypted pod open while the model's tools read its store and its tables within the time of the call before", async () => {
    const { s, api, pod, pass } = await clocked();
    pass(IDLE_LOCK_MS - 1);
    await api.store({ pod });
    pass(IDLE_LOCK_MS - 1);
    await api.tables({ pod });
    pass(IDLE_LOCK_MS - 1);
    await api.counts({ pod });
    assert.deepEqual(s.of("pod.close"), []);
  });

  it("closes the pod when the model's tools read its store after the time, before they read it", async () => {
    const { s, api, pod, pass } = await clocked();
    pass(IDLE_LOCK_MS);
    assert.ok(unopened(await caught(api.store({ pod })), "secret needed"));
    assert.equal(s.of("pod.close").length, 1);
  });

  it("closes the pod when a request comes after the time, before it answers it", async () => {
    const { s, api, pod, pass } = await clocked();
    pass(IDLE_LOCK_MS);
    assert.ok(unopened(await caught(api.counts({ pod })), "secret needed"));
    assert.equal(s.of("pod.close").length, 1);
  });

  it("closes the pod by itself, with no request, at its next look at the clock", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    try {
      const { s, pass } = await clocked();
      pass(IDLE_LOCK_MS);
      // A second at a time, as the clock runs: the looks come one by one, not all in one tick.
      for (let n = 0; n < IDLE_LOCK_MS / 1000; n += 1) {
        mock.timers.tick(1000);
        await new Promise((done) => setImmediate(done));
      }
      assert.equal(s.of("pod.close").length, 1);
    } finally {
      mock.timers.reset();
    }
  });

  it("closes the pod, and stops its sign-in, though the page asks after its connection every `WAIT_MS`, as that is no request of the person", async () => {
    const signals: AbortSignal[] = [];
    const { s, api, pod, pass } = await clocked({ hospitals: parked(signals) });
    const { connection } = await api.connect({
      pod,
      fhirBase: rowOf(north).fhirBase,
    });
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      let ended = false;
      for (let minute = 0; minute < 16 && !ended; minute += 1) {
        pass(60_000);
        let done = false;
        const asked = api
          .connection({ pod, connection, wait: true })
          .then(
            (shown) => shown.settled === true,
            () => true,
          )
          .finally(() => (done = true));
        while (!done) {
          mock.timers.tick(WAIT_MS);
          await new Promise((next) => setImmediate(next));
        }
        ended = await asked;
      }
      assert.ok(ended, "the connection ended within 16 minutes");
    } finally {
      mock.timers.reset();
    }
    assert.equal(s.of("pod.close").length, 1);
    assert.equal(signals[0]?.aborted, true);
  });
});

describe("Deleting every pod · api.deleteAll(), api.resetAll()", () => {
  it("removes every pod, returns their names, and forgets the words of a pod waiting and every connection, stopping its sign-in", async () => {
    const signals: AbortSignal[] = [];
    const { s, api } = over(
      { one: {}, two: {} },
      { hospitals: parked(signals) },
    );
    await api.makePod({ person: "Three", encrypt: true });
    const { connection } = await api.connect({
      pod: "one",
      fhirBase: rowOf(north).fhirBase,
    });
    assert.deepEqual(await api.deleteAll({}), { deleted: ["one", "two"] });
    assert.deepEqual(
      s.of("pods.remove").map(({ args }) => args),
      [[["one", "two"], { all: true }]],
    );
    assert.deepEqual(await names(api), []);
    assert.equal(signals[0]?.aborted, true);
    await assert.rejects(api.waiting({ pod: "three" }), /not waiting/);
    await api.makePod({ person: "One" });
    await assert.rejects(
      api.bring({ pod: "one", connection }),
      /no connection/,
    );
  });

  it("puts back, after deleting every pod, the pods the host restores", async () => {
    const { api } = over({ gone: {} }, { restores: ["restored"] });
    assert.deepEqual(await api.resetAll({}), { pods: ["restored"] });
    assert.deepEqual(await names(api), ["restored"]);
  });

  it("puts back, after deleting every pod, the host's samples, copied again", async () => {
    const { s, api } = over({ gone: {} }, { samples: ["sample"] });
    assert.deepEqual(await api.resetAll({}), { pods: ["sample"] });
    assert.deepEqual(await names(api), ["sample"]);
    assert.equal(s.of("copySample").length, 1);
  });

  it("removes, on `nodeHost`, the pods' folders and every kept answer, and keeps the reference tables' folder", async () => {
    const at = await mkdtemp(join(tmpdir(), "pod-lifecycle-"));
    for (const name of ["a", "b"]) {
      await mkdir(join(at, name), { recursive: true });
      await writeFile(join(at, name, "pod.ttl"), "");
    }
    await mkdir(join(at, ".answers", "a"), { recursive: true });
    await mkdir(join(at, ".tables"), { recursive: true });
    await writeFile(join(at, ".tables", "marker"), "");
    try {
      await nodeHost({ folder: at }).pods.remove(["a", "b"], { all: true });
      assert.deepEqual(await readdir(at), [".tables"]);
      assert.ok(existsSync(join(at, ".tables", "marker")));
    } finally {
      await gone(at);
    }
  });
});
