// PodApi called at a server's `/api/`, `POST /api/<operation>` with the input as JSON, typed by PodApi's own inputs and
// outputs. What the server refuses is thrown as PodApi throws it in-process, by name.
import type { HarmedFile } from "@cascade-runtime/runtime";
import { Refusal } from "@cascade-runtime/runtime/refusal";
import type { Input as In, Operation } from "./inputs.js";
import type { Output } from "./pod-api.js";

/** What a client sends each request with: `fetch` in place of the global one, and headers beside its own. */
interface RemoteOptions {
  readonly fetch?: (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => Promise<Response>;
  readonly headers?: Readonly<Record<string, string>>;
}

/** What the server refuses with a locked pod, by the name the runtime's `Unopened` carries: the screens tell it apart by `name`. */
class Unopened extends Error {
  override name = "Unopened";
  readonly outcome: string;
  declare readonly harmed?: readonly HarmedFile[];
  constructor(outcome: string, message: string, harmed: unknown) {
    super(message);
    this.outcome = outcome;
    if (Array.isArray(harmed)) this.harmed = harmed as readonly HarmedFile[];
  }
}

/** What the server answered `operation`, or what it refused: 400 a `Refusal`, 423 an `Unopened`, else an `Error`. */
async function answer<K extends Operation>(
  operation: K,
  sent: Promise<Response>,
): Promise<Output<K>> {
  const response = await sent;
  const parsed: unknown = await response.json().catch(() => undefined);
  if (response.ok) {
    if (parsed === undefined)
      throw new Error(
        `${operation}: the server answered ${response.status} with ${response.headers.get("content-type") ?? "no content type"}, not JSON`,
      );
    return parsed as Output<K>;
  }
  const body = (parsed ?? {}) as Record<string, unknown>;
  // A write that wrote nothing is 400, and its answer is what the call answers in process.
  if (response.status === 400 && body.written === false)
    return body as Output<K>;
  if (typeof body.refused === "string") {
    if (response.status === 403) throw new Error(body.refused);
    if (response.status === 423)
      throw new Unopened(String(body.unopened), body.refused, body.harmed);
    if (response.status === 400) throw new Refusal(body.refused);
  }
  throw new Error(`${operation}: the server answered ${response.status}`);
}

/** Every operation of PodApi at the server whose app is at `base`: its path is kept, its query and fragment are not. */
export function remoteApi(base: string, options: RemoteOptions = {}) {
  const root = new URL(base);
  root.search = root.hash = "";
  if (!root.pathname.endsWith("/")) root.pathname += "/";
  const send = <K extends Operation>(operation: K, json: In<K>) =>
    answer(
      operation,
      (options.fetch ?? fetch)(new URL(`api/${operation}`, root), {
        method: "POST",
        headers: { ...options.headers, "content-type": "application/json" },
        body: JSON.stringify(json),
      }),
    );
  return {
    pods: (json: In<"pods"> = {}) => send("pods", json),
    held: (json: In<"held"> = {}) => send("held", json),
    pod: (json: In<"pod">) => send("pod", json),
    trend: (json: In<"trend">) => send("trend", json),
    classes: (json: In<"classes">) => send("classes", json),
    panel: (json: In<"panel">) => send("panel", json),
    table: (json: In<"table"> = {}) => send("table", json),
    tool: (json: In<"tool">) => send("tool", json),
    makePod: (json: In<"makePod">) => send("makePod", json),
    waiting: (json: In<"waiting">) => send("waiting", json),
    waitingWords: (json: In<"waitingWords">) => send("waitingWords", json),
    confirmWords: (json: In<"confirmWords">) => send("confirmWords", json),
    unlock: (json: In<"unlock">) => send("unlock", json),
    lock: (json: In<"lock"> = {}) => send("lock", json),
    deleteAll: (json: In<"deleteAll"> = {}) => send("deleteAll", json),
    resetAll: (json: In<"resetAll"> = {}) => send("resetAll", json),
    checkTables: (json: In<"checkTables"> = {}) => send("checkTables", json),
    setWorldDate: (json: In<"setWorldDate">) => send("setWorldDate", json),
    hospitals: (json: In<"hospitals"> = {}) => send("hospitals", json),
    connect: (json: In<"connect">) => send("connect", json),
    connection: (json: In<"connection">) => send("connection", json),
    bring: (json: In<"bring">) => send("bring", json),
    entries: (json: In<"entries">) => send("entries", json),
    entry: (json: In<"entry">) => send("entry", json),
    record: (json: In<"record">) => send("record", json),
    counts: (json: In<"counts">) => send("counts", json),
    review: (json: In<"review">) => send("review", json),
    leftOut: (json: In<"leftOut">) => send("leftOut", json),
    imports: (json: In<"imports">) => send("imports", json),
    activity: (json: In<"activity">) => send("activity", json),
    audit: (json: In<"audit">) => send("audit", json),
    import: (json: In<"import">) => send("import", json),
    subjects: (json: In<"subjects">) => send("subjects", json),
    codes: (json: In<"codes">) => send("codes", json),
    agreement: (json: In<"agreement">) => send("agreement", json),
    unheldTables: (json: In<"unheldTables">) => send("unheldTables", json),
    refOf: (json: In<"refOf">) => send("refOf", json),
    refResolve: (json: In<"refResolve">) => send("refResolve", json),
    refFind: (json: In<"refFind">) => send("refFind", json),
    refCheck: (json: In<"refCheck">) => send("refCheck", json),
    enter: (json: In<"enter">) => send("enter", json),
    judge: (json: In<"judge">) => send("judge", json),
    annotate: (json: In<"annotate">) => send("annotate", json),
    retract: (json: In<"retract">) => send("retract", json),
    close: async () => undefined,
  };
}
