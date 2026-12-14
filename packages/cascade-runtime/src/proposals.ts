// What a model proposes to write to a pod, shown to the person and, on their yes, recorded: the Turtle a host files for
// an entry, a judgment or a retraction a model proposed, naming the model and the person who said yes (runtime/consent.feature,
// Y3). Nothing here reads or writes a pod: the tools of `pod-tools.ts` ask the person, and a host's `PodReads.write` files.
import { Refusal } from "@cascade-runtime/runtime/refusal";

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const PROV = "http://www.w3.org/ns/prov#";
const RDFS = "http://www.w3.org/2000/01/rdf-schema#";

/** What an app hands `Pod.judge` in place of the judgment's name, which the pod mints. */
export const THIS_JUDGMENT = "urn:cascade:this-judgment";

/** What the person said to a question a door asked: a yes, a no, a dismissed question, or no answer before the door stopped waiting. */
export type Answer = "yes" | "no" | "dismissed" | "unanswered";

/** The model a door is serving: named by an IRI of the door's choosing, never the runtime's, and labelled with what the door knows of it. */
export interface Model {
  readonly iri: string;
  readonly label: string;
  /** The model's version, written as `pav:version` of the model where the Turtle names it. */
  readonly version?: string;
}

/** The verdicts a model may propose, by the local name in `cascade:` that each is, lower-cased. */
export const VERDICTS = ["same", "different", "erroneous"] as const;
export type Verdict = (typeof VERDICTS)[number];

/** A write a model proposes: an entry's drafts as Turtle, a judgment of records, or the retraction of a judgment. */
export type Proposal =
  | { readonly kind: "entry"; readonly turtle: string }
  | {
      readonly kind: "judgment";
      readonly verdict: Verdict;
      readonly members: readonly string[];
    }
  | { readonly kind: "retraction"; readonly judgment: string };

/** What a host answers of a write it filed, or refused. */
export interface Written {
  /** Why the pod's rules refused it, when they did; nothing was written. */
  readonly refused?: string;
  /** The entry's session, the judgment or the retraction, by the name the pod gave it. */
  readonly id?: string;
}

/** What turns a proposal into the Turtle a host files: who proposed it, who said yes, and the session's name for an entry. */
export interface Recording {
  readonly model: Model;
  /** The pod's subject. */
  readonly subject: string;
  /**
   * Who said yes, by the IRI that names them in the pod: the subject, or the record of a related person. The subject
   * when absent.
   */
  readonly by?: string;
  /** The new name of an entry's session, a random `urn:uuid:` the host mints. */
  readonly session?: string;
}

