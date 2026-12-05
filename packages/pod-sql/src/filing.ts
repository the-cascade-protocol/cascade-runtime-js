/**
 * Filing a note, a judgment or a retraction: the checks of `judgmentFiled` (packages/runtime/src/shown.ts) that read
 * the pod, each as one lookup on `statement` by an IRI the write already holds, then the write and the refresh.
 *
 * Ported:
 * - the name is taken (`nameTaken`): the pod holds the name as another of judgment, note and retraction, or as
 *   something that is none of them;
 * - a matcher's judgment is replaced or retracted (`matcherJudgmentTouched`): the target carries
 *   `cascade:matcherRule`;
 * - a machine's basis is a person's (`basisRefused`): the types the pod holds of the judgment's authors, a lookup,
 *   and then the rule of `cascade:MachineBasisShape` written out here in place of the shape, since it is three
 *   lines. It reads no `rdfs:subClassOf`, which the pod does not hold: an author typed only as a subclass of
 *   `prov:SoftwareAgent` is refused here and passes the shape;
 * - a member is a finding for review, or, for an Acknowledged, a version, a revision, a judgment or a matcher
 *   judgment assertion (`memberRefused`);
 * - the documents a member was shown from (`documentsShownFrom`), read through `current`: the judgment's own
 *   `prov:wasDerivedFrom` are dropped and, for a verdict that says something of its members' versions, the pod's are
 *   written.
 *
 * Left out, because they read nothing of the pod:
 * - a note's or a retraction's target, or a judgment's member, is a view entry: a test of the IRI's start;
 * - a member is no IRI: a test of the term;
 * - only an Acknowledged names a kind of warning, it names one the vocabulary knows, and an Acknowledged of a pair
 *   kind names two records: these read the vocabulary's list of kinds and count the write's own triples;
 * - every other SHACL shape.
 */
import { iri, type Triple } from "@cascade-runtime/runtime";
import type { PodSql } from "./index.js";
import { long, short } from "./terms.js";

const MACHINE_BASES = new Set([
  "cascade:SameDemographics",
  "cascade:PortalAuthenticated",
  "cascade:RelatedPersonConnection",
]);
/** The verdicts that say something of their members' versions. */
const SEEN = new Set([
  "cascade:Same",
  "cascade:Different",
  "cascade:Erroneous",
  "cascade:Acknowledged",
]);
const DERIVED_FROM = "http://www.w3.org/ns/prov#wasDerivedFrom";

const NAME = `SELECT
  EXISTS (SELECT 1 FROM statement WHERE s = :iri AND p = 'rdf:type' AND o = 'cascade:Judgment') AS judgment,
  EXISTS (SELECT 1 FROM statement WHERE s = :iri AND p = 'rdf:type' AND o = 'oa:Annotation') AS note,
  EXISTS (SELECT 1 FROM statement WHERE s = :iri AND p = 'prov:invalidated') AS retraction,
  EXISTS (SELECT 1 FROM statement WHERE s = :iri) AS stated`;
const MATCHERS =
  "SELECT 1 FROM statement WHERE s = ? AND p = 'cascade:matcherRule' LIMIT 1";
const TYPES = "SELECT o FROM statement WHERE s = ? AND p = 'rdf:type'";
const FINDING =
  "SELECT 1 FROM statement WHERE s = ? AND p = 'rdf:type' AND o = 'cascade:FindingForReview'";
const DERIVED = `SELECT
  EXISTS (SELECT 1 FROM statement WHERE s = :iri AND p = 'prov:specializationOf') AS version,
  EXISTS (SELECT 1 FROM statement WHERE s = :iri AND p = 'rdf:type' AND o = 'cascade:Revision') AS revision,
  EXISTS (SELECT 1 FROM statement WHERE s = :iri AND p = 'rdf:type' AND o = 'cascade:Judgment') AS judgment,
  EXISTS (SELECT 1 FROM statement WHERE s = :iri AND p = 'rdf:type' AND o = 'cascade:MatcherJudgmentAssertion') AS assertion`;
/** Of a record, the documents its current revision was derived from; of a revision, its own. */
const SHOWN_FROM = `SELECT document.o AS document
  FROM current JOIN statement document ON document.s = current.revision AND document.p = 'prov:wasDerivedFrom'
  WHERE current.record = :iri AND document.o_type = ''
  UNION
  SELECT document.o FROM statement document
  WHERE document.s = :iri AND document.p = 'prov:wasDerivedFrom' AND document.o_type = ''
    AND EXISTS (SELECT 1 FROM statement WHERE s = :iri AND p = 'cascade:version')`;

/** A triple as the checks read it: its IRIs short, and whether its object is an IRI. */
interface Read {
  readonly s: string;
  readonly p: string;
  readonly o: string;
  readonly named: boolean;
}

function nameTaken(
  store: PodSql,
  name: string,
  kind: "judgment" | "note" | "retraction",
): string | undefined {
  const [row] = store.rows(NAME, { iri: name });
  const is = (column: string): boolean => row?.[column] === 1;
  const other = (["judgment", "note", "retraction"] as const).some(
    (each) => each !== kind && is(each),
  );
  return is("stated") && (!is(kind) || other)
    ? `${long(name)} is the name of something else in the pod already: a judgment is named with an IRI nothing else has`
    : undefined;
}

