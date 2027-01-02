import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { podApi } from "cascade-runtime/app";
import {
  standIn,
  type PodTable,
  type StandInOptions,
} from "./stand-in-host.js";

// PodApi's reads of the reference tables, over a host that is no runtime: the stand-in answers what the test tells it,
// and records what PodApi asked. The tables hold one LOINC series; `check` is what the host's check of the feeds did.

const LOINC = "urn:uuid:loinc";
const LDL = "18262-6";
const LDL_IRI = "http://loinc.org/rdf/18262-6";
const SERIES = {
  iri: "urn:uuid:loinc-terms",
  label: "LOINC terms",
  source: LOINC,
  versions: [],
};
const TABLES = {
  held: async () => [SERIES],
  codeNamed: async (_series: unknown, code: string) =>
    code === LDL ? LDL_IRI : undefined,
  facts: async (iri: string) => ({ iri, notation: LDL }),
  search: async () => ({ found: [], total: 0, size: 50 }),
  uses: async () => [],
  about: async () => new Map(),
  classedElsewhere: async () => new Map(),
  inPanels: async () => [],
  labels: async () => new Map(),
};
const KEPT = [
  { feed: "https://tables.example/feed", kept: ["v2"], refused: [] },
];
const BROKEN = new Error("tables are broken");

function over(
  table: Record<string, PodTable> = {},
  options: StandInOptions = {},
) {
  const s = standIn(table, { tables: TABLES, ...options });
  return { s, api: podApi(s.host) };
}
const opened = (s: ReturnType<typeof standIn>, name: string) =>
  s.of("pods.open").filter(({ args }) => args[0] === name).length;

describe("Reading the reference tables for their screens · api.held(), api.table()", () => {
  it("api.unheldTables({ pod }) returns the table versions the pod was matched with that the app does not hold", async () => {
    const { api } = over({ alex: { unheld: ["urn:x:map-2"] } });
    assert.deepEqual(await api.unheldTables({ pod: "alex" }), {
      versions: ["urn:x:map-2"],
    });
    await api.close();
  });

  it("api.held() returns the series the tables hold", async () => {
    const { api } = over();
    assert.deepEqual((await api.held()).held, [SERIES]);
    await api.close();
  });

  it("api.held() returns no series and `failed: true` when the tables cannot be read, and does not throw", async () => {
    const { api } = over({}, { tablesFail: BROKEN });
    assert.deepEqual(await api.held(), { held: [], failed: true });
    await api.close();
  });

  it("api.table() with no `id` returns the first publisher's series", async () => {
    const { api } = over();
    assert.equal((await api.table({})).source?.iri, LOINC);
    await api.close();
  });

  it("api.table({ id, code }) returns in `facts` what the tables say of the code the publisher names", async () => {
    const { api } = over();
    const out = await api.table({ id: "loinc", code: LDL });
    assert.deepEqual(out.facts, { iri: LDL_IRI, notation: LDL });
    await api.close();
  });

  it("api.table({ id, code }) refuses a code the publisher's tables hold no term for", async () => {
    const { api } = over();
    await assert.rejects(api.table({ id: "loinc", code: "0000-0" }), {
      name: "Refusal",
      message: "LOINC terms holds no code 0000-0",
    });
    await api.close();
  });

  it("api.table({ id }) refuses a publisher the tables do not hold", async () => {
    const { api } = over();
    await assert.rejects(api.table({ id: "snomed" }), {
      name: "Refusal",
      message: "no reference table snomed is held",
    });
    await api.close();
  });
});

describe("Writing records, a judgment, a note and a retraction · api.enter(), api.judge(), api.annotate(), api.retract()", () => {
  it("makes each call on the host's session for the pod, the body beside the pod's name, and answers what the session answers", async () => {
    const { s, api } = over({ p: {} });
    const body = { id: "urn:uuid:7d1c2b3a-0f4e-4a5b-9c6d-8e7f6a5b4c3d" };
    const records = [{ kind: "condition", fields: { conditionName: "Gout" } }];
    assert.deepEqual(await api.enter({ pod: "p", ...body, records }), {
      records: [
        {
          ref: "condition@r:000000000000",
          version: "condition@v:000000000000",
          entry: "condition@e:000000000000",
        },
      ],
    });
    assert.deepEqual(await api.judge({ pod: "p", ...body, verdict: "same" }), {
      judgment: "judgment:000000000000",
    });
    assert.deepEqual(await api.annotate({ pod: "p", ...body }), {
      annotation: "annotation:000000000000",
    });
    assert.deepEqual(await api.retract({ pod: "p", ...body, what: "x" }), {
      retracted: "annotation:000000000000",
    });
    assert.deepEqual(
      s.calls
        .filter(({ on }) => on.startsWith("session.write."))
        .map(({ on, args }) => [on, args]),
      [
        ["session.write.enter", [{ ...body, records }]],
        ["session.write.judge", [{ ...body, verdict: "same" }]],
        ["session.write.annotate", [body]],
        ["session.write.retract", [{ ...body, what: "x" }]],
      ],
    );
    await api.close();
  });

  it("writes nothing, and says so, when the host gives no session", async () => {
    const { api } = over({ p: {} }, { writes: false });
    assert.deepEqual(await api.annotate({ pod: "p" }), {
      written: false,
      refused: "the host gives no session, so nothing is written",
    });
    await api.close();
  });
});

