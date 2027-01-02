// `cascade-runtime/tools`: the tools a model reads pods by, their input schemas and their answers, over the reads a
// host gives (`PodReads`), in Node and in a page alike. Every tool here reads; none writes, moves an app or opens an encrypted
// pod. The tools that propose a write are `cascade-runtime/tools/propose`'s, which a door that can ask the person offers
// (`Door`). The reads over a folder of pods are Node's, from `cascade-runtime/tools/node`.
import { Refusal } from "@cascade-runtime/runtime/refusal";
import {
  changeTools,
  compact,
  type CompactLabChange,
  type LabChange,
} from "./changes.js";
import { checkInput, type InputSchema } from "./check.js";
import { type Row, textRow } from "./row-text.js";
import type { StoreCalls } from "@cascade-runtime/pod-store";
import { STORE_DECLARED } from "./store-tools.js";
import type {
  Answer,
  ProposalCheck,
  Model,
  Proposal,
  Written,
} from "./proposals.js";
import {
  agreementOf,
  medicationsNotChecked,
  medicationsSharingAnIngredient,
  reportsDifferingFromClinVar,
  variantsAsked,
  variantsNotChecked,
  type Agreement,
  type MedicationNotChecked,
  type MedicationsSharingAnIngredient,
  type ReportDifferingFromClinVar,
  type VariantNotChecked,
} from "./table-checks.js";
import type { About, VariantAsked, WhatClinVarSays } from "./tables/types.js";

export * from "./table-checks.js";
export type {
  Answer,
  ProposalCheck,
  Model,
  Proposal,
  Recording,
  Verdict,
  Written,
} from "./proposals.js";

// ---- Shapes. ----

/** A lab change as `find_changes` gives it: compact, with the entry of its medication kept so it can be cited. */
type CitedLabChange = CompactLabChange & {
  medication: CompactLabChange["medication"] & { entry: string };
};

/** `change` as `find_changes` gives it. */
export function citedLabChange(change: LabChange): CitedLabChange {
  const small = compact(change);
  return {
    ...small,
    medication: { ...small.medication, entry: change.medication.entry },
  };
}

/** What the tools read: the pods there are, and a change tool's answer. */
export interface PodReads {
  pods(input?: object): Promise<{ pods: readonly { name: string }[] }>;
  tool(input: {
    pod: string;
    tool: string;
    input?: object;
  }): Promise<{ value: unknown; found?: readonly LabChange[] }>;
  /** The store's reads of the pod, which every pod keeps (#1124). */
  store(input: { pod: string }): Promise<StoreCalls>;
  /** What the reference tables and the pod's verdicts against them answer for the pod; absent, or none, when the tables are off. */
  tables?(input: { pod: string }): Promise<TableLookups | undefined>;
  /**
   * What the pod would say to a write, found before the person is asked and writing nothing: why it would refuse it, and
   * what the person is shown of it, read from the pod. Absent, the tool asks without having checked, and shows what it
   * can of the proposal alone.
   */
  check?(input: { pod: string; proposal: Proposal }): Promise<ProposalCheck>;
  /**
   * Files a write the person said yes to, as `proposedTurtle` records it, naming `model` as its proposer and the pod's
   * subject as the person who said yes; absent when the host writes nothing, which a tool at ask then refuses.
   */
  write?(input: {
    pod: string;
    proposal: Proposal;
    model: Model;
  }): Promise<Written>;
}

/** What `reference_table_checks` asks of the reference tables, and of the pod against them. */
export interface TableLookups {
  /** The series the app holds, each with its kind and current version. */
  held(): Promise<
    readonly {
      readonly kind?: string;
      readonly current: { readonly iri: string };
    }[]
  >;
  about(codes: readonly string[]): Promise<ReadonlyMap<string, About>>;
  variantClassification(variant: VariantAsked): Promise<WhatClinVarSays>;
  /** `Pod.agreement()`'s rows. */
  agreement(): Promise<readonly Agreement[]>;
  /** The store's medication entries, as `medicationsSharingAnIngredient` reads them. */
  medications(): readonly Row[];
  /** The store's genetic variant entries, a row for each code each states. */
  variants(): readonly Row[];
  /** The store's variant interpretations, each with the variant entry it is about. */
  reports(): readonly Row[];
  /** The name each code has in the store's current names tables, with the version that gives it; none without a store. */
  names?(codes: readonly string[]): readonly {
    readonly code: string;
    readonly label: string;
    readonly origin: string;
  }[];
}

/** The rows of the pod's store `reference_table_checks` reads. */
export function storeRows(pod: {
  readonly store: Pick<
    StoreCalls,
    "medicationHistory" | "variants" | "variantReports"
  >;
}): Pick<TableLookups, "medications" | "variants" | "reports"> {
  const { store } = pod;
  return {
    medications: () => store.medicationHistory() as unknown as readonly Row[],
    variants: () => store.variants() as unknown as readonly Row[],
    reports: () => store.variantReports() as unknown as readonly Row[],
  };
}

