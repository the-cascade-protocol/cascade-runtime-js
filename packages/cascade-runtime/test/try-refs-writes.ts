// Try what epic #1279 added, on a made-up person's pod: references on a list, a citation check, a write through a session
// and the audit record it left, and what references save a model in tokens. Run it from the repository root, after
// `npm ci` and `npm run build`:
//
//   npm run try:refs-writes
//
// It works on a copy of an example pod in a short Temp folder and never changes the original: the copy of
// build/tamsin-vale/pod (`npm run build:example-pod tamsin-vale`) if that is built, else her story replayed in
// the folder, as `npm run reset` makes it. With ANTHROPIC_API_KEY set, step 5 sends the two lists, made-up lab
// results, to Anthropic's /v1/messages/count_tokens, for the model TRY_REFS_WRITES_MODEL names (claude-opus-5-5 if
// unset); with no key nothing is sent and step 5 gives an estimate. The app that writes is this package's own
// package.json, `cascade-runtime`, stored as pkg:npm/cascade-runtime@<version>.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { checkouts, findRoot } from "@cascade-runtime/runtime/node";
import { type AuditRow, openPod, type Pod } from "cascade-runtime";
import { loadSample } from "cascade-runtime/samples";
import { type PodReads, TOOLS } from "cascade-runtime/tools";

const PERSON = "tamsin-vale";
const MODEL = "claude-opus-5-5";
const COUNT_TOKENS = "https://api.anthropic.com/v1/messages/count_tokens";
/** The divisor of the estimate: a model reads about four characters of JSON in a token. */
const CHARACTERS_PER_TOKEN = 4;

/** What a run found, which the test reads. */
export interface Tried {
  /** The lab results as the new list gives them: references and default fields. */
  rows: readonly { ref?: string; name: string | null }[];
  invalid: string[];
  /** The references the check was given. */
  checked: {
    valid: string[];
    badlyWritten: string;
    naming: string;
    wrongKind: string;
  };
  annotation: string;
  audit: AuditRow | undefined;
  /** The same lab results as the model's `list_entries` gives them today, and as the new list gives them. */
  lists: { before: string; after: string };
  tokens: { model: string; before: number; after: number } | undefined;
}

export interface TryOptions {
  pod: Pod;
  say?: (line: string) => void;
  /** The environment: `ANTHROPIC_API_KEY` and `TRY_REFS_WRITES_MODEL`. */
  env?: Readonly<Record<string, string | undefined>>;
  fetch?: typeof fetch;
}

const AUDIT_TERM = "WriteAuditRecord";

/**
 * Why the vocabulary found cannot be tried on, or undefined when its pod layout files the audit record: until epic
 * #1279 merges, only the vocabulary's epic branch does.
 */
export async function lackingAuditLayout(found: {
  folder: string;
  commit?: string;
  source: string;
}): Promise<string | undefined> {
  const layout = await readFile(
    join(found.folder, "runtime", "pod-layout.ttl"),
    "utf8",
  ).catch(() => "");
  if (layout.includes(AUDIT_TERM)) return undefined;
  return `the vocabulary lacks the audit layout (no ${AUDIT_TERM} in runtime/pod-layout.ttl); it found ${found.source} ${found.folder}${found.commit === undefined ? "" : ` at ${found.commit.slice(0, 8)}`}. Check out its epic branch: git -C ../cascade-vocabulary fetch && git -C ../cascade-vocabulary checkout --detach origin/epic/1279-refs-writes`;
}

/** The tokens Anthropic counts in `text` sent as a user's message, for `model`. */
async function counted(
  text: string,
  model: string,
  key: string,
  send: typeof fetch,
): Promise<number> {
  const response = await send(COUNT_TOKENS, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: text }],
    }),
  });
  const body = (await response.json()) as {
    input_tokens?: number;
    error?: { message?: string };
  };
  if (!response.ok || body.input_tokens === undefined)
    throw new Error(
      `count_tokens answered ${response.status}: ${body.error?.message ?? "no input_tokens"}`,
    );
  return body.input_tokens;
}

