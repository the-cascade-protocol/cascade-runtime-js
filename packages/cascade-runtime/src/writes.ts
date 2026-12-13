// The JSON writes of a session (the vocabulary's runtime/writes.feature, D1-D6): `judge`, `annotate` and `retract`, on the
// envelope every JSON write shares. A body is one JSON object with an `id` the app mints; a call answers the references
// of what it wrote, or writes nothing and says why, `invalid` for references that are not valid and `refused` for the
// rules. Every call, refused ones included, leaves its audit record (U1). The Turtle the core files is built here from the
// body and filed on the core's own path for judgments, notes and retractions (`judged`).
import type { Referred, StoreCalls } from "@cascade-runtime/pod-store";
import {
  type CorePod,
  enteredRecordName,
  type Performed,
  referenceOf,
  requestBodyDigest,
  parseReference,
  type WriteAction,
  type WriteCall,
} from "@cascade-runtime/runtime";
import {
  type EnterRecord,
  enterCall,
  enteredAnswer,
  namesIn,
  vocabularyOf,
} from "./entering.js";
import { type Judging, judged } from "./judging.js";
import { type Model, modelFiled, proposerOf } from "./proposals.js";
import type { PodRefs } from "./refs.js";
import type { Session } from "./session.js";

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const OA = "http://www.w3.org/ns/oa#";
const PROV = "http://www.w3.org/ns/prov#";
const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const DCT = "http://purl.org/dc/terms/";

/** The verdicts `judge` takes: those whose members are records, by the local name of the term, its first letter in lower case. */
export const JUDGE_VERDICTS = [
  "same",
  "different",
  "erroneous",
  "agreed",
  "declined",
  "taking",
  "stoppedTaking",
  "notSureIfTaking",
] as const;
export type JudgeVerdict = (typeof JUDGE_VERDICTS)[number];

export type Purpose = "question" | "comment";

/** What `judge` takes: `members` are records, by `@r` reference or full name. */
export interface JudgeBody {
  id: string;
  verdict: JudgeVerdict;
  members: string[];
  saidBy?: string;
  draftedByModel?: Model;
}

/** What `annotate` takes: `about` are the records, documents or notes the text is about. */
export interface AnnotateBody {
  id: string;
  text: string;
  about: string[];
  purpose: Purpose;
  saidBy?: string;
  draftedByModel?: Model;
}

/** What `retract` takes: `what` is a person's judgment, a note or a record. */
export interface RetractBody {
  id: string;
  what: string;
  saidBy?: string;
  draftedByModel?: Model;
}

/** A call that wrote nothing: the references it names that are not valid, or why the rules refuse it. */
export type NotWritten =
  | { readonly written: false; readonly invalid: string[] }
  | { readonly written: false; readonly refused: string };

/** What `enter` takes: `kind` is a kind word or a class's full name, and `fields` the version's content, by the vocabulary's term names. */
export interface EnterBody {
  id: string;
  records: { kind: string; fields: { [key: string]: unknown } }[];
  saidBy?: string;
  draftedByModel?: Model;
}

/** The calls a session writes with; each answers what it wrote, or `NotWritten`. */
export interface SessionWrites {
  enter(
    body: EnterBody,
  ): Promise<
    { records: { ref: string; version: string; entry: string }[] } | NotWritten
  >;
  judge(body: JudgeBody): Promise<{ judgment: string } | NotWritten>;
  annotate(body: AnnotateBody): Promise<{ annotation: string } | NotWritten>;
  retract(body: RetractBody): Promise<{ retracted: string } | NotWritten>;
}

/** The calls of `SessionWrites`, by name. */
export type JsonCall = keyof SessionWrites;

/** What a call is made over: the core that files it, the pod's store and references, and the pod's subject. */
export interface WriteContext {
  readonly core: CorePod;
  readonly judging: Judging;
  readonly refs: PodRefs;
  readonly store: Pick<
    StoreCalls,
    "audit" | "people" | "classesOf" | "modelOf" | "standingJudgment" | "record"
  >;
  readonly subject: string;
  /** The pod's store as it stands once the call has written, where `store` is the one the call began with; the same store when absent. */
  readonly stored?: () => Promise<Pick<StoreCalls, "record" | "people">>;
  /** Told what the core answered to each file or audit record the call made, for a run that reads what it wrote. */
  readonly seen?: (performed: Performed) => void;
}

