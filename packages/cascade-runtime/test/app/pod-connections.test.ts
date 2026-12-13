import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it, mock } from "node:test";
import { loadHospital } from "@the-cascade-protocol/sandbox/node";
import { ConnectionFailure } from "cascade-runtime";
import { nodeHost, podApi, WAIT_MS } from "cascade-runtime/app";
import {
  type Alter,
  answering,
  type Loaded,
  routed,
  rowOf,
} from "../hospitals.js";
import { removed } from "../settled.js";
import { APP } from "../writing.js";
import {
  type PodTable,
  standIn,
  type StandInOptions,
} from "./stand-in-host.js";

// A connection is one sign-in at one hospital and the pull that follows; `api.bring()` imports what was pulled into the
// pod, on the host's session for it. The hospital is Cascade North, in the process, whose patient `story-statin` is Ines
// Calloway. The pods are the stand-in host's, whose session's `import` answers what each test scripts, except in the last
// suite, which brings a pull into a real pod.
//
// @rule runtime/arrivals.feature A16

type Api = ReturnType<typeof podApi>;
type Shown = Awaited<ReturnType<Api["connection"]>> & Record<string, unknown>;

const PATIENT = "story-statin";
const PROFILE = "urn:uuid:profile-of-the-pull";

let north: Loaded;
before(async () => {
  north = await loadHospital("cascade-north");
});
const fhirBase = () => rowOf(north).fhirBase;

const made: Api[] = [];
after(() => Promise.all(made.map((api) => api.close())));

/**
 * Cascade North as a host's hospitals: its sign-in page answered as the patient, cancelled for the pod `empty`. `seen`
 * gets each authorize URL; `alter` changes what the hospital answers.
 */
function northHospitals(seen: URL[] = [], alter?: Alter) {
  const fetch = routed(
    [{ ...north, autoApprove: undefined }],
    { requests: [], secrets: new Set() },
    alter,
  );
  return {
    directory: async () => [rowOf(north)],
    registration: {
      clientId: "cascade-app",
      redirectUri: "https://app.test.invalid/callback",
    },
    fetch,
    ready: async () => undefined,
    signIn:
      (
        _row: unknown,
        { pod }: { pod: string },
        report: (href: string) => void,
      ) =>
      async (authorize: URL, signal?: AbortSignal) => {
        seen.push(new URL(authorize));
        report(authorize.href);
        return answering(PATIENT, pod === "empty" ? "cancel" : "allow")(fetch)(
          authorize,
          signal,
        );
      },
    pullName: () => "north",
  };
}

function over(
  table: Record<string, PodTable>,
  options: StandInOptions = { hospitals: northHospitals() },
) {
  const s = standIn(table, options);
  const api = podApi(s.host);
  made.push(api);
  return { s, api };
}

/** A connection of `pod`, waited for until it has settled. */
async function settledConnection(api: Api, pod: string) {
  const { connection } = await api.connect({ pod, fhirBase: fhirBase() });
  let shown = (await api.connection({ pod, connection, wait: true })) as Shown;
  for (let tries = 0; !shown.settled && tries < 120; tries++)
    shown = (await api.connection({ pod, connection, wait: true })) as Shown;
  return { connection, shown };
}

/** `pod`'s connection brought in, and the connection once that has settled. */
async function broughtIn(api: Api, pod: string, connection: number) {
  const at = { pod, connection };
  const answered = await api.bring(at);
  let shown = (await api.connection({ ...at, wait: true })) as Shown;
  for (let tries = 0; shown.bringing !== undefined && tries < 120; tries++)
    shown = (await api.connection({ ...at, wait: true })) as Shown;
  return { answered, shown };
}

/** What a pod's import answers, as the real one tells the app. */
interface Imports {
  /** The profiles the pull names, which `claimProfiles` is given, where an import is. */
  named?: string[];
  wrote?: boolean;
  /** The profiles the import leaves no About or NotAbout answering. */
  unclaimed?: string[];
  refused?: string;
  /** Thrown once the import has told its parts. */
  throws?: Error;
}