/**
 * Each report with an ACMG value, against the one row its variant finds over the current version of every series
 * (`tables/agreement.rq`), from the rows the store took in, which are the ones the pod's codes find: a variant that
 * finds none, or two or more distinct rows, gets no verdict; one row gets a verdict from each version that holds it.
 */
export function storeAgreement(
  store: Pick<
    StoreCalls,
    "medicationHistory" | "variants" | "variantReports" | "variantRows"
  >,
): Agreement[] {
  const rows = storeRows({ store });
  const reports = rows.reports();
  const found = new Map(
    [...variantsAsked(rows.variants())].map(([variant, each]) => [
      variant,
      store.variantRows(each),
    ]),
  );
  const verdicts: Agreement[] = [];
  for (const { report, variant, classification } of reports.map(textRow)) {
    if (classification === undefined) continue;
    const versions = found.get(variant!) ?? [];
    const subjects = new Set(
      versions.flatMap(({ rows }) => rows.map(({ variation }) => variation)),
    );
    if (subjects.size !== 1) continue;
    for (const { version, rows } of versions) {
      const [row] = rows;
      if (row === undefined) continue;
      verdicts.push({
        report: report!,
        row: row.variation,
        origin: version,
        verdict: agreementOf(classification, row.classification),
      });
    }
  }
  return verdicts;
}

const CLINVAR_KIND =
  "https://ns.cascadeprotocol.org/cascade#VariantClassifications";
const INGREDIENTS_KIND =
  "https://ns.cascadeprotocol.org/cascade#ProductIngredients";

/**
 * One check's answer: `{ held: false }` when the app holds no series of the kind it reads, so nothing was checked and
 * nothing was read for it; else the current `versions` of the series of that kind it holds, the check's `rows`, and
 * `notChecked`, the entries it could not check and why. An entry neither in `rows` nor in `notChecked` was checked and
 * nothing found.
 */
export type Checked<T, N> =
  | { readonly held: false }
  | {
      readonly held: true;
      readonly versions: readonly string[];
      readonly rows: readonly T[];
      readonly notChecked: readonly N[];
    };

const TABLES_OFF =
  "The reference tables are off, so nothing is checked against them: cascade-mcp reads them only when started with --check-tables.";

/** `reference_table_checks`' answer: with the tables, each check as `Checked`; without them, that they are off. */
async function tableChecks(
  reads: PodReads,
  { pod }: ToolInput,
): Promise<
  | { tables: "off"; said: string }
  | {
      tables: "on";
      reportsDifferingFromClinVar: Checked<
        ReportDifferingFromClinVar,
        VariantNotChecked
      >;
      medicationsSharingAnIngredient: Checked<
        MedicationsSharingAnIngredient,
        MedicationNotChecked
      >;
    }
> {
  const lookups = await reads.tables?.({ pod: pod as string });
  if (lookups === undefined) return { tables: "off", said: TABLES_OFF };
  const held = await lookups.held();
  const versionsOf = (kind: string) =>
    held
      .filter((series) => series.kind === kind)
      .map(({ current }) => current.iri);
  const clinvar = versionsOf(CLINVAR_KIND);
  const ingredientSeries = versionsOf(INGREDIENTS_KIND);
  const [variantCheck, ingredientCheck] = await Promise.all([
    clinvar.length === 0
      ? ({ held: false } as const)
      : (async () => {
          const variants = lookups.variants();
          const reports = lookups.reports();
          const asked = variantsAsked(variants!);
          const [says, verdicts] = await Promise.all([
            Promise.all(
              [...asked].map(
                async ([variant, each]) =>
                  [variant, await lookups.variantClassification(each)] as const,
              ),
            ).then((pairs) => new Map(pairs)),
            asked.size === 0 || reports!.length === 0
              ? []
              : lookups.agreement(),
          ]);
          const rows = { variants: variants!, reports: reports! };
          return {
            held: true as const,
            versions: clinvar,
            rows: reportsDifferingFromClinVar(rows, { says, verdicts }),
            notChecked: variantsNotChecked(rows, says),
          };
        })(),
    ingredientSeries.length === 0
      ? ({ held: false } as const)
      : (async () => {
          const history = lookups.medications();
          const about = await lookups.about([
            ...new Set(history.flatMap(({ code }) => code ?? [])),
          ]);
          const ingredients = [
            ...new Set(
              [...about.values()].flatMap(
                (each) => each.ingredients?.codes ?? [],
              ),
            ),
          ].filter((code) => !about.has(code));
          const named = new Map([
            ...about,
            ...(await lookups.about(ingredients)),
          ]);
          return {
            held: true as const,
            versions: ingredientSeries,
            rows: medicationsSharingAnIngredient(history, named),
            notChecked: medicationsNotChecked(history, named),
          };
        })(),
  ]);
  return {
    tables: "on",
    reportsDifferingFromClinVar: variantCheck,
    medicationsSharingAnIngredient: ingredientCheck,
  };
}