const KEYS: Readonly<
  Record<JsonCall, readonly [needed: string[], more: string[]]>
> = {
  enter: [
    ["id", "records"],
    ["saidBy", "draftedByModel"],
  ],
  judge: [
    ["id", "verdict", "members"],
    ["saidBy", "draftedByModel"],
  ],
  annotate: [
    ["id", "text", "about", "purpose"],
    ["saidBy", "draftedByModel"],
  ],
  retract: [
    ["id", "what"],
    ["saidBy", "draftedByModel"],
  ],
};

const UUID =
  /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LONE_SURROGATE =
  /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const IRI = /^[A-Za-z][A-Za-z0-9+.-]*:[^\s<>"{}|\\^`]+$/;

/**
 * The body as RFC 8785 writes it (JCS): the JSON the app sent, its keys in code unit order and no space. Undefined for a
 * body that cannot be written as I-JSON: none, or one with a string that holds a lone surrogate.
 */
export function canonicalJson(body: unknown): string | undefined {
  const write = (value: unknown): string => {
    if (value === null || typeof value === "boolean") return String(value);
    if (typeof value === "number") return JSON.stringify(value);
    if (typeof value === "string") {
      if (LONE_SURROGATE.test(value)) throw new RangeError("not I-JSON");
      return JSON.stringify(value);
    }
    if (Array.isArray(value)) return `[${value.map(write).join(",")}]`;
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object)
      .sort()
      .map((key) => `${write(key)}:${write(object[key])}`)
      .join(",")}}`;
  };
  try {
    const text = JSON.stringify(body);
    return text === undefined ? undefined : write(JSON.parse(text));
  } catch {
    return undefined;
  }
}

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Why `body` is no body of `call`'s shape, or nothing when it is: its keys, the form of each value, not what it names. */
function shapeRefusal(call: JsonCall, body: unknown): string | undefined {
  if (!object(body)) return "the body is no JSON object";
  const [needed, more] = KEYS[call];
  const takes = [...needed, ...more];
  const other = Object.keys(body).filter((key) => !takes.includes(key));
  if (other.length > 0)
    return `${call} takes no ${other.join(" or ")}: its keys are ${takes.join(", ")}`;
  const lacking = needed.filter((key) => body[key] === undefined);
  if (lacking.length > 0)
    return `${call} needs ${lacking.join(" and ")}: its keys are ${needed.join(", ")}, and saidBy if the session names no one`;
  if (typeof body["id"] !== "string" || !UUID.test(body["id"]))
    return `id is no urn:uuid: in lower case: ${JSON.stringify(body["id"]) ?? "none"}`;
  const strings = (key: string) => {
    const value = body[key];
    return Array.isArray(value) &&
      value.length > 0 &&
      value.every((each) => typeof each === "string" && each !== "")
      ? undefined
      : `${key} is a list of at least one name, each a reference or a full name`;
  };
  const name = (key: string) =>
    typeof body[key] === "string" && body[key] !== ""
      ? undefined
      : `${key} is a reference or a full name, not ${JSON.stringify(body[key])}`;
  const found = [
    call === "enter" ? recordsRefusal(body["records"]) : undefined,
    call === "judge" &&
    (JUDGE_VERDICTS as readonly unknown[]).includes(body["verdict"]) === false
      ? `verdict is one of ${JUDGE_VERDICTS.join(", ")}, not ${JSON.stringify(body["verdict"])}: another verdict is written another way`
      : undefined,
    call === "judge" ? strings("members") : undefined,
    call === "annotate"
      ? typeof body["text"] === "string" && body["text"] !== ""
        ? undefined
        : "text is at least one character"
      : undefined,
    call === "annotate" ? strings("about") : undefined,
    call === "annotate" &&
    body["purpose"] !== "question" &&
    body["purpose"] !== "comment"
      ? `purpose is question or comment, not ${JSON.stringify(body["purpose"])}`
      : undefined,
    call === "retract" ? name("what") : undefined,
    body["saidBy"] === undefined ? undefined : name("saidBy"),
    body["draftedByModel"] === undefined
      ? undefined
      : modelRefusal(body["draftedByModel"]),
  ];
  return found.find((why) => why !== undefined);
}

/** Why `model` is no `{ iri, label, version? }`: the model's full name, what it is called and its version, or nothing when it is. */
function modelRefusal(model: unknown): string | undefined {
  if (!object(model))
    return `draftedByModel is an object { iri, label, version }, not ${JSON.stringify(model)}`;
  const other = Object.keys(model).filter(
    (key) => !["iri", "label", "version"].includes(key),
  );
  if (other.length > 0)
    return `draftedByModel takes no ${other.join(" or ")}: its keys are iri, label and version`;
  const { iri, label, version } = model;
  if (iri === undefined)
    return "draftedByModel needs an iri: the model's full name, which the app chooses";
  if (label === undefined)
    return "draftedByModel needs a label: what the model is called";
  if (typeof iri !== "string" || !IRI.test(iri))
    return `iri is no IRI: ${JSON.stringify(iri)}`;
  if (typeof iri === "string" && parseReference(iri) !== undefined)
    return `iri is a short reference, ${iri}: draftedByModel's iri is the model's full name, which the app chooses`;
  if (typeof label !== "string" || label.trim() === "")
    return "label is at least one character that is not a space";
  if (version !== undefined && (typeof version !== "string" || version === ""))
    return "version is at least one character, or left out";
  return undefined;
}

/** Why `records` is no list of at least one `{ kind, fields }`, or nothing when it is. */
function recordsRefusal(records: unknown): string | undefined {
  if (!Array.isArray(records) || records.length === 0)
    return "records is a list of at least one { kind, fields }";
  for (const each of records) {
    if (
      !object(each) ||
      Object.keys(each).some((key) => key !== "kind" && key !== "fields")
    )
      return "a record is { kind, fields } and no more";
    if (typeof each["kind"] !== "string" || each["kind"] === "")
      return `a record's kind is a kind word or a class's full name, not ${JSON.stringify(each["kind"]) ?? "none"}`;
    if (!object(each["fields"]))
      return "a record's fields is an object of the vocabulary's term names and their values";
  }
  return undefined;
}

/** The Turtle string literal of `text`. */
function literal(text: string): string {
  return `"${[...text]
    .map((character) => {
      const code = character.codePointAt(0)!;
      if (character === "\\") return "\\\\";
      if (character === '"') return '\\"';
      return code < 0x20 || code === 0x7f
        ? `\\u${code.toString(16).padStart(4, "0")}`
        : character;
    })
    .join("")}"`;
}