/** A pod's `import`: each call answers the next of `script`, the last one again after that. */
function importing(...script: Imports[]) {
  let at = 0;
  return async (
    _files: unknown,
    options: {
      claimProfiles?: (named: string[]) => unknown;
      onProgress?: (part: object) => unknown;
    },
  ) => {
    const step = script[Math.min(at++, script.length - 1)]!;
    const named = step.named ?? [];
    // As the real import: one that files nothing is not asked which profiles to claim.
    const asked = options.claimProfiles !== undefined && step.wrote === true;
    if (asked) options.claimProfiles!(named);
    for (const part of ["loading the adapter", "converting", "saving"])
      await options.onProgress?.({ part });
    if (step.throws !== undefined) throw step.throws;
    return {
      wrote: step.wrote === true ? ["urn:test:file"] : [],
      activity: "urn:test:import",
      claimedProfiles: [],
      unclaimedProfiles: step.unclaimed ?? [],
      ...(step.refused !== undefined && { refused: step.refused }),
    };
  };
}
const FIRST_TRY: Imports = {
  named: [PROFILE],
  wrote: true,
  unclaimed: [PROFILE],
};
/** The claim fails after the pull is filed: the retry files nothing and leaves the profile unclaimed. */
const CLAIM_FAILS: Imports[] = [FIRST_TRY, { unclaimed: [PROFILE] }];
/** On a host that gives no session the claim is the import's own: the first import throws, the retry's claim is refused. */
const IMPORT_THROWS: Imports[] = [
  { ...FIRST_TRY, throws: new Error("no room to write the About") },
  { unclaimed: [PROFILE] },
];

/** The profile a `judge` About's body claims. */
const profileOf = (body: { members: string[] }) =>
  body.members[0]!.replace("patient-profile:", "");

/**
 * A pod brought the record of another person: `imports` is what its import answers, `waiting` the profiles its review
 * lists as no one's answer yet, less those it was given an About for. A bring that fails to be tried again is, on the
 * same app or, with `restarts`, on one made again over the same host; with `disclaims`, the owner says those profiles
 * are not them in between. The first About is not filed when `claimFails` throws it, or `refuses` it. With `writes`
 * false, the host gives no session, so nothing is written.
 */
async function brought({
  title,
  imports,
  waiting = [],
  related = [],
  restarts = false,
  disclaims = [],
  claimFails,
  writes = true,
}: {
  title?: string;
  imports: Imports[];
  waiting?: string[];
  related?: string[];
  restarts?: boolean;
  disclaims?: string[];
  claimFails?: "throws" | "refuses";
  writes?: boolean;
}) {
  const pod = "rowan-ellery-marsh";
  const judged: string[] = [];
  let reviews = 0;
  let failing = claimFails;
  const { s, api: first } = over(
    {
      [pod]: {
        ...(title !== undefined && { title }),
        import: importing(...imports),
        judge: (body: { members: string[] }) => {
          const failure = failing;
          failing = undefined;
          if (failure === "throws")
            throw new Error("no room to write the About");
          if (failure === "refuses")
            return { written: false, refused: "the About is refused" };
          judged.push(profileOf(body));
          return undefined;
        },
        other: {
          related: () => related,
          review: () => {
            reviews += 1;
            return waiting
              .filter(
                (profile) =>
                  !judged.includes(profile) && !disclaims.includes(profile),
              )
              .map((about) => ({
                kind: "profile-unanswered",
                about,
                records: 3,
              }));
          },
        },
      },
    },
    { hospitals: northHospitals(), writes },
  );
  const logged = mock.method(console, "error", () => undefined);
  try {
    let api = first;
    let { connection } = await settledConnection(api, pod);
    const firstTry = (await broughtIn(api, pod, connection)).shown;
    const reviewsAtFirst = reviews;
    if (firstTry.retry === true && restarts) {
      await api.close();
      api = podApi(s.host);
      made.push(api);
      ({ connection } = await settledConnection(api, pod));
    }
    const shown =
      firstTry.retry === true
        ? (await broughtIn(api, pod, connection)).shown
        : firstTry;
    const again = podApi(s.host);
    made.push(again);
    return {
      failedFirst: firstTry.failed as string | undefined,
      reviewsAtFirst,
      order: s.calls.map(({ on }) => on),
      shown,
      judged,
      imports: s.of("session.import").length,
      podImports: s.of("pod.import").length,
      retitled: s.of("pod.retitle").map(({ args }) => args[0]),
      matches: s.of("pod.match").map(({ args }) => args[0]),
      title: (await again.pods({})).pods.find(({ name }) => name === pod)
        ?.title,
    };
  } finally {
    logged.mock.restore();
  }
}

