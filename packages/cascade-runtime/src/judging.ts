// A person's judgment or retraction as a pod files it: the Turtle of the internal path (`judgeTurtle`), kept under the name, the time
// and the author the app gives it (N10), and for a verdict that says something of its members' versions, the document
// each member was shown from, never a version. Shared by the pod and by the run that performs a model's proposal as a step.
import {
  type CorePod,
  FILE_STEM,
  Refusal,
  fileStem,
  judgmentFiled,
  type IdsAndTime,
  iri,
  literal,
  ntriples,
  RDF,
  type StoreFactory,
  type Term,
  type Triple,
  turtleCallId,
  type WriteCall,
  type WriteSession,
  XSD,
} from "@cascade-runtime/runtime";
import { THIS_JUDGMENT } from "./proposals.js";

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const PROV = "http://www.w3.org/ns/prov#";
const OA = "http://www.w3.org/ns/oa#";
const TYPE = `${RDF}type`;
const USED = `${PROV}used`;
const GENERATED_AT = `${PROV}generatedAtTime`;
const STARTED_AT = `${PROV}startedAtTime`;
const ABSENT = `${CASCADE}valueAbsentForReason`;

/** What files a judgment: the pod's step, what reads it, and the name and the time a new judgment is given. */
export interface Judging {
  readonly core: Pick<
    CorePod,
    | "judge"
    | "refuseCall"
    | "shownFrom"
    | "statedOf"
    | "vocabularyShapes"
    | "findingKinds"
  >;
  readonly newStore: StoreFactory;
  /** The pod's address, which the judgment's Turtle is parsed against. */
  readonly address: string;
  readonly time: IdsAndTime;
}

/** What filing a judgment gave: the files written, why the rules refused it, if they did, and its name. */
export type Judged = Awaited<ReturnType<CorePod["judge"]>> & {
  readonly judgment?: string;
};

/**
 * The Turtle of when `act` was said, by `property`: at `saidAt`, or where that is `"unknown"`, the node that says no one
 * knows the day (the vocabulary's runtime/writes.feature, D1a), so that the pod states no day nobody gave. Nothing where
 * it is left out: the act is then given the time it is filed at. `statement` is a predicate and its object, and `node`
 * the absent value's own statements.
 */
export function whenSaid(
  act: string,
  property: "generatedAtTime" | "startedAtTime",
  saidAt: string | undefined,
): { readonly statement: string; readonly node: string } {
  if (saidAt === undefined) return { statement: "", node: "" };
  if (saidAt !== UNKNOWN)
    return {
      statement: `  <${PROV}${property}> "${saidAt}"^^<${XSD}dateTime> ;\n`,
      node: "",
    };
  const absent = `<${act}#absent-${property}>`;
  return {
    statement: `  <${ABSENT}> ${absent} ;\n`,
    node: `${absent} a <${CASCADE}ValueAbsentForReason> ;
  <${CASCADE}absentValueProperty> <${PROV}${property}> ;
  <${CASCADE}absentReasonCode> <https://ns.cascadeprotocol.org/codes/data-absent-reason/unknown> .
`,
  };
}

/** What `saidAt` says where no one knows the day. */
export const UNKNOWN = "unknown";

/** Why what a body says of when it was said is refused, or nothing when it is not: a time no calendar has, or one later than `now`. */
export function saidAtRefusal(saidAt: string, now: string): string | undefined {
  if (saidAt === UNKNOWN) return undefined;
  try {
    datedLiteral(literal(saidAt, `${XSD}dateTime`));
  } catch {
    return `saidAt ${saidAt} is no time: it is a date, a time to the second and its zone, as 2026-03-01T09:00:00Z, or "${UNKNOWN}"`;
  }
  return Date.parse(saidAt) > Date.parse(now)
    ? `saidAt ${saidAt} is later than now, ${now}: no one has said it yet`
    : undefined;
}

/** The time a judgment states, which is kept as the app gave it when it is an `xsd:dateTime` that reads as one. */
function datedLiteral(term: Term): Term {
  const lexical =
    /^(-?\d{4,})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-](\d{2}):(\d{2}))$/;
  const found = term.termType === "Literal" ? lexical.exec(term.value) : null;
  const [year, month, day, hour, minute, second, offsetHour, offsetMinute] = (
    found?.slice(1) ?? []
  ).map((part) => (part === undefined ? 0 : Number(part)));
  const leap =
    (year ?? 0) % 4 === 0 &&
    ((year ?? 0) % 100 !== 0 || (year ?? 0) % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][
    (month ?? 0) - 1
  ];
  if (
    term.termType !== "Literal" ||
    term.datatype.value !== `${XSD}dateTime` ||
    found === null ||
    days === undefined ||
    (day ?? 0) < 1 ||
    (day ?? 0) > days ||
    (hour ?? 0) > 23 ||
    (minute ?? 0) > 59 ||
    (second ?? 0) > 59 ||
    (offsetHour ?? 0) > 14 ||
    (offsetMinute ?? 0) > 59 ||
    ((offsetHour ?? 0) === 14 && (offsetMinute ?? 0) > 0)
  )
    throw new Refusal(
      `the judgment states a time that is no xsd:dateTime: ${term.value}`,
    );
  return term;
}

/** Whether the pod can name a file after `name`: an IRI whose stem is the layout's, a lowercase UUID or a SHA-256 in lowercase hex. */
function placed(name: string): boolean {
  try {
    return FILE_STEM.test(fileStem(name));
  } catch {
    return false;
  }
}