/** What a thing a body names is: a reference or a full name resolved to what it points at, or nothing. */
function resolver(refs: PodRefs): (name: string) => Referred | undefined {
  return (name) => {
    if (parseReference(name) !== undefined) return refs.resolve(name);
    const reference = IRI.test(name) ? refs.of(name) : undefined;
    return reference === undefined ? undefined : refs.resolve(reference);
  };
}

/** The answers about whether a medication is taken: each replaces the standing one of its author over the same records. */
const TAKING: readonly JudgeVerdict[] = [
  "taking",
  "stoppedTaking",
  "notSureIfTaking",
];

/** The families whose later answer by one author over the same records replaces the earlier (D4). */
const FAMILIES: Readonly<Record<JudgeVerdict, readonly JudgeVerdict[]>> = {
  same: [],
  different: [],
  erroneous: [],
  agreed: ["agreed", "declined"],
  declined: ["agreed", "declined"],
  taking: TAKING,
  stoppedTaking: TAKING,
  notSureIfTaking: TAKING,
};

const termOf = (verdict: string): string =>
  `${CASCADE}${verdict.replace(/^./, (first) => first.toUpperCase())}`;

/** The audit records of calls that carried `id` and succeeded, newest first. */
function succeeded(store: WriteContext["store"], id: string) {
  const found = [];
  let cursor: string | undefined;
  do {
    const page = store.audit({
      callId: id,
      limit: 500,
      ...(cursor === undefined ? {} : { cursor }),
    });
    found.push(...page.items.filter(({ outcome }) => outcome === "succeeded"));
    cursor = page.next;
  } while (cursor !== undefined);
  return found;
}

