// The JSON writes of a session (the vocabulary's runtime/writes.feature, D1-D6): `judge`, `annotate` and `retract`, on the
// envelope every JSON write shares. A body is one JSON object with an `id` the app mints; a call answers the references
// of what it wrote, or writes nothing and says why, `invalid` for references that are not valid and `refused` for the
// rules. Every call, refused ones included, leaves its audit record (U1). The Turtle the core files is built here from the
// body and filed on the core's own path for judgments, notes and retractions (`judged`).
import type { Referred, StoreCalls } from "@cascade-runtime/pod-store";
import {
  Abandoned,
  type CorePod,
  enteredRecordName,
  stateNodeName,
  type Performed,
  referenceOf,
  requestBodyDigest,
  parseReference,
  type WriteAction,
  type WriteCall,
} from "@cascade-runtime/runtime";
import { bodyRefusal } from "./api-check.js";
import {
  type AnnotateAnswer,
  type AnnotateBody,
  type EnterAnswer,
  type EnterBody,
  type JudgeAnswer,
  type JudgeBody,
  type JudgeVerdict,
  type NamedKey,
  type NotWritten,
  type RetractAnswer,
  type RetractBody,
  VERDICTS,
  type WriteCallName,
} from "./api.generated.js";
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

export {
  JUDGE_VERDICTS,
  type AnnotateAnswer,
  type AnnotateBody,
  type ConnectAnswer,
  type ConnectWritten,
  type ImportAnswer,
  type ImportWritten,
  type EnterAnswer,
  type EnterBody,
  type JudgeAnswer,
  type JudgeBody,
  type JudgeVerdict,
  type NotWritten,
  type RetractAnswer,
  type RetractBody,
} from "./api.generated.js";

export type Purpose = AnnotateBody["purpose"];

/** The calls a session writes with; each answers what it wrote, or `NotWritten`. */
export interface SessionWrites {
  enter(body: EnterBody): Promise<EnterAnswer>;
  judge(body: JudgeBody): Promise<JudgeAnswer>;
  annotate(body: AnnotateBody): Promise<AnnotateAnswer>;
  retract(body: RetractBody): Promise<RetractAnswer>;
  /**
   * The acts, `enter`, `judge`, `annotate` and `retract` calls each with its own id, body and audit record, committed together
   * or not at all: a stop between them leaves the pod with all of them or none, and an act that writes nothing leaves
   * the pod as it was, but for the audit record of that act. An act may name what an earlier act of the list made, by its
   * full name. Only where the pod keeps a sealed index; at most `MOST_ACTS` acts.
   */
  write(acts: readonly Act[]): Promise<ActsAnswer>;
}

/** The most acts one `write` commits. */
export const MOST_ACTS = 64;

/** The calls of `SessionWrites`, by name. */
export type JsonCall = Exclude<keyof SessionWrites, "write"> & WriteCallName;

/** One of the acts `SessionWrites.write` commits together: a JSON write call and its body. */
export type Act = {
  [Call in JsonCall]: { readonly call: Call; readonly body: unknown };
}[JsonCall];

/** What `SessionWrites.write` answers: what each act answered, in order, or the first act that wrote nothing and why, with none written. */
export type ActsAnswer =
  | { readonly answers: readonly Record<string, unknown>[] }
  | (NotWritten & { readonly act?: number });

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

/** A thing a body names: what a reference points at. */
type Named = Referred;

/** What a thing a body names is: a reference or a full name resolved to what it points at, or nothing. */
function resolver(refs: PodRefs): (name: string) => Referred | undefined {
  return (name) => {
    if (parseReference(name) !== undefined) return refs.resolve(name);
    const reference = IRI.test(name) ? refs.of(name) : undefined;
    return reference === undefined ? undefined : refs.resolve(reference);
  };
}

const termOf = (verdict: string): string =>
  `${CASCADE}${verdict.replace(/^./, (first) => first.toUpperCase())}`;

const article = (word: string): string =>
  `${/^[aeiou]/.test(word) ? "an" : "a"} ${word}`;

/** The prefixes of the properties and terms a verdict's arm names, as the vocabulary binds them. */
const PREFIXES: Readonly<Record<string, string>> = {
  cascade: CASCADE,
  prov: PROV,
  dct: DCT,
};
const MEMBER = "prov:hadMember";
const SUBJECT = "cascade:subject";
const FROM = "cascade:fromMember";
/** The value the runtime gives each property an arm's `x-cascade-filled` lists: a person's own statement's basis. */
const FILLED: Readonly<Record<string, string>> = {
  "cascade:basis": "cascade:OwnerStatement",
};