function matcherJudgmentTouched(
  store: PodSql,
  read: readonly Read[],
): string | undefined {
  for (const { p, o, named } of read) {
    if (!named || (p !== "dct:replaces" && p !== "prov:invalidated")) continue;
    if (store.rows(MATCHERS, o).length > 0)
      return `${long(o)} is a matcher's judgment: a person ${p === "dct:replaces" ? "replaces" : "retracts"} no matcher's judgment, and files a Same or a Different over its members instead`;
  }
  return undefined;
}

/** `cascade:MachineBasisShape`: a judgment with a machine's basis has an author, each a software agent and no person. */
function basisRefused(
  store: PodSql,
  read: readonly Read[],
  judgment: string,
): string | undefined {
  const of = (subject: string, predicate: string): string[] =>
    read.flatMap(({ s, p, o }) =>
      s === subject && p === predicate ? [o] : [],
    );
  if (!of(judgment, "cascade:basis").some((basis) => MACHINE_BASES.has(basis)))
    return undefined;
  const authors = read.filter(
    ({ s, p }) => s === judgment && p === "prov:wasAttributedTo",
  );
  const machines = authors.every(({ o, named }) => {
    const types = new Set([
      ...of(o, "rdf:type"),
      ...(named ? store.rows(TYPES, o).map((row) => String(row.o)) : []),
    ]);
    return types.has("prov:SoftwareAgent") && !types.has("prov:Person");
  });
  return authors.length > 0 && machines
    ? undefined
    : `${long(judgment)} is refused: A judgment whose basis is cascade:SameDemographics, cascade:PortalAuthenticated or cascade:RelatedPersonConnection is a software agent's: it is attributed to an agent typed prov:SoftwareAgent and never prov:Person, and a person's About has the basis cascade:OwnerStatement.`;
}

function memberRefused(
  store: PodSql,
  members: readonly string[],
  acknowledged: boolean,
): string | undefined {
  for (const member of members) {
    if (store.rows(FINDING, member).length > 0)
      return `${long(member)} is a finding for review: a judgment never names one, whose name the pod derives, and names what it is about instead`;
    if (!acknowledged) continue;
    const [row] = store.rows(DERIVED, { iri: member });
    for (const [column, what] of [
      ["version", "a version"],
      ["revision", "a revision"],
      ["judgment", "a judgment"],
      ["assertion", "a matcher judgment assertion"],
    ] as const)
      if (row?.[column] === 1)
        return `${long(member)} is ${what}: an Acknowledged names records, documents or acts, never ${what}`;
  }
  return undefined;
}

/**
 * Files what one file states, a note, a judgment or a retraction: the reason the pod refuses it, and then nothing is
 * written; else its statements are added and the current revision of the records it states a revision of is worked
 * out again, in one transaction.
 */
export function fileStatement(
  store: PodSql,
  path: string,
  triples: readonly Triple[],
): { refused?: string } {
  // The file's blank nodes under a label no IRI and no kept blank node has, so that no lookup finds one in the pod.
  const read: Read[] = triples.map(([s, p, o]) => ({
    s: s.termType === "BlankNode" ? `_:new.${s.value}` : short(s.value),
    p: short(p.value),
    o:
      o.termType === "NamedNode"
        ? short(o.value)
        : o.termType === "BlankNode"
          ? `_:new.${o.value}`
          : "",
    named: o.termType === "NamedNode",
  }));
  const subjectOf = (predicate: string, object?: string): string | undefined =>
    read.find(
      ({ s, p, o, named }) =>
        p === predicate &&
        !s.startsWith("_:") &&
        (object === undefined || (named && o === object)),
    )?.s;
  const judgment = subjectOf("rdf:type", "cascade:Judgment");
  const note = subjectOf("rdf:type", "oa:Annotation");
  const name = judgment ?? note ?? subjectOf("prov:invalidated");
  const members =
    judgment === undefined
      ? []
      : read.flatMap(({ s, p, o, named }) =>
          s === judgment && p === "prov:hadMember" && named ? [o] : [],
        );
  const verdicts = read.flatMap(({ s, p, o }) =>
    s === judgment && p === "cascade:verdict" ? [o] : [],
  );
  const refused =
    (name !== undefined
      ? nameTaken(
          store,
          name,
          judgment !== undefined
            ? "judgment"
            : note !== undefined
              ? "note"
              : "retraction",
        )
      : undefined) ??
    matcherJudgmentTouched(store, read) ??
    (judgment !== undefined
      ? (basisRefused(store, read, judgment) ??
        memberRefused(
          store,
          members,
          verdicts.includes("cascade:Acknowledged"),
        ))
      : undefined);
  if (refused !== undefined) return { refused };
  let filed = triples;
  if (judgment !== undefined) {
    const subject = iri(long(judgment));
    filed = triples.filter(
      ([s, p]) => !(s.value === subject.value && p.value === DERIVED_FROM),
    );
    if (verdicts.some((verdict) => SEEN.has(verdict))) {
      const documents = new Set(
        members.flatMap((member) =>
          store
            .rows(SHOWN_FROM, { iri: member })
            .map((row) => String(row.document))
            .filter((document) => !document.startsWith("_:")),
        ),
      );
      filed = [
        ...filed,
        ...[...documents].map((document): Triple => [
          subject,
          iri(DERIVED_FROM),
          iri(long(document)),
        ]),
      ];
    }
  }
  store.written(path, filed);
  return {};
}