/**
 * The call `call` of `session` with the body `given`: what it wrote and its references, or why it wrote nothing. The
 * order of what is refused is the feature's (D1): a body of no shape is refused, a retry answers the first write, a body
 * of shape with a reference that is not valid answers `invalid`, and otherwise the rules may refuse it.
 */
export async function writeCall(
  context: WriteContext,
  session: Pick<Session, "requestingPerson" | "app">,
  call: JsonCall,
  given: unknown,
): Promise<Record<string, unknown>> {
  const { core, judging, refs, store } = context;
  const body = canonicalJson(given);
  const named = object(given) ? given : {};
  const id =
    typeof named["id"] === "string" && /^urn:uuid:/i.test(named["id"])
      ? named["id"]
      : undefined;
  const made: WriteCall = {
    requestingPerson: session.requestingPerson,
    app: session.app,
    action: call as WriteAction,
    callId: id,
    body,
  };
  const refuse = async (refused: string): Promise<NotWritten> => {
    const done = await core.refuseCall(refused, made);
    context.seen?.(done);
    return { written: false, refused };
  };
  const bad =
    body === undefined
      ? "the body cannot be written as I-JSON"
      : shapeRefusal(call, given);
  if (bad !== undefined) return refuse(bad);
  const sent = named as Record<string, unknown> & { id: string };
  const resolve = resolver(refs);

  // A retry: the same call, id and body as an earlier call that wrote answers what that one wrote.
  const carried = succeeded(store, sent.id);
  const digest = await requestBodyDigest(body);
  const first = carried.find(
    (row) => row.action === call && row.requestBodyDigest === digest,
  );
  if (first !== undefined) {
    const done = await core.retryCall(made, first.entities);
    context.seen?.(done);
    return call === "enter"
      ? enteredAnswer(
          (await context.stored?.()) ?? store,
          sent.id,
          sent["records"] as EnterRecord[],
        )
      : answer(call, sent, refs, resolve, sent.id);
  }

  const said = typeof sent["saidBy"] === "string" ? sent["saidBy"] : undefined;
  const vocabulary =
    call === "enter" ? vocabularyOf(await core.vocabularyShapes()) : undefined;
  const things =
    call === "enter"
      ? namesIn(vocabulary!, sent["records"] as EnterRecord[])
      : ((call === "judge"
          ? sent["members"]
          : call === "annotate"
            ? sent["about"]
            : [sent["what"]]) as string[]);
  const items = [...things, ...(said === undefined ? [] : [said])];
  // A name no reference points at is invalid, unless it is a full name of something the pod holds: a thing the call does not take.
  const unreferred = (item: string) =>
    resolve(item) === undefined &&
    parseReference(item) === undefined &&
    IRI.test(item) &&
    store.classesOf(item).length > 0;
  const invalid = [...new Set(items)].filter(
    (item) => resolve(item) === undefined && !unreferred(item),
  );
  if (invalid.length > 0) {
    const done = await core.refuseCall(
      `${invalid.join(", ")} ${invalid.length === 1 ? "is" : "are"} no valid reference`,
      made,
    );
    context.seen?.(done);
    return { written: false, invalid };
  }

  const held = items.find(unreferred);
  if (held !== undefined)
    return refuse(
      `${held} is held by the pod and has no reference: ${
        held === said
          ? "saidBy is the subject or a related person, named by a person: reference or a full name that has one"
          : `${call} takes ${call === "judge" ? "records" : call === "annotate" ? "records, documents or notes" : "a judgment, a note or a record"}, named by a reference or a full name that has one`
      }`,
    );

  if (carried.length > 0)
    return refuse(
      `${sent.id} names what another call wrote: a retry is the same call with the same body`,
    );
  // The id names something the pod holds that no succeeded call carries: a call cut short by a crash would be finished
  // here, which is not done yet (it is a follow-up), so such an id is refused.
  if (store.classesOf(sent.id).length > 0)
    return refuse(
      `${sent.id} names something the pod already holds, and no call of this pod carries that id: a ${call} cannot reuse it`,
    );

  let author: string;
  if (said === undefined) {
    if (session.requestingPerson === null)
      return refuse(
        "no one said it: the body names no saidBy and the session is for no one, and every judgment, note, retraction and entry names who said it",
      );
    author = session.requestingPerson;
  } else {
    const person = resolve(said);
    if (person?.is !== "person" || !store.people().includes(person.iri))
      return refuse(
        `${said} is no person of this pod: saidBy is its subject or a related person it holds`,
      );
    author = person.iri;
  }
  const role = author === context.subject ? "PatientRole" : "RelatedPersonRole";
  const model = sent["draftedByModel"] as Model | undefined;
  const conflict =
    model === undefined
      ? undefined
      : modelConflict(
          store,
          model,
          call === "enter"
            ? [
                sent.id,
                ...(await Promise.all(
                  (sent["records"] as unknown[]).map((_, at) =>
                    enteredRecordName(sent.id, at),
                  ),
                )),
              ]
            : [sent.id],
        );
  if (conflict !== undefined) return refuse(conflict);
  if (call === "enter")
    return enterCall({
      context,
      made,
      vocabulary: vocabulary!,
      resolve,
      sent: sent as { id: string; records: EnterRecord[] },
      author,
      role,
      model,
      refuse,
    });
  const resolved = things.map((item) => resolve(item)!);

  let turtle: string;
  switch (call) {
    case "judge": {
      const verdict = sent["verdict"] as JudgeVerdict;
      const members = resolved.map((each, at) => ({
        ...each,
        item: things[at]!,
      }));
      const unfit = members.find(({ is }) => is !== "record");
      if (unfit !== undefined)
        return refuse(
          `${unfit.item} is ${unfit.is === "entry" ? "an" : "a"} ${unfit.is}: a judgment's members are records, named by an @r reference or a full name`,
        );
      const iris = [...new Set(members.map(({ iri }) => iri))];
      if ((verdict === "same" || verdict === "different") && iris.length < 2)
        return refuse(`${verdict} takes at least two records`);
      const unmedicated = members.find(({ kind }) => kind !== "medication");
      if (TAKING.includes(verdict) && unmedicated !== undefined)
        return refuse(
          `${verdict} says whether a medication is taken: ${unmedicated.item} is ${unmedicated.kind === "allergy" ? "an" : "a"} ${unmedicated.kind}`,
        );
      const replaced =
        FAMILIES[verdict].length === 0
          ? undefined
          : store.standingJudgment(FAMILIES[verdict].map(termOf), author, iris);
      turtle = `<${sent.id}> a <${CASCADE}Judgment> ;
  <${CASCADE}verdict> <${termOf(verdict)}> ;
  <${PROV}hadMember> ${iris.map((iri) => `<${iri}>`).join(" , ")} ;
${replaced === undefined ? "" : `  <${DCT}replaces> <${replaced}> ;\n`}${attributed(author, role, model)}`;
      break;
    }
    case "annotate": {
      const targets: string[] = [];
      for (const [at, each] of resolved.entries()) {
        const target =
          each.is === "version" && each.record !== undefined
            ? each.record
            : ["record", "document", "annotation"].includes(each.is)
              ? each.iri
              : undefined;
        if (target === undefined)
          return refuse(
            `${things[at]!} is ${each.is === "entry" ? "an" : "a"} ${each.is}: a note is about records, documents or notes`,
          );
        targets.push(target);
      }
      const motive =
        sent["purpose"] === "question" ? "questioning" : "commenting";
      turtle = `<${sent.id}> a <${OA}Annotation> ;
  <${OA}motivatedBy> <${OA}${motive}> ;
  <${OA}hasTarget> ${[...new Set(targets)].map((iri) => `<${iri}>`).join(" , ")} ;
  <${OA}hasBody> [ a <${OA}TextualBody> ; <${RDF}value> ${literal(sent["text"] as string)} ] ;
${attributed(author, role, model)}`;
      break;
    }
    case "retract": {
      const [what] = resolved;
      if (!["judgment", "annotation", "record"].includes(what!.is))
        return refuse(
          `${things[0]!} is ${what!.is === "entry" ? "an" : "a"} ${what!.is}: a retraction takes back a person's judgment, a note or a record`,
        );
      turtle = `<${sent.id}> a <${PROV}Activity> ;
  <${PROV}invalidated> <${what!.iri}> ;
  <${PROV}wasAssociatedWith> <${author}> ;
  <${PROV}qualifiedAssociation> [ <${PROV}agent> <${author}> ; <${PROV}hadRole> <${CASCADE}${role}> ]${model === undefined ? "" : ` , ${proposerOf(model)}`} .
<${author}> a <${PROV}Person> .
${model === undefined ? "" : modelFiled(model)}`;
      break;
    }
  }
  const filed = await judged(
    judging,
    turtle,
    session.requestingPerson,
    { requestingPerson: session.requestingPerson, app: session.app },
    { action: call as WriteAction, callId: sent.id, body },
  );
  context.seen?.(filed);
  if (filed.refused !== undefined)
    return { written: false, refused: filed.refused };
  return answer(call, sent, refs, resolve, sent.id);
}