/** `prefix:local`, checked to be of a prefix the judgment's Turtle declares. */
function prefixed(name: string): string {
  if (!Object.hasOwn(PREFIXES, name.split(":")[0]!))
    throw new Error(
      `${name} is of no prefix a judgment's Turtle declares: the runtime's schemas are stale or PREFIXES needs it`,
    );
  return name;
}

/**
 * What a form of a name key's `x-cascade-named-by` names: what the thing it resolves to is, of which kind of record, the
 * word for such things, one or many, and how the form is written. A full name names a thing of any of its key's other
 * forms.
 */
const FORMS: Readonly<
  Record<
    string,
    {
      is: Named["is"];
      kind?: string;
      noun: string;
      one: string;
      written: string;
    }
  >
> = {
  recordReference: {
    is: "record",
    noun: "records",
    one: "record",
    written: "an @r reference",
  },
  medicationReference: {
    is: "record",
    kind: "medication",
    noun: "records",
    one: "record",
    written: "an @r reference",
  },
  patientProfileReference: {
    is: "profile",
    noun: "patient profiles",
    one: "patient profile",
    written: "a patient-profile: reference",
  },
  personReference: {
    is: "person",
    noun: "people",
    one: "person",
    written: "a person: reference",
  },
  revisionReference: {
    is: "revision",
    noun: "revisions",
    one: "revision",
    written: "a revision: reference",
  },
  docReference: {
    is: "document",
    noun: "documents",
    one: "document",
    written: "a doc: reference",
  },
  annotationReference: {
    is: "annotation",
    noun: "notes",
    one: "note",
    written: "an annotation: reference",
  },
};

/** What a reference's form says the thing it names is, as a key's forms say it, or undefined for no reference. */
function formOfReference(name: string): string | undefined {
  const parsed = parseReference(name);
  if (parsed === undefined) return undefined;
  if (parsed.marker === "r") return "record";
  if (parsed.marker === "v") return "version";
  if (parsed.marker === "e") return "entry";
  return (
    { doc: "document", "patient-profile": "profile" }[parsed.kind] ??
    parsed.kind
  );
}

function formsOf(key: NamedKey) {
  return key.named
    .filter((form) => form !== "fullName")
    .map((form) => {
      const found = FORMS[form];
      if (found === undefined)
        throw new Error(
          `${key.key} is named by ${form}, a form the runtime does not know: add it to FORMS`,
        );
      return found;
    });
}

const nounOf = (key: NamedKey) =>
  [...new Set(formsOf(key).map(({ noun }) => noun))].join(" or ");

const oneOf = (key: NamedKey) =>
  [...new Set(formsOf(key).map(({ one }) => article(one)))].join(" or ");

/** What a verdict's name key takes, as a refusal says it: a list of things in the plural, one thing in the singular. */
const takes = (verdict: string, key: NamedKey) =>
  `${verdict}'s ${key.key} ${
    key.fills.includes(SUBJECT)
      ? "is the pod's subject"
      : key.list
        ? `are ${nounOf(key)}`
        : `is ${oneOf(key)}`
  }`;

/** A name a judge body gives, with the key that gives it, and for a part of a state, the state's key and place. */
interface JudgedName {
  readonly key: NamedKey;
  readonly item: string;
  readonly state?: { readonly of: NamedKey; readonly at: number };
}

/** Each name a judge body gives, in its arm's order, with the key that gives it: a state's record and document each. */
function judgedNames(body: Record<string, unknown>): JudgedName[] {
  return VERDICTS[body["verdict"] as JudgeVerdict].names.flatMap((key) => {
    const given = [body[key.key] ?? []].flat();
    const { parts } = key;
    return parts === undefined
      ? given.map((item) => ({ key, item: item as string }))
      : given.flatMap((state, at) =>
          parts.map((part) => ({
            key: part,
            item: (state as Record<string, unknown>)[part.key] as string,
            state: { of: key, at },
          })),
        );
  });
}

/** A state a judgment names: the property that links it, its record and its document. */
interface NamedState {
  readonly link: string;
  readonly key: string;
  readonly record: string;
  readonly document: string;
}

/** The states a judge body names, each with the record and document its names resolved to, in the body's order. */
function statesOf(
  judgedBy: readonly JudgedName[],
  named: readonly { readonly iri: string }[],
): NamedState[] {
  const found = new Map<
    string,
    { link: string; key: string; parts: Map<string, string> }
  >();
  judgedBy.forEach(({ key, state }, at) => {
    if (state === undefined) return;
    const id = `${state.of.key} ${state.at}`;
    const one = found.get(id) ?? {
      link: state.of.fills[0]!,
      key: state.of.key,
      parts: new Map<string, string>(),
    };
    one.parts.set(key.fills[0]!, named[at]!.iri);
    found.set(id, one);
  });
  return [...found.values()].map(({ link, key, parts }) => ({
    link,
    key,
    record: parts.get("cascade:stateOfRecord")!,
    document: parts.get("cascade:stateInDocument")!,
  }));
}

