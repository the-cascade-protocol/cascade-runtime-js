// A stand-in for `cascade-mcp` that offers only the tools main's server registers (`toolsFor` in cascade-runtime), each
// with its real input schema, so a call to any other name, or with input its schema refuses, comes back an error. The
// answers are made up: a pod of two pages of entries, `--pods` is ignored. A list holds two entries a page.
import { fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { schemaOf } from "cascade-runtime/tools";
import { toolsFor } from "cascade-runtime/tools/propose";

const iri = (id) => `pod://p#${id}`;
const ENTRIES = [
  ["M1", "medication", "current", "active", "2020-01-01", null],
  [
    "M2",
    "medication",
    "stopped last year",
    "stopped",
    "2020-01-01",
    "2025-06-01",
  ],
  [
    "M3",
    "medication",
    "stopped long ago",
    "stopped",
    "2020-01-01",
    "2024-04-15",
  ],
  ["C1", "condition", "a condition", "active", "2019-05-01", null],
  ["L1", "lab-result", "A1c", null, "2026-02-16T16:00:00Z", null],
  ["L2", "lab-result", "A1c", null, "2025-01-10T16:00:00Z", null],
  ["L3", "lab-result", "Potassium", null, "2025-03-01T16:00:00Z", null],
  ["L4", "lab-result", "Sodium", null, "2023-03-01T16:00:00Z", null],
  ["P1", "procedure", "a procedure", null, "2018-01-01", null],
].map(([id, kind, name, status, date, ended]) => ({
  id: iri(id),
  kind,
  name,
  status,
  criticality: null,
  date,
  sources: 1,
  codes: [],
  ended,
}));

const PAGE = 2;
const answers = {
  counts: () => ({ kinds: [{ kind: "medication", entries: 3 }] }),
  list_subjects: () => ({ subjects: [{ id: iri("S1"), name: "A Person" }] }),
  list_entries: ({ kind, sort, order, cursor }) => {
    const held = ENTRIES.filter((it) => kind === undefined || it.kind === kind);
    const sorted =
      sort === "date"
        ? [...held].sort((a, b) => a.date.localeCompare(b.date))
        : held;
    const ordered = order === "desc" ? sorted.reverse() : sorted;
    const at = cursor === undefined ? 0 : Number(cursor);
    const items = ordered
      .slice(at, at + PAGE)
      .map(({ ended: _, ...listed }) => listed);
    return at + PAGE < ordered.length
      ? { items, next: String(at + PAGE) }
      : { items };
  },
  get_entry: ({ entry }) => {
    const held = ENTRIES.find((it) => it.id === entry);
    if (held === undefined) throw new Error(`the pod holds no entry ${entry}`);
    const { ended, ...listed } = held;
    return {
      ...listed,
      members: [{ record: `record:${held.name}`, lead: true }],
      fields:
        ended === null
          ? []
          : [
              {
                entry,
                field:
                  "https://ns.cascadeprotocol.org/cascade#medicationUseEndDate",
                value: ended,
                lead: true,
              },
            ],
    };
  },
};

serveStdio(() => {
  const server = new McpServer({ name: "stub-mcp", version: "0.0.0" });
  for (const tool of toolsFor({ canAsk: false })) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: fromJsonSchema(schemaOf(tool)),
      },
      ({ pod: _, ...input }) => {
        try {
          const answer = answers[tool.name];
          if (answer === undefined)
            throw new Error(`${tool.name} is not stubbed`);
          return {
            content: [{ type: "text", text: JSON.stringify(answer(input)) }],
          };
        } catch (error) {
          return {
            content: [{ type: "text", text: error.message }],
            isError: true,
          };
        }
      },
    );
  }
  return server;
});