describe("Finding a hospital and connecting to it · api.hospitals(), api.connect(), api.connection()", () => {
  it("returns the hospitals of the directory whose name matches `q`", async () => {
    const { rows } = await over({}).api.hospitals({ q: "north" });
    assert.deepEqual(
      rows.map(({ name }) => name),
      [rowOf(north).name],
    );
  });

  it("refuses a hospital that is not in the directory", async () => {
    const { api } = over({ ada: {} });
    await assert.rejects(
      api.connect({ pod: "ada", fhirBase: "https://nowhere.invalid/fhir" }),
      /not in the directory/,
    );
  });

  it("returns the connection's number and in `authorize` where the person signs in, asking for `launch/patient`, `patient/*.read` and `patient/*.rs`", async () => {
    const seen: URL[] = [];
    const { api } = over({ ada: {} }, { hospitals: northHospitals(seen) });
    const { connection, authorize } = await api.connect({
      pod: "ada",
      fhirBase: fhirBase(),
    });
    assert.ok(Number.isInteger(connection) && connection > 0);
    assert.equal(authorize, seen[0]?.href);
    assert.deepEqual(seen[0]?.searchParams.get("scope")?.split(" "), [
      "launch/patient",
      "patient/*.read",
      "patient/*.rs",
    ]);
  });

  it("returns, once pulled, the count of requests, the patient's name, the pull's sources and whether the pod is titled, and nothing of the bundle", async () => {
    const { api } = over({ ada: { title: "Ada" } });
    const { shown } = await settledConnection(api, "ada");
    assert.equal(shown.step, "pulled");
    assert.ok(shown.requests > 0);
    assert.equal(shown.patient, "Ines Calloway");
    assert.equal(shown.titled, true);
    assert.ok(!JSON.stringify(shown).includes('"bundle"'));
  });

  it("writes the hospital server's record to the pod before the first request for the patient", async () => {
    const recordedAtPatient: number[] = [];
    const stand = { s: undefined as ReturnType<typeof standIn> | undefined };
    const hospitals = northHospitals([], async (request, hospital) => {
      if (new URL(request.url).pathname.includes("/Patient"))
        recordedAtPatient.push(stand.s!.of("session.connect").length);
      return hospital(request);
    });
    const { s, api } = over({ ada: {} }, { hospitals });
    stand.s = s;
    await settledConnection(api, "ada");
    assert.equal(recordedAtPatient[0], 1);
  });

  it("records the connect on the pod's own call, with no notRecorded, when the host gives no session", async () => {
    const { s, api } = over(
      { ada: {} },
      { hospitals: northHospitals(), writes: false },
    );
    const { shown } = await settledConnection(api, "ada");
    assert.equal(shown.step, "pulled");
    assert.equal(shown.notRecorded, undefined);
    assert.equal(s.of("pod.connect").length, 1);
    assert.deepEqual(s.of("session.connect"), []);
  });

  for (const [title, answer, said] of [
    [
      "answered 404 to `metadata`",
      () => new Response("{}", { status: 404 }),
      /answered 404 to metadata/,
    ],
    [
      "sent a report that is no CapabilityStatement",
      () => Response.json({ resourceType: "Basic" }),
      /^Refused: .*CapabilityStatement/,
    ],
  ] as const)
    it(`says in \`notRecorded\` that the server ${title}, writes no server record, and pulls all the same`, async () => {
      const hospitals = northHospitals([], (request, hospital) =>
        new URL(request.url).pathname.endsWith("/metadata")
          ? Promise.resolve(answer())
          : hospital(request),
      );
      const { s, api } = over({ ada: {} }, { hospitals });
      const { shown } = await settledConnection(api, "ada");
      assert.equal(shown.step, "pulled");
      assert.match(String(shown.notRecorded), said);
      assert.deepEqual(s.of("session.connect"), []);
    });

  it('says `step: "failed"` and `failure: "cancelled"` when the person cancels the sign-in', async () => {
    const { shown } = await settledConnection(over({ empty: {} }).api, "empty");
    assert.equal(shown.step, "failed");
    assert.equal(shown.failure, "cancelled");
  });

  it('returns with `wait: "change"` only once the step, the count of requests or the bring-in\'s part has changed', async () => {
    const { api } = over({ ada: {} });
    const { connection } = await api.connect({
      pod: "ada",
      fhirBase: fhirBase(),
    });
    const at = { pod: "ada", connection };
    const state = ({ step, requests, bringing }: Shown) =>
      JSON.stringify([step, requests, bringing]);
    let shown = (await api.connection(at)) as Shown;
    const states = [state(shown)];
    while (!shown.settled) {
      const asked = performance.now();
      shown = (await api.connection({ ...at, wait: "change" })) as Shown;
      const held = performance.now() - asked;
      const now = state(shown);
      // The same state again is a hold that ran out, which is `WAIT_MS` long.
      if (now === states.at(-1))
        assert.ok(held >= WAIT_MS, `${now} again after ${held} ms`);
      states.push(now);
    }
    assert.ok(states.length > 1);
  });

  describe("given a sign-in that waits for a person who never comes", () => {
    const parked = (signals: AbortSignal[]) => ({
      ...northHospitals(),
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
    });

    it("returns the connection as it is, still `signing in`, after `WAIT_MS` of `wait: true`", async () => {
      const { api } = over({ ada: {} }, { hospitals: parked([]) });
      const { connection } = await api.connect({
        pod: "ada",
        fhirBase: fhirBase(),
      });
      mock.timers.enable({ apis: ["setTimeout"] });
      try {
        let held: Shown | undefined;
        void api
          .connection({ pod: "ada", connection, wait: true })
          .then((shown) => (held = shown as Shown));
        while (held === undefined) {
          mock.timers.tick(WAIT_MS);
          await new Promise((done) => setImmediate(done));
        }
        assert.equal(held.step, "signing in");
      } finally {
        mock.timers.reset();
      }
    });

    it("stops the sign-in on `api.close()`", async () => {
      const signals: AbortSignal[] = [];
      const { api } = over({ ada: {} }, { hospitals: parked(signals) });
      await api.connect({ pod: "ada", fhirBase: fhirBase() });
      await api.close();
      assert.equal(signals[0]?.aborted, true);
    });
  });
});

