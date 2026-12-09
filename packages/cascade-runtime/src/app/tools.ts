// The one list of tools a model reaches the app by, over PodApi alone: the browser target's WebMCP, and the chat
// (`server/chat.ts`) and the MCP server (`mcp-server.ts`) when they are added, each offer those their door may. A tool
// takes one `kind` of act, and its `tier`, the person's consent, is the protocol's for that kind (`TIER_OF_KIND`): `free`
// reads or moves the app, `ask` writes once the person has said yes. The kinds at `never` are `NEVER`'s, which no tool takes.
import { Refusal } from "@cascade-runtime/runtime";
import type { LabChange } from "../changes.js";
import type { InputSchema } from "../check.js";
import {
  type PodReads,
  type PodTool,
  TIER_OF_KIND,
  type ToolInput,
  TOOLS as RUNTIME_TOOLS,
  type ToolKind,
  type ToolTier,
} from "../pod-tools.js";
import { POD_TOOLS, type PodApi } from "./pod-api.js";
import { PAGE_TOOLS, type PageDoor, type PageTool } from "./page-tools.js";

/** What a door gives the tools: the builders of its own addresses it has, and `open`, where it moves its app. */
export interface Door {
  readonly address?: Partial<PageDoor["address"]>;
  open?(address: string): Promise<void>;
}

/** A tool of the list. */
export interface Tool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: InputSchema;
  readonly kind: ToolKind;
  readonly tier: ToolTier;
  readonly ofPod?: true;
  readonly opens?: true;
  run(api: PodApi, input: ToolInput, door: Door): Promise<unknown>;
  findings?(
    api: PodApi,
    input: ToolInput,
    door?: Door,
  ): Promise<{ value: unknown[]; found: LabChange[] }>;
}

/**
 * The PodApi operations no tool calls, whatever the person says, each with the `kind` of act it is, a kind the protocol
 * puts at `never`; `with` names the input that makes a call one of them, where only some calls are.
 */
export const NEVER: readonly {
  readonly op: keyof PodApi;
  readonly kind: Exclude<keyof typeof TIER_OF_KIND, ToolKind>;
  readonly with?: string;
  readonly why: string;
}[] = [
  {
    op: "makePod",
    kind: "MakingUnlockingOrLockingAnEncryptedPod",
    with: "encrypt",
    why: "an encrypted pod's six words are the person's alone",
  },
  {
    op: "waiting",
    kind: "MakingUnlockingOrLockingAnEncryptedPod",
    why: "an encrypted pod's making is the person's to finish",
  },
  {
    op: "waitingWords",
    kind: "MakingUnlockingOrLockingAnEncryptedPod",
    why: "the six words are the person's alone",
  },
  {
    op: "confirmWords",
    kind: "MakingUnlockingOrLockingAnEncryptedPod",
    why: "the six words and the password are the person's",
  },
  {
    op: "unlock",
    kind: "MakingUnlockingOrLockingAnEncryptedPod",
    why: "the six words are the person's alone",
  },
  {
    op: "lock",
    kind: "MakingUnlockingOrLockingAnEncryptedPod",
    why: "it ends the person's opening of their pods, and is theirs to do",
  },
  {
    op: "connect",
    kind: "SigningInAtASource",
    why: "the sign-in at a hospital is the person's",
  },
  {
    op: "bring",
    kind: "ImportingRecordsFromASource",
    why: "it imports what the person has not said is theirs; they bring a record in from its box",
  },
  { op: "deleteAll", kind: "DeletingPods", why: "it removes every pod" },
  { op: "resetAll", kind: "DeletingPods", why: "it removes every pod" },
];

/** PodApi as the runtime's tools read it: its operations, the store's calls, and the lookups `reference_table_checks` asks of the tables. */
const readsOf = (api: PodApi): PodReads => ({
  pods: (input) => api.pods(input),
  ask: (input) => api.ask(input) as ReturnType<PodReads["ask"]>,
  tool: (input) => api.tool(input as Parameters<PodApi["tool"]>[0]),
  tables: (input) => api.tables(input),
  store: ({ pod }) =>
    Promise.resolve({
      entries: (options) => api.entries({ ...options, pod }),
      entry: (entry) => api.entry({ pod, entry }),
      record: (record, options) =>
        api.record({ pod, record, history: options?.history === true }),
      counts: () => api.counts({ pod }),
      review: () => api.review({ pod }),
      imports: (options) => api.imports({ ...options, pod }),
      import: (id) => api.import({ pod, import: id }),
      subject: () => api.subject({ pod }),
    }),
});

/** A tool of the runtime's list, which reads over `PodApi`. */
const reading = ({ run, findings, ...tool }: PodTool): Tool => ({
  ...tool,
  run: (api, input, door) => run(readsOf(api), input, door),
  ...(findings !== undefined && {
    findings: async (api, input, door) => {
      const { value, found } = await findings(readsOf(api), input, door);
      return { value, found: [...found] };
    },
  }),
});

/** `worth_a_look`, the kit's own: what the page lists under Worth a look, read through PodApi's `tool`. */
const OWN: Tool[] = POD_TOOLS.map(({ name, description, inputSchema }) => ({
  name,
  description,
  inputSchema,
  kind: "ReadingPodsOrTables",
  tier: TIER_OF_KIND.ReadingPodsOrTables,
  ofPod: true,
  run: async (api, { pod, ...input }) =>
    (await api.tool({ pod: pod as string, tool: name, input })).value,
}));

/** A tool of `PAGE_TOOLS`, which refuses by an error's name, refusing with the runtime's `Refusal` as every door here tells one. */
const refusing = (tool: PageTool): Tool => ({
  ...tool,
  inputSchema: tool.inputSchema as InputSchema,
  async run(api, input, door) {
    try {
      return await tool.run(
        api,
        input as Parameters<PageTool["run"]>[1],
        door as PageDoor,
      );
    } catch (error) {
      if (
        error instanceof Error &&
        error.name === "Refusal" &&
        !(error instanceof Refusal)
      )
        throw new Refusal(error.message);
      throw error;
    }
  },
});

/**
 * Every tool, each `{ name, description, inputSchema, tier, run(api, input, door) }`. `run` calls only `api`, PodApi's
 * operations; `door` is what the door gives: `address`, the builders of its own addresses (`pod(name)`,
 * `trend(name, { test, medication })`, `entry(name, entry)`), and `open(address)`, which moves its app there. A tool
 * with `ofPod` takes the pod's name in `input.pod`, which `inputSchema` leaves out (`withPod` adds it); one with `opens`
 * moves the app.
 */
export const TOOLS: readonly Tool[] = [
  ...RUNTIME_TOOLS.map(reading),
  ...OWN,
  ...PAGE_TOOLS.map(refusing),
];
