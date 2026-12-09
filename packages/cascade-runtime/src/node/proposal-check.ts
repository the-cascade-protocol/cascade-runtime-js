// What a pod says to a write a model proposed before the person is asked, writing nothing: whether the pod would refuse
// it, and what the person is shown of it, read from the pod and not taken from the model's own words.
import {
  OxigraphStore,
  randomId,
  RDF,
  Refusal,
  type Triple,
} from "@cascade-runtime/runtime";
import type { Pod } from "../pod.js";
import {
  type ProposalCheck,
  type Model,
  type Proposal,
  proposedTurtle,
  VERDICTS,
  type Verdict,
} from "../propose-tools.js";

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const PROV = "http://www.w3.org/ns/prov#";
const TYPE = `${RDF}type`;
const SPECIALIZATION_OF = `${PROV}specializationOf`;

/** The only subjects a model's entry may state things of: a draft, its version, and what a draft's name carries after `#`. */
const DRAFT_SUBJECT = /^urn:cascade:output-(\d+)(-version)?(#.*)?$/;

/** Who proposes, when no one has yet: the check does not depend on it. */
const NO_ONE: Model = {
  iri: "urn:uuid:00000000-0000-4000-8000-000000000000",
  label: "a model",
};

/** Text from a model or a pod as one short line a person reads, which no line break in it can turn into two. */
function oneLine(text: string): string {
  const spaced = text.replace(/\s+/g, " ").trim();
  return spaced.length > 200 ? `${spaced.slice(0, 200)}…` : spaced;
}

/** The words of a term's local name, when the vocabulary gives it no label: `conditionName` as `condition name`. */
function words(term: string): string {
  const local = term.split(/[#/]/).pop() ?? term;
  return local.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
}

/**
 * An entry's statements as a person reads them: each draft by its class, then what its version states, by the
 * vocabulary's words for each property.
 */
function entryLines(
  statements: readonly Triple[],
  labels: ReadonlyMap<string, string>,
  patient: string,
): string[] {
  const named = (term: string) => labels.get(term) ?? words(term);
  const drafts = new Map<number, Triple[]>();
  for (const triple of statements) {
    const [subject] = triple;
    if (subject.termType !== "NamedNode") continue;
    const found = DRAFT_SUBJECT.exec(subject.value);
    if (found === null) continue;
    const at = Number(found[1]);
    drafts.set(at, [...(drafts.get(at) ?? []), triple]);
  }
  return [...drafts]
    .sort(([a], [b]) => a - b)
    .flatMap(([, triples], at) => {
      const heading = triples
        .filter(([, p]) => p.value === TYPE)
        .map(([, , o]) =>
          named(o.termType === "NamedNode" ? o.value : "entry"),
        );
      const stated = triples
        .filter(([, p]) => p.value !== TYPE && p.value !== SPECIALIZATION_OF)
        .map(([, p, o]) => {
          const value =
            o.termType === "Literal"
              ? oneLine(o.value)
              : o.termType === "NamedNode"
                ? o.value === patient
                  ? "the person this pod is about"
                  : o.value
                : "(more detail)";
          return `- ${oneLine(named(p.value))}: ${value}`;
        });
      return [...(at === 0 ? [] : [""]), heading[0] ?? "Entry", ...stated];
    });
}

/** What the proposal checks read of the pod's store (#1124). */
interface Held {
  holds(iri: string): boolean;
  judgment(
    iri: string,
  ):
    | { verdict?: string; members: readonly string[]; retracted: boolean }
    | undefined;
  recordFrom(iri: string): { label?: string; from: readonly string[] };
}

/** The pod's store, as the checks read it. @throws Refusal for a pod that keeps none. */
function heldIn(pod: Pod): Held {
  const store = pod.store as Partial<Held> | undefined;
  if (
    store?.holds === undefined ||
    store.judgment === undefined ||
    store.recordFrom === undefined
  )
    throw new Refusal("this pod keeps no store to check a proposal against");
  return store as Held;
}

/**
 * The first member of a model's judgment that the pod holds as no record or revision. A person's or an app's statement
 * of a record the pod lacks is kept (N10); a model's is checked before the person is asked, so that a name the model
 * made up is not put to them.
 */
function unheldMember(
  held: Held,
  members: readonly string[],
): string | undefined {
  return members.find((member) => !held.holds(member));
}

/** A record, or a revision, by its label and where it came from, as the pod has it; its IRI only when the pod gives it no label. */
function recordLine(held: Held, record: string): string {
  const { label, from } = held.recordFrom(record);
  const places = [...new Set(from.map(oneLine))];
  return `- ${label === undefined ? record : oneLine(label)}${places.length === 0 ? "" : ` (${places.join(", ")})`}`;
}

/** What the pod holds of the judgment `judgment`: its verdict and its members, and whether a retraction has set it aside. */
function judgmentHeld(
  held: Held,
  judgment: string,
):
  | { held: false }
  | { held: true; retracted: boolean; verdict?: Verdict; members: string[] } {
  const found = held.judgment(judgment);
  if (found === undefined) return { held: false };
  const verdict = VERDICTS.find(
    (each) =>
      `${CASCADE}${each.replace(/^./, (first) => first.toUpperCase())}` ===
      found.verdict,
  );
  return {
    held: true,
    retracted: found.retracted,
    ...(verdict === undefined ? {} : { verdict }),
    members: [...new Set(found.members)],
  };
}

/**
 * What the pod says to `proposal` before it is written: why it would refuse it, or else what the person is shown of it.
 * Nothing is written.
 */
export async function checkProposal(
  pod: Pod,
  proposal: Proposal,
  model: Model = NO_ONE,
  by?: string,
): Promise<ProposalCheck> {
  const recording = {
    model,
    subject: pod.subject,
    ...(by === undefined ? {} : { by }),
    session: randomId(),
  };
  if (proposal.kind === "entry") {
    let drafts: readonly Triple[];
    try {
      drafts = await new OxigraphStore().parse(proposal.turtle, pod.address);
    } catch (error) {
      return {
        refused: `the entry is no Turtle: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    if (drafts.length === 0) return { refused: "the entry states nothing" };
    for (const [subject] of drafts)
      if (
        subject.termType === "NamedNode" &&
        !DRAFT_SUBJECT.test(subject.value)
      )
        return {
          refused: `an entry states only of its drafts, <urn:cascade:output-0>, <urn:cascade:output-1> and so on, their versions and what follows # in their names; it states of ${subject.value}`,
        };
    const checked = await pod.checkEntry(proposedTurtle(proposal, recording));
    if (checked.refused !== undefined) return { refused: checked.refused };
    return {
      shown: entryLines(
        checked.statements ?? [],
        checked.labels ?? new Map(),
        pod.subject,
      ),
    };
  }
  let verdict: Verdict | undefined;
  let members: readonly string[];
  if (proposal.kind === "retraction") {
    const held = judgmentHeld(heldIn(pod), proposal.judgment);
    if (!held.held)
      return {
        refused: `the pod holds no judgment ${proposal.judgment} to retract`,
      };
    if (held.retracted)
      return {
        refused: `the judgment ${proposal.judgment} is already retracted`,
      };
    ({ members } = held);
    verdict = held.verdict;
  } else {
    members = proposal.members;
    const unheld = unheldMember(heldIn(pod), members);
    if (unheld !== undefined)
      return {
        refused: `${unheld} has no current version in the pod: a model proposes a judgment of records the pod holds`,
      };
  }
  const refused = await pod.checkJudgment(proposedTurtle(proposal, recording));
  if (refused !== undefined) return { refused };
  return {
    shown: members.map((member) => recordLine(heldIn(pod), member)),
    ...(verdict === undefined ? {} : { verdict }),
  };
}
