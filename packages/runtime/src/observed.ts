// When a source is taken to have said a revision's state, and what that rests on (runtime/currency.feature, C1).
import type { Graph } from "./graph.js";
import { inUtc } from "./names.js";
import { type Literal, literal, type Term, XSD } from "./rdf.js";

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";

/** The concepts of cascade:ObservedAsOfBases, each by the word a read gives it, its skos:notation. */
export const OBSERVED_AS_OF_BASES = {
  "document-created": `${CASCADE}ObservedFromDocumentCreated`,
  "source-changed": `${CASCADE}ObservedFromSourceChanged`,
  answered: `${CASCADE}ObservedFromAnswered`,
  gathered: `${CASCADE}ObservedFromGathered`,
  retrieved: `${CASCADE}ObservedFromRetrieved`,
  received: `${CASCADE}ObservedFromReceived`,
  "import-started": `${CASCADE}ObservedFromImportStarted`,
  "entry-session-started": `${CASCADE}ObservedFromEntrySessionStarted`,
  "connect-started": `${CASCADE}ObservedFromConnectStarted`,
} as const;

export type ObservedAsOfBasis = keyof typeof OBSERVED_AS_OF_BASES;

export interface Observed {
  /** `cascade:observedAsOf`, a ranking key. */
  readonly time: Term;
  readonly basis: ObservedAsOfBasis;
  /** Of a document's creation time, the earliest instant it can be, which A19 counts days from and nothing ranks by. */
  readonly earliest?: Term;
}

const ZONE = "(Z|[+-]\\d\\d:\\d\\d)?";

/** Each datatype a creation time may have, its form, what makes its clock time the period's first instant, and the zone of one that states none. */
const CREATED: readonly (readonly [string, RegExp, string, string])[] = [
  ["gYear", new RegExp(`^(\\d{4})${ZONE}$`), "-01-01T00:00:00", "-12:00"],
  [
    "gYearMonth",
    new RegExp(`^(\\d{4}-\\d\\d)${ZONE}$`),
    "-01T00:00:00",
    "-12:00",
  ],
  [
    "date",
    new RegExp(`^(\\d{4}-\\d\\d-\\d\\d)${ZONE}$`),
    "T00:00:00",
    "-12:00",
  ],
  [
    "dateTime",
    new RegExp(
      `^(\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d(?:\\.\\d+)?)${ZONE}$`,
    ),
    "",
    "Z",
  ],
];

/** Whether the term is an `xsd:dateTime` that states a time zone from -14:00 to +14:00 and falls in UTC within the years 0001 to 9999 (`inUtc` throws on any other). */
export function zonedDateTime(term: Term): term is Literal {
  if (term.termType !== "Literal" || term.datatype.value !== `${XSD}dateTime`)
    return false;
  try {
    inUtc(term.value);
    return true;
  } catch {
    return false;
  }
}

/**
 * A `dct:created` as it ranks: a year, a month or a day at its start, at -12:00 where it states no zone, so that a day
 * ranks after every time of the day before, wherever that was; a time with no zone as in UTC. None for a value of no
 * datatype or form a creation time has.
 */
export function rankedCreation(created: Term): Literal | undefined {
  return creationAt(created);
}

/** The earliest instant a `dct:created` can be: as it ranks, but at +14:00 where it states no zone. */
export function earliestCreation(created: Term): Literal | undefined {
  return creationAt(created, "+14:00");
}

function creationAt(created: Term, unzoned?: string): Literal | undefined {
  if (created.termType !== "Literal") return undefined;
  for (const [datatype, form, rest, zone] of CREATED) {
    if (created.datatype.value !== `${XSD}${datatype}`) continue;
    const parts = form.exec(created.value);
    if (parts === null) return undefined;
    const ranked = literal(
      `${parts[1]}${rest}${parts[2] ?? unzoned ?? zone}`,
      `${XSD}dateTime`,
    );
    return zonedDateTime(ranked) ? ranked : undefined;
  }
  return undefined;
}

/**
 * The observation time of a revision read from `documents`, with its basis: the first there is of a document's creation
 * time, the source's own change time, the document's answered, gathered, retrieval and received times, else the start of
 * the import. `changed` are the change times the revision carries.
 */
export function observedIn(
  graph: Graph,
  documents: readonly Term[],
  changed: readonly Term[],
  importStarted: Term,
): Observed {
  const stated = (property: string): Term[] =>
    documents.flatMap((document) => graph.objects(document, property));
  const created = stated("http://purl.org/dc/terms/created").find(
    (each) => rankedCreation(each) !== undefined,
  );
  const made = created === undefined ? undefined : rankedCreation(created);
  const earliest =
    created === undefined ? undefined : earliestCreation(created);
  if (made !== undefined)
    return {
      time: made,
      basis: "document-created",
      ...(earliest === undefined ? {} : { earliest }),
    };
  const ranked: readonly (readonly [ObservedAsOfBasis, readonly Term[]])[] = [
    ["source-changed", changed],
    ["answered", stated(`${CASCADE}answeredAsOf`)],
    ["gathered", stated(`${CASCADE}gatheredOn`)],
    ["retrieved", stated("http://purl.org/pav/retrievedOn")],
    ["received", stated(`${CASCADE}receivedOn`)],
  ];
  for (const [basis, [time]] of ranked)
    if (time !== undefined) return { time, basis };
  return { time: importStarted, basis: "import-started" };
}

/** The basis whose concept the IRI is; none for any other. */
export function observedAsOfBasis(
  concept: string,
): ObservedAsOfBasis | undefined {
  return (Object.keys(OBSERVED_AS_OF_BASES) as ObservedAsOfBasis[]).find(
    (basis) => OBSERVED_AS_OF_BASES[basis] === concept,
  );
}

/**
 * Whether the basis is the writer's own clock (runtime/arrivals.feature, A19). A retrieval time is too, when its
 * document is of a live pull, which only its arrival knows.
 */
export function isWritersClock(basis: ObservedAsOfBasis): boolean {
  return (
    basis === "import-started" ||
    basis === "entry-session-started" ||
    basis === "connect-started"
  );
}