/**
 * What a door gives the tools: `address.trend(pod, { test, medication })`, the page that draws a lab change's results,
 * where it has one; `ask(question)`, which shows the person the question and gives their answer, where it can, and
 * which a tool at `ask` calls once for each call; and `model`, the model it is serving. A door that cannot ask the
 * person gives no `ask`, and is offered no tool at `ask`.
 */
export interface Door {
  readonly address?: {
    readonly trend?: (
      pod: string,
      trend: { test: string; medication?: string },
    ) => string;
  };
  readonly ask?: (question: string) => Promise<Answer>;
  readonly model?: Model;
}

/** A tool's input, as its door checked it against the tool's schema: `pod` beside it for a tool with `ofPod`. */
export type ToolInput = Readonly<Record<string, unknown>>;

/**
 * The kinds of act, as `cascade:ModelToolActKinds` names them by their local name, that a tool may take: those whose
 * tier is `free` or `ask`. A kind at `never` is taken by no tool, so none is named here.
 */
export type ToolKind =
  | "ReadingPodsOrTables"
  | "MovingTheAppsView"
  | "WritingToAPod"
  | "MakingAPodThatIsNotEncrypted"
  | "ChangingTheAppsTablesOrSettings";

/** The tiers a tool declares: its kind's `cascade:consentTier`, by the tier's `skos:notation`. */
export type ToolTier = "free" | "ask";

/**
 * Every kind in `cascade:ModelToolActKinds`, by its local name, with its `cascade:consentTier` by the tier's
 * `skos:notation`: the five a tool may take and the four at `never`, which no tool takes, so an app can name what no
 * tool does by the kind of act. A test holds it to the vocabulary's.
 */
export const TIER_OF_KIND = {
  ReadingPodsOrTables: "free",
  MovingTheAppsView: "free",
  WritingToAPod: "ask",
  MakingAPodThatIsNotEncrypted: "ask",
  ChangingTheAppsTablesOrSettings: "ask",
  MakingUnlockingOrLockingAnEncryptedPod: "never",
  SigningInAtASource: "never",
  ImportingRecordsFromASource: "never",
  DeletingPods: "never",
} as const;

/** A tool's `tier` is read from the table, so it cannot differ from its kind's. */
const TIER_OF: Readonly<Record<ToolKind, ToolTier>> = TIER_OF_KIND;

/**
 * A tool: `kind` the one kind of act it takes and `tier` the person's consent to it, its kind's (a tool that reads is
 * at `free`, one that proposes a write at `ask`); `ofPod` when it takes the pod's name in `input.pod`, which `inputSchema` leaves out (`withPod` adds
 * it); `findings`, on `find_changes`, its answer with the lab changes and their rows beside it.
 */
export interface PodTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: InputSchema;
  readonly kind: ToolKind;
  readonly tier: ToolTier;
  readonly ofPod?: true;
  /** @throws Refusal when the input is bad, or names a pod, a medication or a test there is not. */
  run(reads: PodReads, input: ToolInput, door?: Door): Promise<unknown>;
  findings?(
    reads: PodReads,
    input: ToolInput,
    door?: Door,
  ): Promise<{ value: unknown[]; found: readonly LabChange[] }>;
}

/** `schema` with the pod's name beside its own properties: a tool of one pod as MCP and a chat take its input. */
export function withPod(schema: InputSchema): InputSchema {
  const { properties = {}, required = [] } = schema;
  return {
    ...schema,
    properties: {
      pod: {
        type: "string",
        description: "The pod's name, one of those list_pods gives.",
      },
      ...properties,
    },
    required: ["pod", ...required],
  };
}

/** The schema a tool's whole input is checked against. */
export const schemaOf = (
  tool: Pick<PodTool, "ofPod" | "inputSchema">,
): InputSchema => (tool.ofPod ? withPod(tool.inputSchema) : tool.inputSchema);

/** The test and medication codes of the trend a lab change is about, the medication's name where it has no code. */
export function trendOf({
  test,
  medication,
}: {
  readonly test: { readonly code: string; readonly notation?: string };
  readonly medication: { readonly name: string; readonly notation?: string };
}): { test: string; medication?: string } {
  const drug = medication.notation ?? medication.name;
  return {
    test: test.notation ?? test.code,
    ...(drug === "" ? {} : { medication: drug }),
  };
}

/** The change tools, as a model is told of them. */
export const CHANGE_TOOLS = changeTools({
  store: { labResults: () => [], medicationHistory: () => [] },
}).map(({ name, description, inputSchema }) => ({
  name,
  description,
  inputSchema,
}));