/**
 * Why a judge body's states are refused (D4, D4b): a state whose record is not among the members; a Before whose members
 * are not its states' records, or that names one state as both. Nothing when they are as the rules take them. Whether a
 * state's document gave its record that state is the pod's to say, where every judgment is filed (`judgmentFiled`).
 */
function stateRefusal(
  verdict: string,
  states: readonly NamedState[],
  members: readonly string[],
): string | undefined {
  const outside = states.find(({ record }) => !members.includes(record));
  if (outside !== undefined)
    return `${verdict}'s ${outside.key} is a state of ${outside.record}, which is not among its members: a state's record is one of them`;
  if (verdict !== "before") return undefined;
  const records = new Set(states.map(({ record }) => record));
  const other = members.find((member) => !records.has(member));
  if (other !== undefined)
    return `before's members are its states' records and no other: ${other} is neither state's`;
  const [earlier, later] = states;
  if (
    earlier !== undefined &&
    later !== undefined &&
    earlier.record === later.record &&
    earlier.document === later.document
  )
    return `before takes earlier and later that are two states: ${earlier.record} as ${earlier.document} gave it is both`;
  return undefined;
}

/**
 * The Turtle of a person's judgment of `verdict`, named `id`: the things each of its arm's name keys names, under each
 * property the key fills; the value the runtime gives each property the arm says it fills; the judgment it replaces; and
 * who said it, in their role, with the model that drafted it.
 */
export function judgmentTurtle({
  id,
  verdict,
  names,
  author,
  role,
  model,
  replaced,
  states,
}: {
  readonly id: string;
  readonly verdict: JudgeVerdict;
  readonly names: Readonly<Record<string, readonly string[]>>;
  readonly author: string;
  readonly role: string;
  readonly model?: Model;
  readonly replaced?: string;
  readonly states?: readonly {
    link: string;
    node: string;
    record: string;
    document: string;
  }[];
}): string {
  const arm = VERDICTS[verdict];
  const said = [`cascade:verdict ${prefixed(arm.term)}`];
  for (const { link, node } of states ?? [])
    said.push(`${prefixed(link)} <${node}>`);
  for (const key of arm.names) {
    if (key.parts !== undefined) continue;
    const iris = [...new Set(names[key.key] ?? [])];
    if (iris.length > 0)
      for (const fill of key.fills)
        said.push(
          `${prefixed(fill)} ${iris.map((iri) => `<${iri}>`).join(" , ")}`,
        );
  }
  for (const property of arm.filled) {
    const value = FILLED[property];
    if (value === undefined)
      throw new Error(
        `the verdict ${verdict} says the runtime fills ${property}, which it gives no value: add it to FILLED`,
      );
    said.push(`${prefixed(property)} ${prefixed(value)}`);
  }
  if (replaced !== undefined) said.push(`dct:replaces <${replaced}>`);
  const nodes = [
    ...new Map((states ?? []).map((one) => [one.node, one])).values(),
  ]
    .map(
      ({ node, record, document }) =>
        `<${node}> cascade:stateOfRecord <${record}> ;\n  cascade:stateInDocument <${document}> .\n`,
    )
    .join("");
  return `${Object.entries(PREFIXES)
    .map(([prefix, namespace]) => `@prefix ${prefix}: <${namespace}> .\n`)
    .join("")}<${id}> a cascade:Judgment ;
  ${said.join(" ;\n  ")} ;
${attributed(author, role, model)}${nodes}`;
}