function failure(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * What filing the judgment or the retraction `turtle` holds writes: under the IRI it is named by, or a new name when it
 * is named `<urn:cascade:this-judgment>`, at the time it states or else now, and as the pod keeps it (`judgmentFiled`, N16), so that a refusal is told before a step is taken.
 *
 * @throws Refusal when the Turtle is none, holds more or less than one judgment or retraction, or `judgmentFiled` refuses it.
 */
async function prepared(
  { core, newStore, address, time }: Judging,
  turtle: string,
): Promise<{ name: string; triples: Triple[] }> {
  let stated: Triple[];
  try {
    stated = await newStore().parse(turtle, address);
  } catch (error) {
    throw new Refusal(`the judgment is no Turtle: ${failure(error)}`);
  }
  const judgments = stated
    .filter(([, p, o]) => p.value === TYPE && o.value === `${CASCADE}Judgment`)
    .map(([s]) => s.value);
  const annotations = new Set(
    stated
      .filter(([, p, o]) => p.value === TYPE && o.value === `${OA}Annotation`)
      .map(([s]) => s.value),
  );
  const notes = stated
    .filter(
      ([s, p]) => p.value === `${OA}motivatedBy` && annotations.has(s.value),
    )
    .map(([s]) => s.value);
  const retractions = stated
    .filter(([, p]) => p.value === `${PROV}invalidated`)
    .map(([s]) => s.value);
  const found = [...new Set([...judgments, ...notes, ...retractions])];
  const [given] = found;
  if (found.length !== 1 || given === undefined)
    throw new Refusal(
      `the judgment's Turtle holds ${found.length === 0 ? "no judgment, note or retraction" : found.join(", ")}; it holds one judgment, one note or one retraction`,
    );
  if (stated.some(([s]) => s.value === given && s.termType !== "NamedNode"))
    throw new Refusal(
      `the judgment's name is a blank node: the app names it with an IRI it minted, or with <${THIS_JUDGMENT}> to have the pod name it`,
    );
  const retracting = retractions.length > 0;
  const name = given === THIS_JUDGMENT ? time.newId() : given;
  if (!placed(name))
    throw new Refusal(
      `the judgment's name ${name} is no lowercase urn:uuid: IRI: the app names it with a lowercase urn:uuid: it minted, or with <${THIS_JUDGMENT}> to have the pod name it`,
    );
  const judgment = iri(name);
  const [at, ...more] = stated.filter(
    ([s, p]) =>
      s.value === given && p.value === (retracting ? STARTED_AT : GENERATED_AT),
  );
  if (more.length > 0)
    throw new Refusal(`the judgment states ${more.length + 1} times, not one`);
  // One that says why it has no time is given none: no one knows the day.
  const undated = stated.some(
    ([s, p]) => s.value === given && p.value === ABSENT,
  );
  const stamp =
    at !== undefined
      ? datedLiteral(at[2])
      : undated
        ? undefined
        : literal(time.now(), `${XSD}dateTime`);
  const named = stated
    .map(
      (triple) =>
        triple.map((term) =>
          term.termType === "NamedNode" && term.value === THIS_JUDGMENT
            ? judgment
            : term,
        ) as unknown as Triple,
    )
    .filter(
      ([s, p]) =>
        !(
          s.value === name &&
          (p.value === USED ||
            p.value === GENERATED_AT ||
            p.value === STARTED_AT)
        ),
    );
  const filed = await judgmentFiled(
    core,
    named,
    { statedOf: (subjects) => core.statedOf(subjects) },
    () => core.vocabularyShapes(),
    () => core.findingKinds(),
  );
  if ("refused" in filed) throw new Refusal(filed.refused);
  return {
    name,
    triples: [
      ...filed.triples,
      ...(stamp === undefined
        ? []
        : [
            [
              judgment,
              iri(retracting ? STARTED_AT : GENERATED_AT),
              stamp,
            ] as Triple,
          ]),
    ],
  };
}

/**
 * Files the judgment or the retraction `turtle` holds, named `<urn:cascade:this-judgment>` in it, recorded by
 * `recorder` where it names none. Made on `session`, it is a judge call, which leaves its audit record, refused or
 * not, its id the IRI the Turtle names what it files by. Turtle the pod cannot file is refused, writing nothing. A JSON
 * write that built the Turtle says its own `call`: the call it is, with the id and the body the app sent.
 */
export async function judged(
  judging: Judging,
  turtle: string,
  recorder?: string | null,
  session?: WriteSession,
  asked?: Pick<WriteCall, "action" | "callId" | "body">,
): Promise<Judged> {
  const call =
    session === undefined
      ? undefined
      : {
          requestingPerson: session.requestingPerson,
          app: session.app,
          ...(asked ?? {
            action: "judge" as const,
            callId: await turtleCallId(
              "judge",
              turtle,
              judging.address,
              judging.newStore,
            ),
            body: turtle,
          }),
        };
  let name: string;
  let triples: Triple[];
  try {
    ({ name, triples } = await prepared(judging, turtle));
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return call === undefined
      ? { wrote: [], refused: error.message }
      : judging.core.refuseCall(error.message, call);
  }
  const filed = await judging.core.judge(
    {
      bytes: ntriples(triples),
      base: judging.address,
      name: "the judgment",
    },
    recorder,
    call,
  );
  return filed.refused === undefined ? { ...filed, judgment: name } : filed;
}

/**
 * Why filing the judgment or the retraction `turtle` holds would fail before the pod's rules are asked, or nothing
 * when it would not; nothing is written.
 */
export async function checkJudgment(
  judging: Judging,
  turtle: string,
): Promise<string | undefined> {
  try {
    await prepared(judging, turtle);
  } catch (error) {
    return failure(error);
  }
  return undefined;
}
