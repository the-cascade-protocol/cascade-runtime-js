import { notKnownOf, type NotKnownShown } from "./family-details.js";
import type { CodeInOtherSystem } from "./includes.js";
import {
  held,
  pooledOf,
  type PooledShown,
  saidAs,
  typed,
} from "./record-details.js";
import {
  firsts,
  type LinkedRecordShown,
  nodesOf,
  type Row,
  type StatementsOf,
} from "./result-details.js";
import type { ShortReferences } from "./short-references.js";
import { long } from "./terms.js";

// Who took a part in what a version, a document's header or a profile states: each participant node
// (cascade:HealthcareParticipant) as it states it (the vocabulary's api/entry.schema.json, `participant`). The link
// that reaches a node says which part it was, so no reader here words one part as another.

export interface ParticipantShown {
  readonly node: string;
  /** A person's name as written, or one the source does not say is an organization's. */
  readonly name?: string;
  readonly practitioner?: LinkedRecordShown;
  /** The organization that took the part, or that the person took it for. */
  readonly organization?: LinkedRecordShown;
  readonly organizationName?: string;
  readonly types?: readonly CodeInOtherSystem[];
  readonly specialty?: PooledShown;
  readonly periodStart?: string;
  readonly periodEnd?: string;
  readonly notKnown?: readonly NotKnownShown[];
}

const PRACTITIONER = "cascade:participantPractitioner";
const ORGANIZATION = "cascade:participantOrganization";
const ABSENT = "cascade:valueAbsentForReason";

/** Each of the participant nodes `nodes` as it states itself, by node: a query for them, one for what they say is absent. */
export function participantsShown(
  nodes: readonly string[],
  statementsOf: StatementsOf,
  references: ShortReferences,
): Map<string, ParticipantShown> {
  const found = new Map<string, ParticipantShown>();
  if (nodes.length === 0) return found;
  const said = statementsOf([...new Set(nodes)]);
  const rows = [...said.values()];
  const absences = rows.flatMap((each) => nodesOf(each, ABSENT));
  const absent: ReadonlyMap<string, readonly Row[]> =
    absences.length === 0 ? new Map() : statementsOf(absences);
  const refs = references.ofMany(
    rows.flatMap((each) => [
      ...nodesOf(each, PRACTITIONER),
      ...nodesOf(each, ORGANIZATION),
    ]),
  );
  const linked = (
    of: readonly Row[],
    term: string,
  ): LinkedRecordShown | undefined => {
    const [record] = nodesOf(of, term);
    if (record === undefined) return undefined;
    const ref = refs.get(record);
    return { record: long(record), ...(ref === undefined ? {} : { ref }) };
  };
  for (const node of nodes) {
    const of = said.get(node) ?? [];
    const { periodStart, periodEnd, name, organizationName } = firsts(of, {
      name: "foaf:name",
      organizationName: "cascade:participantOrganizationName",
      periodStart: "cascade:participantPeriodStart",
      periodEnd: "cascade:participantPeriodEnd",
    });
    found.set(node, {
      node: long(node),
      ...held("name", name),
      ...held("practitioner", linked(of, PRACTITIONER)),
      ...held("organization", linked(of, ORGANIZATION)),
      ...held("organizationName", organizationName),
      ...held("types", typed(of, "cascade:participantTypeCode")),
      ...held("specialty", pooledOf(of, saidAs("specialty"))),
      ...held("periodStart", periodStart),
      ...held("periodEnd", periodEnd),
      ...held("notKnown", notKnownOf(of, absent)),
    });
  }
  return found;
}

/** A part several may take, and a part one takes, by the key a member, a document or a profile gives it under. */
export type ParticipantLists = Readonly<Record<string, string>>;

/**
 * The participants `rows` link: of each key of `lists` every one, in the order of their names, and of each of `ones`
 * the first. A key with none is left out.
 */
export function partsOf(
  rows: readonly Row[],
  lists: ParticipantLists,
  ones: ParticipantLists,
  shown: ReadonlyMap<string, ParticipantShown>,
): Record<string, ParticipantShown | ParticipantShown[]> {
  const of = (term: string) =>
    nodesOf(rows, term).flatMap((node) => shown.get(node) ?? []);
  return Object.fromEntries([
    ...Object.entries(lists).flatMap(([key, term]) => {
      const all = of(term);
      return all.length === 0 ? [] : [[key, all] as const];
    }),
    ...Object.entries(ones).flatMap(([key, term]) => {
      const [first] = of(term);
      return first === undefined ? [] : [[key, first] as const];
    }),
  ]);
}

/** The parts a note or a document may name, on a note's version or on a kept document's header. */
export const DOCUMENT_LISTS = {
  authors: "cascade:author",
  authenticators: "cascade:authenticator",
  informationSources: "cascade:informationSource",
  intendedRecipients: "cascade:intendedRecipient",
  documentedServicePerformers: "cascade:documentedServicePerformer",
} as const;

export const DOCUMENT_ONES = {
  legalAuthenticator: "cascade:legalAuthenticator",
  custodian: "cascade:custodian",
  dataEnterer: "cascade:dataEnterer",
} as const;