/** The audit records of calls that carried `id` and succeeded, newest first. */
export function succeeded(store: WriteContext["store"], id: string) {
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

/** The call `call` of `session` with the body `given`, as its audit record names it. */
function callOf(
  session: Pick<Session, "requestingPerson" | "app">,
  call: JsonCall,
  given: unknown,
): WriteCall {
  const named = object(given) ? given : {};
  return {
    requestingPerson: session.requestingPerson,
    app: session.app,
    action: call as WriteAction,
    callId:
      typeof named["id"] === "string" && /^urn:uuid:/i.test(named["id"])
        ? named["id"]
        : undefined,
    body: canonicalJson(given),
  };
}

const ACT_CALLS: readonly string[] = ["enter", "judge", "annotate", "retract"];

/**
 * The acts of `acts` made in order, each as `writeCall` makes it, committed together or not at all. An act that writes
 * nothing, refused or naming a reference that is not valid, stops the rest and leaves the pod as it was, but for the
 * audit record of that act, which says why; the answer is that act's, with its place in the list. A later act sees what
 * an earlier one made, so it may name it by its full name.
 */
export async function writeCalls(
  context: WriteContext,
  session: Pick<Session, "requestingPerson" | "app">,
  acts: unknown,
): Promise<ActsAnswer> {
  const refused = (why: string): ActsAnswer => ({
    written: false,
    refused: why,
  });
  if (!Array.isArray(acts) || acts.length === 0 || acts.length > MOST_ACTS)
    return refused(`write takes a list of 1 to ${MOST_ACTS} acts`);
  for (const [at, each] of acts.entries())
    if (
      !object(each) ||
      typeof each["call"] !== "string" ||
      !ACT_CALLS.includes(each["call"])
    )
      return {
        ...refused(
          `act ${at} is no { call, body } with a call of ${ACT_CALLS.join(", ")}`,
        ),
        act: at,
      };
  if (!context.core.commitsTogether)
    return refused(
      "this pod keeps no sealed index, so it cannot commit several acts together: write them one at a time",
    );
  const answers: Record<string, unknown>[] = [];
  let failed: { at: number; answer: NotWritten } | undefined;
  try {
    await context.core.atomically(async () => {
      for (const [at, each] of (acts as Act[]).entries()) {
        const answer = await writeCall(context, session, each.call, each.body);
        if ("written" in answer) {
          failed = { at, answer: answer as unknown as NotWritten };
          throw new Abandoned(`act ${at} wrote nothing`);
        }
        answers.push(answer);
      }
    });
  } catch (error) {
    if (!(error instanceof Abandoned) || failed === undefined) throw error;
  }
  if (failed === undefined) return { answers };
  const { at, answer } = failed as { at: number; answer: NotWritten };
  const { call, body } = (acts as Act[])[at]!;
  const why =
    "refused" in answer
      ? answer.refused
      : `${answer.invalid.map(({ key, ref }) => `${key} ${ref}`).join(", ")} ${answer.invalid.length === 1 ? "is" : "are"} no valid reference`;
  const done = await context.core.refuseCall(why, callOf(session, call, body));
  context.seen?.(done);
  return { ...answer, act: at };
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
  const made = callOf(session, call, given);
  const { body } = made;
  const named = object(given) ? given : {};
  const refuse = async (refused: string): Promise<NotWritten> => {
    const done = await core.refuseCall(refused, made);
    context.seen?.(done);
    return { written: false, refused };
  };
  const bad =
    body === undefined
      ? "the body cannot be written as I-JSON"
      : await bodyRefusal(call, given);
  if (bad !== undefined) return refuse(bad);
  const sent = named as Record<string, unknown> & { id: string };
  const resolve = resolver(refs);
  const find: (name: string) => Named | undefined = resolve;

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
  const judgedBy = call === "judge" ? judgedNames(sent) : [];
  const things: { key: string; item: string }[] =
    call === "enter"
      ? namesIn(vocabulary!, sent["records"] as EnterRecord[])
      : call === "judge"
        ? judgedBy.map(({ key, item, state }) => ({
            key: state?.of.key ?? key.key,
            item,
          }))
        : (
            (call === "annotate" ? sent["about"] : [sent["what"]]) as string[]
          ).map((item) => ({
            key: call === "annotate" ? "about" : "what",
            item,
          }));
  // A reference of a form the key does not take is refused whatever it points at, as a name of the wrong thing would be.
  if (call === "judge") {
    const misformed = judgedBy.find(({ key, item }) => {
      const form = formOfReference(item);
      return form !== undefined && !formsOf(key).some(({ is }) => is === form);
    });
    if (misformed !== undefined)
      return refuse(
        `${misformed.item} is ${article(formOfReference(misformed.item)!)}: ${takes(sent["verdict"] as string, misformed.key)}, named by ${[...new Set(formsOf(misformed.key).map(({ written }) => written))].join(" or ")} or a full name`,
      );
  }
  const naming = [
    ...things,
    ...(said === undefined ? [] : [{ key: "saidBy", item: said }]),
  ];
  const items = naming.map(({ item }) => item);
  // A name no reference points at is invalid, unless it is a full name of something the pod holds: a thing the call does not take.
  const unreferred = (item: string) =>
    find(item) === undefined &&
    parseReference(item) === undefined &&
    IRI.test(item) &&
    store.classesOf(item).length > 0;
  const invalid = naming
    .filter(({ item }) => find(item) === undefined && !unreferred(item))
    .map(({ key, item }) => ({ key, ref: item }))
    .filter(
      (each, at, all) =>
        all.findIndex(
          ({ key, ref }) => key === each.key && ref === each.ref,
        ) === at,
    );
  if (invalid.length > 0) {
    const done = await core.refuseCall(
      `${invalid.map(({ key, ref }) => `${key} ${ref}`).join(", ")} ${invalid.length === 1 ? "is" : "are"} no valid reference`,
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
          : `${
              call === "judge"
                ? takes(
                    sent["verdict"] as string,
                    judgedBy.find(({ item }) => item === held)!.key,
                  )
                : `${call} takes ${call === "annotate" ? "records, documents or notes" : "a judgment, a note or a record"}`
            }, named by a reference or a full name that has one`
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
  const resolved = things.map(({ item }) => find(item)!);

  let turtle: string;
  switch (call) {
    case "judge": {
      // Each name is held to its key's forms, in the arm's order; a key filling cascade:subject names the pod's subject.
      const verdict = sent["verdict"] as JudgeVerdict;
      const arm = VERDICTS[verdict];
      const named = judgedBy.map(({ key }, at) => ({
        ...resolved[at]!,
        key,
        item: things[at]!.item,
      }));
      for (const one of named) {
        const forms = formsOf(one.key);
        const subject = one.key.fills.includes(SUBJECT);
        if (
          !forms.some(({ is }) => is === one.is) ||
          (subject && one.iri !== context.subject)
        )
          return refuse(
            `${one.item} is ${article(subject && one.is === "person" ? "related person" : one.is)}: ${takes(verdict, one.key)}, named by ${[...new Set(forms.map(({ written }) => written))].join(" or ")} or a full name${subject ? `: the pod's own subject, as store.subjects() gives it` : ""}`,
          );
      }
      const iris = (key: NamedKey) => [
        ...new Set(
          named.filter((one) => one.key === key).map(({ iri }) => iri),
        ),
      ];
      const few = arm.names.find(
        (key) => key.parts === undefined && iris(key).length < key.min,
      );
      if (few !== undefined)
        return refuse(`${verdict} takes at least ${few.min} ${nounOf(few)}`);
      // A from member is about or for the others: one thing cannot be both.
      const first = arm.names.find((key) => key.fills.includes(FROM));
      const both = named.find(
        (one) =>
          first !== undefined &&
          one.key !== first &&
          one.key.fills.includes(MEMBER) &&
          iris(first).includes(one.iri),
      );
      if (first !== undefined && both !== undefined)
        return refuse(
          `${verdict} takes ${first.key} and ${both.key.key} that are two ${nounOf(both.key)}: ${both.item} is both`,
        );
      const unkinded = named
        .map((one) => ({
          ...one,
          kinds: formsOf(one.key)
            .filter(({ is }) => is === one.is)
            .map((form) => ("kind" in form ? form.kind : undefined)),
        }))
        .find(
          ({ kind, kinds }) =>
            !kinds.includes(undefined) && !kinds.includes(kind),
        );
      if (unkinded !== undefined)
        return refuse(
          `${verdict} takes ${unkinded.kinds.map((kind) => `${kind!}s`).join(" or ")} only: ${unkinded.item} is ${article(unkinded.kind ?? unkinded.is)}`,
        );
      const members = [
        ...new Set(
          named
            .filter(({ key }) => key.fills.includes(MEMBER))
            .map(({ iri }) => iri),
        ),
      ];
      const states = statesOf(judgedBy, named);
      const refusedState = stateRefusal(verdict, states, members);
      if (refusedState !== undefined) return refuse(refusedState);
      const replaced =
        arm.replaces.length === 0
          ? undefined
          : store.standingJudgment(arm.replaces.map(termOf), author, members);
      turtle = judgmentTurtle({
        id: sent.id,
        verdict,
        names: Object.fromEntries(arm.names.map((key) => [key.key, iris(key)])),
        author,
        role,
        ...(model === undefined ? {} : { model }),
        ...(replaced === undefined ? {} : { replaced }),
        states: await Promise.all(
          states.map(async (state) => ({
            ...state,
            node: await stateNodeName(
              sent.id,
              state.link,
              state.record,
              state.document,
            ),
          })),
        ),
      });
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
            `${things[at]!.item} is ${each.is === "entry" ? "an" : "a"} ${each.is}: a note is about records, documents or notes`,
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
          `${things[0]!.item} is ${what!.is === "entry" ? "an" : "a"} ${what!.is}: a retraction takes back a person's judgment, a note or a record`,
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