/**
 * Why the pod cannot take `model` as the name of the model that drafted a write, or nothing when it can: its IRI names
 * something that is no model, a name this call gives what it writes, or a model the pod already holds under another
 * label or version. The pod keeps one label
 * and one version for an IRI, so a model that changes either is named by another IRI.
 */
function modelConflict(
  store: Pick<StoreCalls, "classesOf" | "modelOf">,
  { iri, label, version }: Model,
  written: readonly string[],
): string | undefined {
  if (written.includes(iri))
    return `${iri} is a name this call gives what it writes, which is no model: draftedByModel's iri is the model's own name`;
  if (store.classesOf(iri).some((held) => held !== `${PROV}SoftwareAgent`))
    return `${iri} names something the pod holds that is no model: draftedByModel's iri is the model's own name`;
  const held = store.modelOf(iri);
  if (
    held !== undefined &&
    (held.label !== label || held.version !== (version ?? null))
  )
    return `the pod holds the model ${iri} ${held.label === null ? "with no label" : `as ${JSON.stringify(held.label)}`}${held.version === null ? "" : ` version ${JSON.stringify(held.version)}`}: a model with another label or version is named by another IRI`;
  return undefined;
}

/**
 * The attribution a judgment or a note states: to whoever said it, by an act that names their role and, when a model
 * drafted it, the model's association (D7).
 */
function attributed(agent: string, role: string, model?: Model): string {
  return `  <${PROV}wasAttributedTo> <${agent}> ;
  <${PROV}wasGeneratedBy> [ <${PROV}qualifiedAssociation> [ <${PROV}agent> <${agent}> ; <${PROV}hadRole> <${CASCADE}${role}> ]${model === undefined ? "" : ` , ${proposerOf(model)}`} ] .
<${agent}> a <${PROV}Person> .
${model === undefined ? "" : modelFiled(model)}`;
}

/** What a call that wrote, or retried one that did, answers: the reference of the thing it made, or of what it took back. */
function answer(
  call: JsonCall,
  sent: { id: string } & Record<string, unknown>,
  refs: PodRefs,
  resolve: (name: string) => Referred | undefined,
  id: string,
): Record<string, unknown> {
  if (call === "judge") return { judgment: referenceOf(id, "judgment") };
  if (call === "annotate") return { annotation: referenceOf(id, "annotation") };
  const what = sent["what"] as string;
  const found = resolve(what);
  return { retracted: (found && refs.of(found.iri)) ?? what };
}
