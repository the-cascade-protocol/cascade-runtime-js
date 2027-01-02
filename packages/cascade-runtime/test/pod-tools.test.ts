import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { build, type Metafile } from "esbuild";
import * as oxigraph from "oxigraph";
import { type Pod, type Row, Unopened } from "cascade-runtime";
import {
  offeredTools,
  type PodReads,
  TIER_OF_KIND,
  TOOLS,
} from "cascade-runtime/tools";
import {
  findRoot,
  readConfig,
  resolveVocabulary,
} from "@cascade-runtime/runtime/node";
import { podReads } from "cascade-runtime/tools/node";

const RXNORM = "https://ns.cascadeprotocol.org/codes/rxnorm/";
const LOINC = "http://loinc.org/";

const MEDICATIONS: Row[] = [
  {
    medication: "Drug 111",
    code: `${RXNORM}111`,
    started: "2024-03-04",
    entry: "urn:cascade:entry-medication",
  },
];
const LABS: Row[] = [
  ["2024-01-01", "160"],
  ["2024-02-01", "158"],
  ["2024-03-01", "165"],
  ["2024-04-01", "100"],
  ["2024-05-01", "98"],
  ["2024-06-01", "96"],
].map(([day, value], n) => ({
  taken: `${day}T16:00:00Z`,
  test: "Test A",
  code: `${LOINC}A`,
  value: value!,
  unit: "mg/dL",
  entry: `urn:cascade:entry-lab-${n}`,
}));

/** What each tool is given, and the function of its host it calls. A tool added to `TOOLS` needs a row. */
const RUNS: Record<string, [Record<string, unknown>, string]> = {
  list_pods: [{}, "pods"],
  find_changes: [{ pod: "p" }, "tool"],
  finding_rows: [{ pod: "p", key: "k" }, "tool"],
  lab_series: [{ pod: "p", test: "t" }, "tool"],
  timeline: [{ pod: "p" }, "tool"],
  list_entries: [{ pod: "p" }, "store"],
  get_entry: [{ pod: "p", entry: "e" }, "store"],
  get_record: [{ pod: "p", record: "r" }, "store"],
  counts: [{ pod: "p" }, "store"],
  review: [{ pod: "p" }, "store"],
  left_out: [{ pod: "p" }, "store"],
  list_imports: [{ pod: "p" }, "store"],
  list_activity: [{ pod: "p" }, "store"],
  get_import: [{ pod: "p", import: "i" }, "store"],
  list_subjects: [{ pod: "p" }, "store"],
  reference_table_checks: [{ pod: "p" }, "tables"],
};

const toolNamed = (name: string) => TOOLS.find((tool) => tool.name === name)!;