export async function tryRefsWrites({
  pod,
  say = (line) => process.stdout.write(`${line}\n`),
  env = process.env,
  fetch: send = fetch,
}: TryOptions): Promise<Tried> {
  say("1. The pod's lab results, each with its reference");
  const asked = { kind: "lab-result" };
  const { items: rows } = pod.store.entries(asked);
  for (const { ref, name, date } of rows.slice(0, 8))
    say(`   ${ref}  ${date ?? ""}  ${name}`);
  if (rows.length > 8) say(`   ... and ${rows.length - 8} more`);
  const [lab] = rows;
  if (lab?.ref === undefined) throw new Error("the pod lists no lab result");

  say(
    "\n2. pod.refs.check on a mix: two references from the list and three that are not valid",
  );
  const valid = rows.slice(0, 2).map(({ ref }) => ref ?? "");
  const id = lab.ref.slice(-12);
  const bad = {
    badlyWritten: `lab-result:${id}`,
    naming: "lab-result@e:000000000000",
    wrongKind: `condition@e:${id}`,
  };
  const given = [
    valid[0] ?? "",
    bad.badlyWritten,
    ...valid.slice(1),
    bad.naming,
    bad.wrongKind,
  ];
  const { invalid } = pod.refs.check(given);
  say(`   given   ${JSON.stringify(given)}`);
  say(`   answer  ${JSON.stringify({ invalid })}`);

  say(
    "\n3. A question for a visit, about that lab result, written through a session for the pod's subject",
  );
  const session = await pod.session({ requestingPerson: pod.subject });
  const [record] = pod.store.entry(lab.ref)?.members ?? [];
  const call = {
    id: `urn:uuid:${randomUUID()}`,
    text: `Should we ask about ${lab.name} at the next visit?`,
    about: [record?.ref ?? ""],
    purpose: "question" as const,
  };
  const written = await session.write.annotate(call);
  if (!("annotation" in written))
    throw new Error(`the write was not made: ${JSON.stringify(written)}`);
  say(`   wrote   ${JSON.stringify(call)}`);
  say(`   answer  ${JSON.stringify(written)}`);

  say("\n4. The audit record that write left");
  const [audit] = pod.store.audit({ callId: call.id }).items;
  if (audit === undefined) say("   none");
  else
    say(
      `   ${audit.action} ${audit.outcome} for ${audit.requestedBy?.name} (${audit.requestedBy === null ? "no one" : (pod.refs.of(audit.requestedBy.id) ?? audit.requestedBy.id)}) by ${audit.app}, at ${audit.recorded}, wrote ${audit.entities
        .map((entity) => pod.refs.of(entity) ?? entity)
        .join(", ")}`,
    );

  say(
    "\n5. What references save a model in tokens: the same lab results, listed two ways",
  );
  const reads = { store: async () => pod.store } as unknown as PodReads;
  const listEntries = TOOLS.find(({ name }) => name === "list_entries");
  const before = JSON.stringify(
    await listEntries?.run(reads, { pod: "try", ...asked }),
  );
  const after = JSON.stringify(pod.store.entries(asked));
  say(
    `   before  the model's list_entries today, full names: ${rows.length} rows, ${before.length} characters`,
  );
  say(
    `   after   the new list, references and default fields: ${rows.length} rows, ${after.length} characters`,
  );
  for (const [word, list] of [
    ["before", before],
    ["after", after],
  ] as const)
    say(
      `   a ${word} row  ${JSON.stringify((JSON.parse(list) as { items: unknown[] }).items[0])}`,
    );
  const estimate = (text: string) =>
    Math.ceil(text.length / CHARACTERS_PER_TOKEN);
  const key = env["ANTHROPIC_API_KEY"];
  const model = env["TRY_REFS_WRITES_MODEL"] || MODEL;
  let tokens: Tried["tokens"];
  if (key) {
    try {
      say(
        `   ANTHROPIC_API_KEY is set: sending the two lists, made-up lab results, to ${COUNT_TOKENS}`,
      );
      tokens = {
        model,
        before: await counted(before, model, key, send),
        after: await counted(after, model, key, send),
      };
      say(
        `   tokens counted for ${model}: before ${tokens.before}, after ${tokens.after}`,
      );
    } catch (error) {
      say(
        `   the count failed (${error instanceof Error ? error.message : String(error)}); the estimate follows`,
      );
    }
  } else say("   ANTHROPIC_API_KEY is not set: nothing is sent anywhere");
  if (tokens === undefined)
    say(
      `   estimate, not a count: characters / ${CHARACTERS_PER_TOKEN} gives before ~${estimate(before)}, after ~${estimate(after)} tokens`,
    );
  return {
    rows,
    invalid,
    checked: { valid, ...bad },
    annotation: written.annotation,
    audit,
    lists: { before, after },
    tokens,
  };
}

/** A copy of the example pod, or her story replayed, in a folder of its own under Temp. */
async function podCopy(): Promise<{ folder: string; parent: string }> {
  const parent = await mkdtemp(join(tmpdir(), "trw-"));
  const folder = join(parent, "pod");
  const built = join(findRoot(import.meta.dirname), "build", PERSON, "pod");
  if (existsSync(built)) await cp(built, folder, { recursive: true });
  else await loadSample(PERSON, folder);
  return { folder, parent };
}

async function main(): Promise<void> {
  const { name, version } = JSON.parse(
    await readFile(new URL("../../package.json", import.meta.url), "utf8"),
  ) as { name: string; version: string };
  const components = await checkouts(findRoot(import.meta.dirname));
  const lacking = await lackingAuditLayout(
    await components.resolve(components.config.vocabulary),
  );
  if (lacking !== undefined) {
    process.stderr.write(`${lacking}\n`);
    process.exitCode = 1;
    return;
  }
  const { folder, parent } = await podCopy();
  const pod = await openPod(folder, { app: { name, version } });
  try {
    await tryRefsWrites({ pod });
  } finally {
    await pod.close();
    await rm(parent, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 200,
    });
  }
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  await main();