describe("Reading a pod's medications by class and its labs by panel · api.classes(), api.panel()", () => {
  it("api.panel() asks the pod for the panel's results by its code, and returns them", async () => {
    const row = { entry: "urn:test:p/ldl" };
    const { s, api } = over({ p: { other: { panelResults: () => [row] } } });
    const out = await api.panel({ pod: "p", panel: "24331-1" });
    assert.deepEqual(
      s.of("pod.panelResults", "p").map(({ args }) => args),
      [["24331-1"]],
    );
    assert.deepEqual(out.rows, [row]);
    await api.close();
  });

  it("api.panel() refuses a panel given as no code", async () => {
    const { api } = over({ p: {} });
    await assert.rejects(api.panel({ pod: "p", panel: "" }), {
      name: "Refusal",
      message: "a panel is a LOINC code: name one",
    });
    await api.close();
  });

  it("api.classes() asks the pod for its medications' classes once, and returns them in `rows`", async () => {
    const row = { medication: "urn:test:p/atorvastatin" };
    const { s, api } = over({
      p: { other: { medicationClasses: () => [row] } },
    });
    const out = await api.classes({ pod: "p" });
    assert.equal(s.of("pod.medicationClasses", "p").length, 1);
    assert.deepEqual(out.rows, [row]);
    await api.close();
  });

  for (const operation of ["classes", "panel"] as const)
    it(`api.${operation}() rejects with the host's own error when the reference tables cannot be read`, async () => {
      const { api } = over({ p: {} }, { tablesFail: BROKEN });
      await assert.rejects(api[operation]({ pod: "p", panel: LDL }), BROKEN);
      await api.close();
    });
});

/**
 * A check of the feeds that kept a version closes the plain pods, so their next read opens them under the new tables,
 * and keeps the encrypted ones open, so they do not ask for their six words a second time.
 */
describe("Drawing the trend of a test · api.trend()", () => {
  it("returns each point with the flag, the words of a flag and the disagreements its result's row has (#1641)", async () => {
    const marks = {
      flag: [
        "https://ns.cascadeprotocol.org/codes/observationinterpretation/A",
        "https://ns.cascadeprotocol.org/codes/observationinterpretation/HH",
      ],
      flagWords: ["Critical high"],
      disagreements: ["different-result-values"],
    };
    const row = { code: LDL_IRI, value: "7.1", unit: "mmol/L" };
    const { api } = over({
      alex: {
        other: {
          labResults: () => [
            { ...row, entry: "urn:x:a", taken: "2026-03-05", ...marks },
            { ...row, entry: "urn:x:b", taken: "2026-03-06" },
          ],
        },
      },
    });
    const { series } = (await api.trend({ pod: "alex", named: false })) as {
      series: { results: object[] };
    };
    const point = { value: 7.1, unit: "mmol/L" };
    assert.deepEqual(series.results, [
      { ...point, date: "2026-03-05", entry: "urn:x:a", ...marks },
      { ...point, date: "2026-03-06", entry: "urn:x:b" },
    ]);
    await api.close();
  });
});

describe("Checking the reference tables' feeds · api.checkTables()", () => {
  const SECRET = "one two three four five six";
  async function checkedAfterReads(checked: unknown) {
    const { s, api } = over(
      { plain: {}, sealed: { secret: SECRET } },
      { checked },
    );
    await api.unlock({ pod: "sealed", secret: SECRET });
    const unlocked = opened(s, "sealed");
    await api.pod({ pod: "plain" });
    const out = await api.checkTables();
    await api.pod({ pod: "plain" });
    const sealed = await api.pod({ pod: "sealed" });
    await api.close();
    return { out, s, sealed, reopened: opened(s, "sealed") - unlocked };
  }

  it("returns what the host's check did, in `checked`, and the series held after it", async () => {
    const { out } = await checkedAfterReads(KEPT);
    assert.deepEqual(out, { checked: KEPT, held: [SERIES] });
  });

  it("opens a plain pod again at its next read when the check kept a version", async () => {
    assert.equal(opened((await checkedAfterReads(KEPT)).s, "plain"), 2);
  });

  it("keeps an unlocked encrypted pod open when the check kept a version", async () => {
    const { sealed, reopened } = await checkedAfterReads(KEPT);
    assert.equal(sealed.locked, undefined);
    assert.equal(reopened, 0);
  });

  it("opens no pod again when the check kept nothing", async () => {
    const nothing = [
      { feed: "https://tables.example/feed", kept: [], refused: [] },
    ];
    assert.equal(opened((await checkedAfterReads(nothing)).s, "plain"), 1);
  });
});