/** The error a refused call is: a `Refusal` whose message says what the regular expression matches. */
const refusal = (why: RegExp) => (error: Error) =>
  error.name === "Refusal" && why.test(error.message);

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const CLINVAR = "https://identifiers.org/clinvar:";
const ENTRY = "urn:cascade:entry-";
const VARIANT = `${ENTRY}variant`;
const REPORTED = `${ENTRY}report-2019`;
const UNCOVERED = `${ENTRY}variant-uncovered`;
const REPORT_ONLY = `${ENTRY}variant-report-only`;
const RECLASSIFIED = {
  "pod/My genetic variants": [
    { variant: VARIANT, gene: "MLH1", hgvs: "NM_000249.4:c.2042C>T" },
    { variant: UNCOVERED, gene: "BRCA1", hgvs: "NM_007294.4:c.68_69del" },
  ],
  "pod/What each report says of a variant": [
    {
      report: `${ENTRY}report-2024`,
      variant: VARIANT,
      classification: `${CASCADE}Pathogenic`,
      issued: "2024-01-10",
    },
    {
      report: REPORTED,
      variant: VARIANT,
      classification: `${CASCADE}Benign`,
      effective: "2019-05-02",
    },
    { report: `${ENTRY}report-of-a-variant-only`, variant: REPORT_ONLY },
  ] as Row[],
};
const ACTIVE = `${CASCADE}MedicationActive`;
const CO_INGREDIENT = {
  "pod/My medication history": [
    {
      entry: `${ENTRY}a`,
      medication: "Drug 1001",
      code: `${RXNORM}1001`,
      lifecycle: ACTIVE,
      listedAsTaken: true,
    },
    {
      entry: `${ENTRY}b`,
      medication: "Drug 1002",
      code: `${RXNORM}1002`,
      // Its source gave no stop date: it reads unknown, and is among what is taken now.
      lifecycle: `${CASCADE}MedicationUnknown`,
      listedAsTaken: true,
      disagreements: ["no-stop-date"],
    },
    {
      // It reads active beside a record that stopped it, and the person said that they stopped taking it.
      entry: `${ENTRY}said-stopped`,
      medication: "Drug 1003",
      code: `${RXNORM}1003`,
      lifecycle: ACTIVE,
    },
    {
      entry: `${ENTRY}stopped`,
      medication: "Drug 1003",
      code: `${RXNORM}1003`,
      lifecycle: `${CASCADE}MedicationStopped`,
    },
    {
      entry: `${ENTRY}same-code`,
      medication: "Drug 1002",
      code: `${RXNORM}1002`,
      lifecycle: ACTIVE,
      listedAsTaken: true,
    },
    {
      entry: `${ENTRY}a`,
      medication: "Drug 1004",
      code: `${RXNORM}1004`,
      lifecycle: ACTIVE,
      listedAsTaken: true,
    },
    {
      entry: `${ENTRY}paused`,
      medication: "Drug 1003",
      code: `${RXNORM}1003`,
      lifecycle: `${CASCADE}MedicationPaused`,
    },
    {
      entry: `${ENTRY}no-code`,
      medication: "Pain relief",
      lifecycle: ACTIVE,
      listedAsTaken: true,
    },
    {
      entry: `${ENTRY}unmapped`,
      medication: "Drug 1005",
      code: `${RXNORM}1005`,
      lifecycle: ACTIVE,
      listedAsTaken: true,
    },
  ],
};
const INGREDIENTS = "urn:test:ingredients-v1";
const NAMES = "urn:test:names-v1";
const CLINVAR_VERSION = "urn:test:clinvar-v2026";
const ABOUT = new Map<string, unknown>([
  ...["1001", "1002", "1003", "1004"].map(
    (code) =>
      [
        `${RXNORM}${code}`,
        {
          notation: code,
          ingredients: { codes: [`${RXNORM}9001`], origin: INGREDIENTS },
        },
      ] as const,
  ),
  [
    `${RXNORM}9001`,
    {
      notation: "9001",
      name: { label: "ingredient a", altLabels: [], origin: NAMES },
    },
  ],
]);
const ROW = {
  variation: `${CLINVAR}90011`,
  classification: [{ iri: `${CASCADE}Pathogenic`, label: "Pathogenic" }],
};

/** A ClinVar series and a product ingredients series, each with its current version. */
const HELD = [
  {
    iri: "urn:test:clinvar",
    kind: `${CASCADE}VariantClassifications`,
    current: { iri: CLINVAR_VERSION },
  },
  {
    iri: "urn:test:ingredients",
    kind: `${CASCADE}ProductIngredients`,
    current: { iri: INGREDIENTS },
  },
];

/**
 * The host over one pod with a reclassified variant and co-ingredient medications, the tables read only when `tables`,
 * holding the series `held`; `read` names each function of the tables that is called.
 */
function tableReads(tables: boolean, read: string[] = [], held = HELD) {
  const pod = {
    store: (() => {
      const rows = (question: string) => () =>
        (
          ({ ...RECLASSIFIED, ...CO_INGREDIENT }) as Record<
            string,
            readonly unknown[]
          >
        )[question] ?? [];
      return {
        medicationHistory: rows("pod/My medication history"),
        variants: rows("pod/My genetic variants"),
        variantReports: rows("pod/What each report says of a variant"),
      };
    })(),
    agreement: async () => {
      read.push("agreement");
      return [
        {
          report: REPORTED,
          row: ROW.variation,
          origin: CLINVAR_VERSION,
          verdict: "differs",
        },
        {
          report: `${ENTRY}report-2024`,
          row: ROW.variation,
          origin: CLINVAR_VERSION,
          verdict: "agrees",
        },
      ];
    },
    close: async () => undefined,
  } as unknown as Pod;
  return podReads(
    {
      names: async () => ["p"],
      open: async () => pod,
      tables: async () => {
        read.push("tables");
        return {
          held: async () => held,
          about: async (codes: readonly string[]) => {
            read.push("about");
            return new Map(
              codes.flatMap((code) =>
                ABOUT.has(code) ? [[code, ABOUT.get(code)]] : [],
              ),
            );
          },
          variantClassification: async ({ gene }: { gene?: string }) => {
            read.push("variantClassification");
            return gene === "MLH1"
              ? {
                  found: "rows",
                  series: "urn:test:clinvar",
                  version: CLINVAR_VERSION,
                  rows: [ROW],
                }
              : {
                  found: "not covered",
                  series: "urn:test:clinvar",
                  version: CLINVAR_VERSION,
                  genes: ["MLH1"],
                };
          },
        } as never;
      },
    },
    { tables },
  );
}