/**
 * The world's date is a day the app can set so that the demo hospitals answer as they would have then. The host keeps
 * it as an instant, and a connection started under it carries it.
 */
describe("Setting the day the demo hospitals answer as of · api.setWorldDate()", () => {
  /** An app over a host whose world's date is `held()`. */
  function dated() {
    let asOf: string | undefined;
    const world = {
      get: () => asOf,
      set: (to: string | undefined) => {
        asOf = to;
      },
    };
    const { api } = over({ ada: {} }, { hospitals: northHospitals(), world });
    return { api, held: () => asOf };
  }

  it("sets the host's world date to the last second of the day given, and returns it in `asOf`", async () => {
    const { api, held } = dated();
    assert.deepEqual(await api.setWorldDate({ date: "2024-02-01" }), {
      asOf: "2024-02-01T23:59:59Z",
    });
    assert.equal(held(), "2024-02-01T23:59:59Z");
  });

  it("clears it when `date` is empty", async () => {
    const { api, held } = dated();
    await api.setWorldDate({ date: "2024-02-01" });
    assert.deepEqual(await api.setWorldDate({ date: "" }), {});
    assert.equal(held(), undefined);
  });

  it("refuses text that is no date, saying the two forms a date takes", async () => {
    await assert.rejects(
      dated().api.setWorldDate({ date: "soon" }),
      /"soon" is not a date: give a day as YYYY-MM-DD, or an instant with its timezone\./,
    );
  });

  it("gives a connection to a demo hospital, started after it is set, that date in `asOf`", async () => {
    const { api } = dated();
    await api.setWorldDate({ date: "2024-02-01" });
    const { connection } = await api.connect({
      pod: "ada",
      fhirBase: fhirBase(),
    });
    const shown = (await api.connection({ pod: "ada", connection })) as Shown;
    assert.equal(shown.asOf, "2024-02-01T23:59:59Z");
  });
});