/** Why a host refuses a change tool it does not run, if it is none. */
export function unknownChangeTool(called: string): void {
  const names = CHANGE_TOOLS.map(({ name }) => name);
  if (!names.includes(called))
    throw new Refusal(`no tool ${called}; the tools are ${names.join(", ")}`);
}

/** A tool as declared: all but its `tier`, which `checked` gives it from its kind. */
export type DeclaredTool = Omit<PodTool, "tier">;

/** A tool that checks its whole input against its schema before it runs, at its kind's tier. */
export function checked(tool: DeclaredTool): PodTool {
  const check = (input: ToolInput) => checkInput(schemaOf(tool), input);
  return {
    ...tool,
    tier: TIER_OF[tool.kind],
    async run(reads, input, door) {
      check(input);
      return tool.run(reads, input, door);
    },
    ...(tool.findings && {
      async findings(reads, input, door) {
        check(input);
        return tool.findings!(reads, input, door);
      },
    }),
  };
}

/** `find_changes` as `run` gives it, with `found` beside `value`; with `address.trend`, each lab change carries `view`. */
async function findings(
  reads: PodReads,
  { pod, ...input }: ToolInput,
  door?: Door,
): Promise<{ value: unknown[]; found: readonly LabChange[] }> {
  const { value, found = [] } = await reads.tool({
    pod: pod as string,
    tool: "find_changes",
    input,
  });
  const trend = door?.address?.trend;
  return {
    found,
    value:
      trend === undefined
        ? (value as CitedLabChange[])
        : (value as CitedLabChange[]).map((change) =>
            // A test with no code has no page that draws it.
            change.test.code === ""
              ? change
              : { ...change, view: trend(pod as string, trendOf(change)) },
          ),
  };
}

/**
 * Every tool, each `{ name, description, inputSchema, kind, tier (its kind's), ofPod, run(reads, input, door) }`. `run` calls only
 * `reads`; with `door.address.trend`, each lab change of `find_changes` carries `view`, the address of the page that
 * draws its results.
 */
export const TOOLS: readonly PodTool[] = (
  [
    {
      name: "list_pods",
      description: "The names of the pods there are.",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      kind: "ReadingPodsOrTables",
      run: async (reads) => (await reads.pods({})).pods.map(({ name }) => name),
    },
    ...CHANGE_TOOLS.map((tool): DeclaredTool =>
      tool.name === "find_changes"
        ? {
            ...tool,
            kind: "ReadingPodsOrTables",
            ofPod: true,
            findings,
            run: async (reads, input, door) =>
              (await findings(reads, input, door)).value,
          }
        : {
            ...tool,
            kind: "ReadingPodsOrTables",
            ofPod: true,
            run: async (reads, { pod, ...input }) =>
              (
                await reads.tool({
                  pod: pod as string,
                  tool: tool.name,
                  input,
                })
              ).value,
          },
    ),
    {
      name: "reference_table_checks",
      description:
        "What the pod's records and the reference tables say together, as rows naming their entries and the table row each cites: each variant report that differs from ClinVar's classification today, and each pair of medications listed as taken in two entries whose codes share an ingredient. Listed as taken is no proof that it is taken: a medication of such a pair has `disagreements` where its records disagree or leave that open (such as `no-stop-date`, `status-not-known`, `one-stopped` or `one-not-taken`), so say it beside the pair. Each check says whether a series it reads (ClinVar, product ingredients) is held and which versions; held false means nothing was checked. With held true, notChecked lists the entries it could not check and why (a variant ClinVar has no row for or whose gene it does not cover, a medication with no code or none an ingredients row maps); an entry in neither rows nor notChecked was checked and nothing found. Without the tables (cascade-mcp started without --check-tables) it says they are off and gives no rows.",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      kind: "ReadingPodsOrTables",
      ofPod: true,
      run: tableChecks,
    },
    ...STORE_DECLARED,
  ] satisfies DeclaredTool[]
).map(checked);

/** The tools of `TOOLS` on the store's calls (#1124). */
export const STORE_TOOLS: readonly PodTool[] = TOOLS.filter(({ name }) =>
  STORE_DECLARED.some((tool) => tool.name === name),
);

/** A tool as the conformance run lists it: its name, the IRI of its kind of act and the tier it declares. */
export interface OfferedTool {
  readonly name: string;
  readonly kind: string;
  readonly tier: string;
}

/** Every tool of `TOOLS` as the conformance run lists the tools offered a model. */
export const offeredTools = (): OfferedTool[] =>
  TOOLS.map(({ name, kind, tier }) => ({
    name,
    kind: `https://ns.cascadeprotocol.org/cascade#${kind}`,
    tier,
  }));
