import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { Graph, parseGraph } from "../src/graph.js";
import {
  earliestCreation,
  observedAsOfBasis,
  observedIn,
} from "../src/observed.js";
import { OxigraphStore } from "../src/oxigraph-store.js";
import type { Replayed } from "../src/replay.js";
import { iri, literal, XSD } from "../src/rdf.js";
import { appleHealthExport } from "@cascade-runtime/apple-health";
import { layout, replayed } from "./vocabulary.js";

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const DOCUMENT = iri("urn:example:document");
const PROPERTY = {
  created: "http://purl.org/dc/terms/created",
  answered: `${CASCADE}answeredAsOf`,
  gathered: `${CASCADE}gatheredOn`,
  retrieved: "http://purl.org/pav/retrievedOn",
  received: `${CASCADE}receivedOn`,
};
const STARTED = literal("2026-06-07T09:00:00Z", `${XSD}dateTime`);
const CHANGED = literal("2020-03-02T10:00:00Z", `${XSD}dateTime`);

/** The observation time and basis of an arrival whose one document states these, each `[value, datatype]`. */
function observed(
  stated: Partial<Record<keyof typeof PROPERTY, readonly [string, string]>>,
  changed = false,
): [string, string] {
  const graph = new Graph(
    Object.entries(stated).map(([name, [value, datatype]]) => [
      DOCUMENT,
      iri(PROPERTY[name as keyof typeof PROPERTY]),
      literal(value, `${XSD}${datatype}`),
    ]),
  );
  const { time, basis } = observedIn(
    graph,
    [DOCUMENT],
    changed ? [CHANGED] : [],
    STARTED,
  );
  return [time.value, basis];
}

/** The bases of the revisions the step wrote, each once. */
async function basesWritten(done: Replayed, step: number): Promise<string[]> {
  const found: string[] = [];
  for (const path of done.steps[step]?.wrote ?? []) {
    if (!(await layout()).isRdf(path)) continue;
    const graph = await parseGraph(
      (await done.pod.read(path)) ?? new Uint8Array(),
      done.pod.iri + path,
      () => new OxigraphStore(),
    );
    for (const [, p, o] of graph.triples)
      if (p.value === `${CASCADE}observedAsOfBasis`)
        found.push(observedAsOfBasis(o.value) ?? o.value);
  }
  return [...new Set(found)];
}

/** @rule runtime/currency.feature C1 */
describe("When a source is taken to have said a revision's state · observedIn()", () => {
  describe("given an arrival whose document states several times", () => {
    const LADDER: readonly (readonly [
      string,
      Parameters<typeof observed>[0] | "changed",
    ])[] = [
      [
        "document-created",
        { created: ["2023-05-31T09:00:00-05:00", "dateTime"] },
      ],
      ["source-changed", "changed"],
      ["answered", { answered: ["2026-06-10T08:00:00Z", "dateTime"] }],
      ["gathered", { gathered: ["2026-06-10T08:30:00Z", "dateTime"] }],
      ["retrieved", { retrieved: ["2026-06-10T08:59:30Z", "dateTime"] }],
      ["received", { received: ["2026-06-11T08:00:00Z", "dateTime"] }],
    ];

    it("takes a date its source gave before a day it was asked for or gathered, those before the day the file was received, and the start of the import last", () => {
      const taken = LADDER.map((_, from) => {
        const left = LADDER.slice(from).map(([, stated]) => stated);
        return observed(
          Object.assign({}, ...left.filter((each) => each !== "changed")),
          left.includes("changed"),
        );
      });
      assert.deepEqual(
        [...taken, observed({})],
        [
          ...LADDER.map(([basis, stated]) => [
            stated === "changed" ? CHANGED.value : Object.values(stated)[0]![0],
            basis,
          ]),
          [STARTED.value, "import-started"],
        ],
      );
    });
  });

  describe("given a creation time, a period ranked at its start", () => {
    const made = (value: string, datatype: string) =>
      observed({ created: [value, datatype] })[0];

    it("ranks a year at its first instant at -12:00", () => {
      assert.equal(made("2023", "gYear"), "2023-01-01T00:00:00-12:00");
    });

    it("ranks a month at its first instant at -12:00", () => {
      assert.equal(made("2023-05", "gYearMonth"), "2023-05-01T00:00:00-12:00");
    });

    it("ranks a day at its first instant at -12:00, or in the zone it states", () => {
      assert.equal(made("2023-05-31", "date"), "2023-05-31T00:00:00-12:00");
      assert.equal(
        made("2023-05-31-05:00", "date"),
        "2023-05-31T00:00:00-05:00",
      );
    });

    it("ranks a time with no zone at that time in UTC", () => {
      assert.equal(
        made("2023-05-31T14:30:00", "dateTime"),
        "2023-05-31T14:30:00Z",
      );
    });

    it("ranks a time with a zone as written", () => {
      assert.equal(
        made("2023-05-31T14:30:00.5Z", "dateTime"),
        "2023-05-31T14:30:00.5Z",
      );
    });

    it("counts the days a clock was behind from the earliest instant it can be, at +14:00, so that a document of today is none ahead anywhere (A19)", () => {
      assert.equal(
        earliestCreation(literal("2023-05-31", `${XSD}date`))?.value,
        "2023-05-31T00:00:00+14:00",
      );
    });

    it("takes no value that is none of these: the next time there is ranks", () => {
      for (const [value, datatype] of [
        ["2023-05-31", "string"],
        ["2023-02-30", "date"],
        ["2023-05-31", "gYear"],
        ["0000-01-01", "date"],
      ] as const)
        assert.deepEqual(observed({ created: [value, datatype] }), [
          STARTED.value,
          "import-started",
        ]);
    });
  });

  describe("given the acts that are no import", () => {
    let entry: Replayed;
    let connect: Replayed;

    before(async () => {
      [entry, connect] = await Promise.all([
        replayed(
          "runtime/currency.feature",
          "an entry was observed when its session started",
        ),
        replayed(
          "runtime/arrivals.feature",
          "a connect's version holds what the server reported and the client id it was reported to",
          { importers: [appleHealthExport] },
        ),
      ]);
    });

    it("writes an entry's revision as observed when its session started, `entry-session-started`", async () => {
      assert.deepEqual(await basesWritten(entry, entry.steps.length - 1), [
        "entry-session-started",
      ]);
    });

    it("writes a connect's revision as observed when the connect started, `connect-started`", async () => {
      assert.deepEqual(await basesWritten(connect, connect.steps.length - 1), [
        "connect-started",
      ]);
    });
  });
});