describe("Bringing a pull into the pod · api.bring()", () => {
  it('returns `step: "bringing in"`, and imports the pull once: a second call returns `step: "pulled"`', async () => {
    const { s, api } = over({ ada: { import: importing(FIRST_TRY) } });
    const { connection } = await settledConnection(api, "ada");
    const at = { pod: "ada", connection };
    assert.deepEqual(await api.bring(at), { step: "bringing in" });
    const { shown } = await broughtIn(api, "ada", connection);
    assert.equal(shown.broughtIn, true);
    assert.equal(shown.failed, undefined);
    assert.deepEqual(await api.bring(at), { step: "pulled" });
    assert.equal(s.of("session.import").length, 1);
  });

  it("refuses a connection that pulled nothing, and a number that is no connection of the pod", async () => {
    const { api } = over({ empty: {} });
    const { connection } = await settledConnection(api, "empty");
    await assert.rejects(
      api.bring({ pod: "empty", connection }),
      /nothing pulled to bring in/,
    );
    await assert.rejects(
      api.bring({ pod: "empty", connection: 999 }),
      /no connection 999/,
    );
  });

  it("runs the matcher once, over the import, on a pull that files records and claims their profile, reading no review first", async () => {
    const { matches, order, reviewsAtFirst, shown } = await brought({
      imports: [FIRST_TRY],
    });
    assert.equal(shown.broughtIn, true);
    assert.deepEqual(matches, ["urn:test:import"]);
    assert.equal(reviewsAtFirst, 0);
    assert.ok(
      order.indexOf("session.write.judge") < order.indexOf("pod.match"),
      order.join(", "),
    );
  });

  it("runs no matcher on a second pull of the same records, which files nothing and claims nothing", async () => {
    const { s, api } = over({
      ada: { import: importing(FIRST_TRY, { wrote: false }) },
    });
    await broughtIn(
      api,
      "ada",
      (await settledConnection(api, "ada")).connection,
    );
    const { shown } = await broughtIn(
      api,
      "ada",
      (await settledConnection(api, "ada")).connection,
    );
    assert.equal(shown.broughtIn, true);
    assert.equal(s.of("pod.match").length, 1);
  });

  it("runs the matcher again on a bring tried again after its matcher failed, though the retry files and claims nothing", async () => {
    let failing = true;
    const { s, api } = over({
      ada: {
        import: importing(FIRST_TRY, { wrote: false }),
        match: () => {
          if (!failing) return;
          failing = false;
          throw new Error("the matcher stopped");
        },
      },
    });
    const logged = mock.method(console, "error", () => undefined);
    try {
      const { connection } = await settledConnection(api, "ada");
      const failed = (await broughtIn(api, "ada", connection)).shown;
      const retried = (await broughtIn(api, "ada", connection)).shown;
      assert.match(String(failed.failed), /^Not brought in: /);
      assert.equal(failed.retry, true);
      assert.equal(retried.broughtIn, true);
      assert.equal(s.of("pod.match").length, 2);
    } finally {
      logged.mock.restore();
    }
  });

  it("says `Not brought in: …` with `retry: true` when the import throws an error of the app's own, keeps its text out, and logs it once", async () => {
    const { api } = over({
      ada: {
        import: async () => {
          throw new Error("the pod at C:\\secret\\ada is closed");
        },
      },
    });
    const logged = mock.method(console, "error", () => undefined);
    try {
      const { connection } = await settledConnection(api, "ada");
      const { shown } = await broughtIn(api, "ada", connection);
      assert.equal(shown.step, "pulled");
      assert.equal(shown.retry, true);
      assert.match(String(shown.failed), /^Not brought in: /);
      assert.ok(!String(shown.failed).includes("secret"));
      assert.equal(logged.mock.callCount(), 1);
    } finally {
      logged.mock.restore();
    }
  });

  it("titles a pod with no name on file after the person of the record, still so when opened again, and leaves a name on file", async () => {
    const untitled = await brought({ imports: [FIRST_TRY] });
    assert.deepEqual(untitled.retitled, ["Ines Calloway"]);
    assert.equal(untitled.title, "Ines Calloway");
    const titled = await brought({ title: "Ada", imports: [FIRST_TRY] });
    assert.deepEqual(titled.retitled, []);
    assert.equal(titled.title, "Ada");
  });

  it("says `Refused: …` and leaves the title when the import is refused", async () => {
    const refused = await brought({
      imports: [{ ...FIRST_TRY, refused: "not a record" }],
    });
    assert.match(String(refused.shown.failed), /^Refused: not a record/);
    assert.deepEqual(refused.retitled, []);
  });

  it("neither titles the pod nor judges a profile when the import claimed nothing, as when its owner has said it is not them", async () => {
    const disclaimed = await brought({
      imports: [{ named: [PROFILE], wrote: true }],
    });
    assert.equal(disclaimed.shown.broughtIn, true);
    assert.deepEqual(disclaimed.judged, []);
    assert.deepEqual(disclaimed.retitled, []);
  });

  it("files no About over a related person the pull names as its patient, which `judge` takes none over, and leaves the pod untitled", async () => {
    const sam = "urn:uuid:related-person-of-the-pull";
    const brings = await brought({
      imports: [{ ...FIRST_TRY, named: [PROFILE, sam], unclaimed: [sam] }],
      related: [sam],
    });
    assert.equal(brings.shown.broughtIn, true);
    assert.deepEqual(brings.judged, []);
    assert.deepEqual(brings.retitled, []);
    assert.equal(brings.matches.length, 1);
  });

  it("titles the pod on a first try that claims the one patient profile its pull names beside a related person", async () => {
    const sam = "urn:uuid:related-person-of-the-pull";
    const brings = await brought({
      imports: [
        { ...FIRST_TRY, named: [PROFILE, sam], unclaimed: [PROFILE, sam] },
      ],
      related: [sam],
    });
    assert.equal(brings.shown.broughtIn, true);
    assert.deepEqual(brings.judged, [PROFILE]);
    assert.deepEqual(brings.retitled, ["Ines Calloway"]);
  });

  it("claims the profile, titles the pod and runs the matcher once, when a bring is tried again after its claim failed", async () => {
    const retried = await brought({
      imports: CLAIM_FAILS,
      waiting: [PROFILE],
      claimFails: "throws",
    });
    assert.match(retried.failedFirst ?? "", /^Not brought in: /);
    assert.equal(retried.shown.broughtIn, true);
    assert.deepEqual(retried.judged, [PROFILE]);
    assert.equal(retried.title, "Ines Calloway");
    assert.equal(retried.matches.length, 1);
  });

  it("brings in on the pod's own call, twice (the bring, then its retry after the claim failed), and refuses the About on the retry, when the host gives no session, saying nothing is written", async () => {
    const unwritten = await brought({
      imports: IMPORT_THROWS,
      waiting: [PROFILE],
      writes: false,
    });
    assert.match(
      String(unwritten.shown.failed),
      /^Refused: the About of \S+ is not filed: the host gives no session, so nothing is written$/,
    );
    assert.deepEqual(unwritten.judged, []);
    assert.equal(unwritten.imports, 0);
    assert.equal(unwritten.podImports, 2);
  });

  it("claims on a retry only the profiles its own pull named, leaving another pull's for the person to answer", async () => {
    const other = "urn:uuid:profile-of-another-pull";
    const retried = await brought({
      imports: CLAIM_FAILS,
      waiting: [PROFILE, other],
      claimFails: "throws",
    });
    assert.deepEqual(retried.judged, [PROFILE]);
  });

  it("titles the pod on a retry whose pull also names a profile answered before", async () => {
    const retried = await brought({
      imports: [
        {
          ...FIRST_TRY,
          named: [PROFILE, "urn:uuid:answered-before-this-pull"],
        },
        { unclaimed: [PROFILE] },
      ],
      waiting: [PROFILE],
      claimFails: "throws",
    });
    assert.match(retried.failedFirst ?? "", /^Not brought in: /);
    assert.deepEqual(retried.judged, [PROFILE]);
    assert.equal(retried.title, "Ines Calloway");
  });

  it("fails a bring, to be tried again, when the pod refuses the About, and the retry claims it", async () => {
    const refused = await brought({
      imports: CLAIM_FAILS,
      waiting: [PROFILE],
      claimFails: "refuses",
    });
    assert.match(refused.failedFirst ?? "", /^Not brought in: /);
    assert.deepEqual(refused.judged, [PROFILE]);
  });

  it("claims nothing on the retry when the owner said the profile is not them after the first claim failed", async () => {
    const kept = await brought({
      imports: [FIRST_TRY, { unclaimed: [] }],
      waiting: [PROFILE],
      disclaims: [PROFILE],
      claimFails: "throws",
    });
    assert.match(kept.failedFirst ?? "", /^Not brought in: /);
    assert.deepEqual(kept.judged, []);
    assert.deepEqual(kept.retitled, []);
  });

  it("claims nothing when the bring is tried again on an app opened again, which never heard what the pull named", async () => {
    const restarted = await brought({
      imports: [FIRST_TRY, { named: [PROFILE] }],
      waiting: [PROFILE],
      restarts: true,
      claimFails: "throws",
    });
    assert.match(restarted.failedFirst ?? "", /^Not brought in: /);
    assert.equal(restarted.shown.broughtIn, true);
    assert.deepEqual(restarted.judged, []);
    assert.deepEqual(restarted.retitled, []);
  });

  for (const [title, name] of [
    ["is written only as `text`", [{ text: "Rowan Marsh" }]],
    ["is only a blank given name", [{ given: [" "] }]],
  ] as const)
    it(`gives no \`patient\`, does not retitle the pod and logs nothing, when the record's person's name ${title}`, async () => {
      const nameless = (value: unknown): unknown =>
        Array.isArray(value)
          ? value.map(nameless)
          : typeof value === "object" && value !== null
            ? Object.fromEntries(
                Object.entries(value).map(([key, each]) => [
                  key,
                  key === "name" &&
                  (value as { resourceType?: string }).resourceType ===
                    "Patient"
                    ? name
                    : nameless(each),
                ]),
              )
            : value;
      const hospitals = northHospitals([], async (request, hospital) => {
        const response = await hospital(request);
        if (!response.headers.get("Content-Type")?.includes("json"))
          return response;
        return new Response(
          JSON.stringify(nameless(await response.clone().json())),
          response,
        );
      });
      const { s, api } = over(
        { ada: { import: importing(FIRST_TRY) } },
        { hospitals },
      );
      const logged = mock.method(console, "error", () => undefined);
      try {
        const { connection } = await settledConnection(api, "ada");
        const { shown } = await broughtIn(api, "ada", connection);
        assert.equal(shown.broughtIn, true);
        assert.equal(shown.patient, undefined);
        assert.deepEqual(s.of("pod.retitle"), []);
        assert.equal(logged.mock.callCount(), 0);
      } finally {
        logged.mock.restore();
      }
    });
});