const IRI = /^[A-Za-z][A-Za-z0-9+.-]*:[^\s<>"{}|\\^`]+$/;

/** @throws Refusal when `value` is no IRI an entry or a judgment can name. */
export function checkIri(value: unknown, at: string): asserts value is string {
  if (typeof value !== "string" || !IRI.test(value))
    throw new Refusal(`${at} must be an IRI, as the pod names it`);
}

/** A string as a Turtle literal. */
function quoted(text: string): string {
  return `"${text
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")}"`;
}

const PREFIXES = `@prefix cascade: <${CASCADE}> .
@prefix pav: <http://purl.org/pav/> .
@prefix prov: <${PROV}> .
@prefix rdfs: <${RDFS}> .
`;

/** The model as the act's file describes it: a `prov:SoftwareAgent` with its label and, when it has one, its version. */
const modelDescribed = ({ iri, label, version }: Model): string =>
  `<${iri}> a prov:SoftwareAgent ; rdfs:label ${quoted(label)}${version === undefined ? "" : ` ; pav:version ${quoted(version)}`} .
`;

/** The model's association in `cascade:ModelProposerRole`, as an act names it: the model is its one agent. */
export const proposerOf = ({ iri }: Model): string =>
  `[ <${PROV}agent> <${iri}> ; <${PROV}hadRole> <${CASCADE}ModelProposerRole> ]`;

/** The model described in an act's file, with the prefixes it is written in: appended to a file that holds `proposerOf` the model. */
export const modelFiled = (model: Model): string =>
  `${PREFIXES}${modelDescribed(model)}`;

/**
 * What a write a model proposed records, in the Turtle a host files (Y3): the act that wrote it has an association in
 * `cascade:ModelProposerRole` whose agent is the model, a `prov:SoftwareAgent` typed in the same file, and one whose
 * agent is the person who said yes, a `prov:Person`, in `cascade:PatientRole` when they are the subject and in
 * `cascade:RelatedPersonRole` when they are not. On an entry's session that association is also in `cascade:AuthorRole`,
 * the claims being theirs. The same person is the recorder, in `cascade:EntererRole`, of the entry's session, of a
 * judgment and of a retraction. A judgment is attributed to the person who said yes, and a retraction associated with
 * them, as their own are. The host adds the time, and for a
 * judgment or a retraction the name, which stands for it as `urn:cascade:this-judgment`.
 *
 * @throws Refusal when an entry's `session` is not given.
 */
export function proposedTurtle(
  proposal: Proposal,
  { model, subject, by = subject, session }: Recording,
): string {
  const capacity = by === subject ? "PatientRole" : "RelatedPersonRole";
  const association = (roles: string): string =>
    `[ prov:agent <${by}> ; prov:hadRole ${roles} ]`;
  const proposer = proposerOf(model);
  const associations = `prov:qualifiedAssociation
      ${proposer} ,
      ${association(`cascade:${capacity}`)} ,
      ${association("cascade:EntererRole")}`;
  const agents = `<${by}> a prov:Person .
${modelDescribed(model)}`;
  switch (proposal.kind) {
    case "entry":
      if (session === undefined)
        throw new Refusal("an entry's session needs a name");
      return `${proposal.turtle}
${PREFIXES}<${session}> a cascade:HandEntrySession , prov:Activity ;
  rdfs:label "entered by a model, which the person said yes to" ;
  prov:qualifiedAssociation
      ${proposer} ,
      ${association(`cascade:AuthorRole , cascade:${capacity}`)} ,
      ${association("cascade:EntererRole")} .
${agents}`;
    case "judgment":
      return `${PREFIXES}<${THIS_JUDGMENT}> a cascade:Judgment ;
  cascade:verdict cascade:${proposal.verdict.replace(/^./, (first) => first.toUpperCase())} ;
  prov:hadMember ${proposal.members.map((member) => `<${member}>`).join(" , ")} ;
  prov:wasAttributedTo <${by}> ;
  prov:wasGeneratedBy [ ${associations} ] .
${agents}`;
    case "retraction":
      return `${PREFIXES}<${THIS_JUDGMENT}> a prov:Activity ;
  prov:invalidated <${proposal.judgment}> ;
  prov:wasAssociatedWith <${by}> ;
  ${associations} .
${agents}`;
  }
}

/**
 * An entry a model makes in its own name, in the Turtle a host files: the model is the asserter of what it states, in
 * `cascade:AuthorRole`, and its recorder, in `cascade:EntererRole`, a `prov:SoftwareAgent` described in the same file
 * with its label and its `version`. It names no person, who is not asked and has not said yes.
 */
export function modelsOwnTurtle(
  entry: string,
  model: Model,
  session: string,
): string {
  return `${entry}
${PREFIXES}<${session}> a cascade:HandEntrySession , prov:Activity ;
  rdfs:label "entered by a model in its own name" ;
  prov:qualifiedAssociation
      [ prov:agent <${model.iri}> ; prov:hadRole cascade:AuthorRole ] ,
      [ prov:agent <${model.iri}> ; prov:hadRole cascade:EntererRole ] .
${modelDescribed(model)}`;
}

/** What a host found of a proposal before the person is asked, nothing written. */
export interface ProposalCheck {
  /** Why the pod would refuse it, when it would. */
  readonly refused?: string;
  /**
   * What the person is shown of it, one line each, read from the pod: an entry's statements by the vocabulary's words, or
   * each record a judgment names by what it is and where it came from.
   */
  readonly shown?: readonly string[];
  /** Who runs the pod, by IRI, when the host names them: they are the one asked, not the patient. */
  readonly runner?: string;
  /** For a retraction, the verdict of the judgment it retracts. */
  readonly verdict?: Verdict;
}

const SAID: Record<Verdict, readonly [string, string]> = {
  same: ["this record is the same thing", "these records are the same thing"],
  different: [
    "this record is a different thing",
    "these records are different things",
  ],
  erroneous: [
    "this record was entered in error",
    "these records were entered in error",
  ],
};

/** What a judgment of `verdict` over `count` records says, as a clause. */
const saying = (verdict: Verdict, count: number): string =>
  SAID[verdict][count === 1 ? 0 : 1];

/**
 * What the person is shown before they are asked: who proposes what, for which pod, and that nothing is written without
 * their yes. What a proposal holds is shown as the host read it from the pod (`shown`), never as the model wrote it.
 */
export function describeProposal(
  pod: string,
  proposal: Proposal,
  model: Model,
  {
    shown,
    verdict,
    runner,
  }: Pick<ProposalCheck, "shown" | "verdict" | "runner"> = {},
): string {
  const lines = (fallback: readonly string[]) => (shown ?? fallback).join("\n");
  let what: string;
  let after = "";
  if (proposal.kind === "entry")
    what = `to add this entry to the pod ${pod}:\n\n${lines(["(what it states could not be read here)"])}`;
  else if (proposal.kind === "judgment")
    what = `to record in the pod ${pod}, as your judgment, that ${saying(proposal.verdict, proposal.members.length)}:\n\n${lines(proposal.members.map((member) => `- ${member}`))}`;
  else {
    const says =
      verdict === undefined || shown === undefined
        ? ""
        : ` that ${saying(verdict, shown.length)}`;
    what = `to retract, in the pod ${pod}, your judgment${says}:\n\n${lines([`- ${proposal.judgment}`])}`;
    after = "\n\nRetracting a judgment sets aside what it said.";
  }
  const asked =
    runner === undefined ? "the patient" : `${runner}, who runs this pod`;
  return `${model.label} proposes ${what}${after}\n\nSay yes, as ${asked}, to write it; nothing is written otherwise.`;
}