const checks = toolNamed("reference_table_checks");

/** What `reference_table_checks` returns with the tables on, as far as these leaves read it. */
interface TableChecks {
  readonly tables: string;
  readonly reportsDifferingFromClinVar: {
    readonly held: boolean;
    readonly versions: readonly string[];
    readonly rows: readonly unknown[];
    readonly notChecked: readonly unknown[];
  };
  readonly medicationsSharingAnIngredient: {
    readonly held: boolean;
    readonly versions: readonly string[];
    readonly rows: readonly {
      readonly entries: readonly { readonly entry: string }[];
    }[];
    readonly notChecked: readonly unknown[];
  };
}

/**
 * `TOOLS` are the tools an app offers a model for reading a person's pods: each has a name, a description, a JSON
 * Schema for its input and a `run`. A tool reaches the pods only through the functions its host gives it (`PodReads`),
 * so one set of tools serves Node and a web page, and its rows name their view entries, which is what a reply cites.
 */
describe("pod-tools.test.ts", () => {
  describe("Tools a model reads a pod with · TOOLS", () => {
    describe("TOOLS", () => {
      it("lists the store's reads beside `list_pods`, the change tools and `reference_table_checks`", () => {
        assert.deepEqual(TOOLS.map(({ name }) => name).sort(), [
          "counts",
          "find_changes",
          "finding_rows",
          "get_entry",
          "get_import",
          "get_record",
          "lab_series",
          "left_out",
          "list_activity",
          "list_entries",
          "list_imports",
          "list_pods",
          "list_subjects",
          "reference_table_checks",
          "review",
          "timeline",
        ]);
      });

      it("declares for each tool the kind `ReadingPodsOrTables` at the tier `free`, as `offeredTools()` lists it", () => {
        assert.deepEqual(
          offeredTools(),
          TOOLS.map(({ name }) => ({
            name,
            kind: "https://ns.cascadeprotocol.org/cascade#ReadingPodsOrTables",
            tier: "free",
          })),
        );
      });

      it("exports for each of the vocabulary's kinds of act, and for no other, the notation of the tier it has there", async () => {
        const root = findRoot(dirname(fileURLToPath(import.meta.url)));
        const { folder } = await resolveVocabulary(
          root,
          await readConfig(root),
        );
        const triples = oxigraph.parse(
          await readFile(join(folder, "ontologies", "cascade.ttl"), "utf8"),
          { format: "text/turtle", base_iri: "urn:vocabulary:" },
        );
        const objects = (predicate: string, subject?: string) =>
          triples
            .filter(
              (it) =>
                it.predicate.value === predicate &&
                (subject === undefined || it.subject.value === subject),
            )
            .map((it) => [it.subject.value, it.object.value] as const);
        const notation = new Map(
          objects("http://www.w3.org/2004/02/skos/core#notation"),
        );
        const inScheme = objects("http://www.w3.org/2004/02/skos/core#inScheme")
          .filter(([, scheme]) => scheme === `${CASCADE}ModelToolActKinds`)
          .map(([kind]) => kind);
        assert.deepEqual(
          Object.fromEntries(
            inScheme
              .map((kind) => [
                kind.slice(CASCADE.length),
                notation.get(objects(`${CASCADE}consentTier`, kind)[0]![1]),
              ])
              .sort(),
          ),
          Object.fromEntries(Object.entries(TIER_OF_KIND).sort()),
        );
      });

      it("calls exactly one function of the host's `PodReads` for each tool", async () => {
        assert.deepEqual(
          Object.keys(RUNS).sort(),
          TOOLS.map(({ name }) => name).sort(),
        );
        for (const tool of TOOLS) {
          const [input, read] = RUNS[tool.name]!;
          const called: string[] = [];
          const recording = new Proxy(
            {},
            {
              get: (_, op: string) => async () => {
                called.push(op);
                if (op === "tables") return undefined;
                if (op === "store")
                  return new Proxy(
                    {},
                    {
                      get: (_, name) =>
                        name === "then"
                          ? undefined
                          : () => ({ value: [], members: [], adapterGaps: [] }),
                    },
                  );
                return op === "pods" ? { pods: [] } : { value: [] };
              },
            },
          ) as PodReads;
          await tool.run(recording, input);
          assert.deepEqual(called, [read], tool.name);
        }
      });
    });

    describe("given `find_changes`, `lab_series` or `timeline`", () => {
      it("gives a finding the address of its trend, but for a test with no code, which no trend draws", async () => {
        const [lab] = LABS;
        const change = (code: string) => ({
          key: code,
          test: { code },
          medication: { name: "Drug", entry: lab!.entry },
        });
        const reads = {
          tool: async () => ({ value: [change("A"), change("")] }),
        } as unknown as PodReads;
        const found = (await toolNamed("find_changes").run(
          reads,
          { pod: "p" },
          {
            address: {
              trend: (pod: string, { test }: { test: string }) =>
                `/${pod}/${test}`,
            },
          } as never,
        )) as { view?: string }[];
        assert.deepEqual(
          found.map(({ view }) => view),
          ["/p/A", undefined],
        );
      });

      it("returns the `entry` of each medication and each result, the view entry a reply cites", async () => {
        const pod = {
          store: {
            labResults: () => LABS,
            medicationHistory: () => MEDICATIONS,
          },
          close: async () => undefined,
        } as unknown as Pod;
        const reads = podReads({
          names: async () => ["p"],
          open: async () => pod,
        });
        try {
          const run = (name: string, input: Record<string, unknown>) =>
            toolNamed(name).run(reads, { pod: "p", ...input });
          const [change] = (await run("find_changes", {})) as {
            medication: { entry: string };
          }[];
          assert.equal(
            change!.medication.entry,
            "urn:cascade:entry-medication",
            "find_changes",
          );
          const { results } = (await run("lab_series", { test: "A" })) as {
            results: { entry: string }[];
          };
          assert.deepEqual(
            results.map(({ entry }) => entry),
            LABS.map(({ entry }) => entry),
            "lab_series",
          );
          const [medication] = (await run("timeline", {})) as {
            entry: string;
          }[];
          assert.equal(
            medication!.entry,
            "urn:cascade:entry-medication",
            "timeline",
          );
        } finally {
          await reads.close();
        }
      });
    });
  });

  /**
   * `podReads(host)`, from `cascade-runtime/tools/node`, gives the tools their `PodReads` over the pods a host names,
   * such as the folders `podsIn(folder)` finds. It opens each pod once and keeps it open until `close()`, so a model's many
   * calls do not each pay for an opening.
   */
  describe("Reading a folder of pods for the tools · podReads()", () => {
    it("opens a pod once for calls that arrive together", async () => {
      let opens = 0;
      const reads = podReads({
        names: async () => ["p"],
        open: async () => {
          opens += 1;
          return {
            store: {
              counts: () => ({}),
              review: () => [],
              medicationHistory: () => [],
              labResults: () => [],
            },
            close: async () => undefined,
          } as never;
        },
      });
      const run = (name: string, input: Record<string, unknown>) =>
        toolNamed(name).run(reads, { pod: "p", ...input });
      await Promise.all([
        run("counts", {}),
        run("review", {}),
        run("timeline", {}),
      ]);
      await reads.close();
      assert.equal(opens, 1);
    });

    it("closes each pod it opened when `close()` is called", async () => {
      let closes = 0;
      const reads = podReads({
        names: async () => ["p"],
        open: async () =>
          ({
            store: {},
            close: async () => {
              closes += 1;
            },
          }) as never,
      });
      await reads.store!({ pod: "p" });
      assert.equal(closes, 0, "before close()");
      await reads.close();
      assert.equal(closes, 1, "after close()");
    });

    it("forgets that a pod failed to open, so the next call opens it again", async () => {
      let opens = 0;
      const reads = podReads({
        names: async () => ["p"],
        open: async () => {
          opens += 1;
          if (opens === 1) throw new Error("the disk was busy");
          return {
            store: LABS,
            close: async () => undefined,
          } as never;
        },
      });
      const asking = () => reads.store!({ pod: "p" });
      try {
        await assert.rejects(asking(), /the disk was busy/);
        assert.equal(await asking(), LABS);
        assert.equal(opens, 2);
      } finally {
        await reads.close();
      }
    });

    it("throws `Refusal`, listing the pods there are, for a name the host does not have", async () => {
      const reads = podReads({
        names: async () => ["p"],
        open: async () => ({ close: async () => undefined }) as never,
      });
      await assert.rejects(
        reads.store!({ pod: "q" }),
        refusal(/there is no pod q; the pods are p/),
      );
    });

    it("throws `Refusal` for an encrypted pod, which the tools never open", async () => {
      const reads = podReads({
        names: async () => ["p"],
        open: async () => {
          throw new Unopened("secret needed", "this pod is encrypted");
        },
      });
      await assert.rejects(
        reads.store!({ pod: "p" }),
        refusal(/p is encrypted/),
      );
    });
  });

  /**
   * `reference_table_checks` returns what a pod's records and the reference tables say together that no question returns:
   * each variant report that differs from ClinVar's classification today, and each pair of medications listed as taken whose codes
   * share an ingredient. It reads the tables only when the host turns them on, and it lists what it could not check, so an
   * empty list is never read as nothing found.
   * @rule runtime/lifecycle.feature L1
   */
  describe("Checking a pod against the reference tables · reference_table_checks tool", () => {
    describe("with the tables on, holding a ClinVar series and a product ingredients series", () => {
      let reads: ReturnType<typeof tableReads>;
      let answer: TableChecks;
      const differing = () => answer.reportsDifferingFromClinVar;
      const sharing = () => answer.medicationsSharingAnIngredient;
      const pairs = () =>
        sharing().rows.map(({ entries }) => entries.map(({ entry }) => entry));

      before(async () => {
        reads = tableReads(true);
        answer = (await checks.run(reads, { pod: "p" })) as TableChecks;
      });
      after(async () => reads?.close());

      it("returns each report that differs from ClinVar's classification today, with the variant's view entry, the report, its dates and classification, and the ClinVar row", () => {
        assert.deepEqual(differing().rows, [
          {
            entry: VARIANT,
            report: REPORTED,
            effective: "2019-05-02",
            classification: `${CASCADE}Benign`,
            clinvar: {
              series: "urn:test:clinvar",
              version: CLINVAR_VERSION,
              variation: ROW.variation,
              classification: ROW.classification,
            },
          },
        ]);
      });

      it("returns in `notChecked` each variant it could not check, and why: `not covered`, `not asked`", () => {
        assert.deepEqual(differing().notChecked, [
          { entry: UNCOVERED, reason: "not covered", genes: ["MLH1"] },
          { entry: REPORT_ONLY, reason: "not asked" },
        ]);
      });

      it("returns each pair of medications listed as taken in two view entries whose codes share an ingredient, with both view entries, their codes, what their records disagree on and the ingredient", () => {
        const ingredient = {
          code: `${RXNORM}9001`,
          label: "ingredient a",
          origin: NAMES,
        };
        assert.equal(sharing().rows.length, 2);
        assert.deepEqual(
          sharing().rows[0],
          {
            entries: [
              {
                entry: `${ENTRY}a`,
                code: `${RXNORM}1001`,
                origin: INGREDIENTS,
              },
              {
                entry: `${ENTRY}b`,
                code: `${RXNORM}1002`,
                origin: INGREDIENTS,
                disagreements: ["no-stop-date"],
              },
            ],
            ingredient,
          },
          "a and b",
        );
        assert.deepEqual(
          sharing().rows[1],
          {
            entries: [
              {
                entry: `${ENTRY}a`,
                code: `${RXNORM}1001`,
                origin: INGREDIENTS,
              },
              {
                entry: `${ENTRY}same-code`,
                code: `${RXNORM}1002`,
                origin: INGREDIENTS,
              },
            ],
            ingredient,
          },
          "a and same-code",
        );
      });

      it("returns no pair for a stopped or a paused medication, for two view entries that show one code, or for two codes of one view entry", () => {
        const named = pairs().flat();
        assert.ok(!named.includes(`${ENTRY}stopped`), "a stopped medication");
        assert.ok(!named.includes(`${ENTRY}paused`), "a paused medication");
        assert.ok(
          !pairs().some(
            (pair) =>
              pair.includes(`${ENTRY}b`) && pair.includes(`${ENTRY}same-code`),
          ),
          "two view entries that show one code",
        );
        assert.deepEqual(
          pairs().map((pair) => pair.filter((it) => it === `${ENTRY}a`).length),
          [1, 1],
          "two codes of one view entry, a, are never a pair",
        );
      });

      it("returns in `notChecked` each medication listed as taken it could not check, and why: `no code`, `no ingredients row`", () => {
        assert.deepEqual(sharing().notChecked, [
          { entry: `${ENTRY}no-code`, reason: "no code" },
          {
            entry: `${ENTRY}unmapped`,
            code: `${RXNORM}1005`,
            reason: "no ingredients row",
          },
        ]);
      });

      it("returns in `versions` the version of each series it read", () => {
        assert.deepEqual(differing().versions, [CLINVAR_VERSION], "ClinVar");
        assert.deepEqual(
          sharing().versions,
          [INGREDIENTS],
          "the product ingredients",
        );
      });
    });

    describe("with the tables on, holding neither series", () => {
      it("returns `held: false` for each check, and no rows", async () => {
        const reads = tableReads(true, [], []);
        try {
          const answer = (await checks.run(reads, { pod: "p" })) as Record<
            string,
            unknown
          >;
          assert.deepEqual(answer, {
            tables: "on",
            reportsDifferingFromClinVar: { held: false },
            medicationsSharingAnIngredient: { held: false },
          });
        } finally {
          await reads.close();
        }
      });

      it("asks the tables nothing further", async () => {
        const read: string[] = [];
        const reads = tableReads(true, read, []);
        try {
          await checks.run(reads, { pod: "p" });
          assert.deepEqual(read, ["tables"]);
        } finally {
          await reads.close();
        }
      });
    });

    describe("with the tables off", () => {
      it('returns `tables: "off"`, a sentence saying so in `said`, and no rows', async () => {
        const reads = tableReads(false);
        try {
          const answer = (await checks.run(reads, { pod: "p" })) as Record<
            string,
            unknown
          >;
          assert.equal(answer.tables, "off");
          assert.match(String(answer.said), /tables are off/);
          assert.deepEqual(Object.keys(answer).sort(), ["said", "tables"]);
        } finally {
          await reads.close();
        }
      });

      it("reads no table", async () => {
        const read: string[] = [];
        const reads = tableReads(false, read);
        try {
          await checks.run(reads, { pod: "p" });
          assert.deepEqual(read, []);
        } finally {
          await reads.close();
        }
      });
    });
  });

  describe("cascade-runtime/check, cascade-runtime/terms and cascade-runtime/tools in a browser bundle", () => {
    let bundle: { errors: unknown[]; metafile: Metafile };

    before(async () => {
      bundle = await build({
        entryPoints: ["check", "terms", "tools"].map((entry) =>
          fileURLToPath(import.meta.resolve(`cascade-runtime/${entry}`)),
        ),
        bundle: true,
        platform: "browser",
        format: "esm",
        write: false,
        outdir: "out",
        metafile: true,
        logLevel: "silent",
      });
    });

    it("reaches no pod.js, Oxigraph module or .wasm from any of them, so a page that imports one takes in neither the Pod, its store nor its wasm", () => {
      const reaches = /(^|\/)pod\.js$|(^|\/)oxigraph\/|\.wasm$/;
      assert.deepEqual(
        Object.values(bundle.metafile.outputs).flatMap(
          ({ entryPoint, inputs }) =>
            Object.keys(inputs)
              .filter((it) => reaches.test(it))
              .map((it) => `${entryPoint} reaches ${it}`),
        ),
        [],
      );
    });

    it("bundles for a browser with no error", () => {
      assert.deepEqual(bundle.errors, []);
    });
  });
});