describe("Bringing a pull into a real pod · nodeHost(), api.bring()", () => {
  let folder: string;
  const read = {} as {
    shown: Shown;
    imports: readonly unknown[];
    entries: readonly string[];
    audited: readonly unknown[];
  };
  before(async () => {
    folder = await mkdtemp(join(tmpdir(), "pod-connections-"));
    const host = {
      ...nodeHost({ folder, app: APP }),
      hospitals: northHospitals(),
    };
    const api = podApi(host);
    try {
      await api.makePod({ person: "Ada" });
      const { connection } = await settledConnection(api, "ada");
      read.shown = (await broughtIn(api, "ada", connection)).shown;
      read.imports = (await api.imports({ pod: "ada" })).items;
      const kinds = new Map<string, number>();
      for (const { ref } of (await api.entries({ pod: "ada" })).items) {
        const kind = ref?.split("@")[0] ?? "";
        kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
      }
      read.entries = [...kinds].map(([kind, n]) => `${kind} ${n}`).sort();
      read.audited = (await api.audit({ pod: "ada" })).items
        .map(({ action, outcome, requestedBy }) => ({
          action,
          outcome,
          requestedBy: requestedBy?.name,
        }))
        .sort((a, b) => (a.action < b.action ? -1 : 1));
    } finally {
      await api.close();
    }
  });
  after(() => removed(folder));

  it("brings the pull in, and the pod's entries are those an import that claims its profile in one call made", () => {
    assert.equal(read.shown.broughtIn, true, JSON.stringify(read.shown));
    assert.deepEqual(read.entries, ["lab-result 6", "medication 2"]);
  });

  it("holds one import for one bring-in: the pod's record of the connect is none, and the connect, the import and the About of its profile are each a call on the host's session for the pod's owner, with its audit record", () => {
    assert.equal(read.imports.length, 1, JSON.stringify(read.imports));
    assert.deepEqual(read.audited, [
      { action: "connect", outcome: "succeeded", requestedBy: "the patient" },
      { action: "import", outcome: "succeeded", requestedBy: "the patient" },
      { action: "judge", outcome: "succeeded", requestedBy: "the patient" },
    ]);
  });
});
