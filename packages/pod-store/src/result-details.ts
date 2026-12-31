import type { Database } from "@cascade-runtime/runtime";
import type { CodeInOtherSystem } from "./includes.js";
import { statesNegative } from "./negatives.js";
import { booleanValue } from "./result-value.js";
import type { ShortReferences } from "./short-references.js";
import { isNode, long, objectOf, short } from "./terms.js";

// What a member's version says of a result beyond its value in words: a value of a kind a row has no words for, the words of
// its flags, how and where it was made, and the specimen, order and images its record or its report names.

export type Row = Record<string, unknown>;

/** The statements of each subject, all of them or those of the properties named, in the order of their property and object. */
export type StatementsOf = (
  subjects: readonly string[],
  only?: readonly string[],
) => Map<string, Row[]>;

/** One thing a version says in words, in codes or in both, each part left out when it states none. */
export interface CodedShown {
  readonly text?: string;
  readonly codes?: readonly string[];
  readonly codesInOtherSystem?: readonly CodeInOtherSystem[];
}

/** A span of time that is a value: one with no `end` is still going on. */
export interface PeriodShown {
  readonly start?: string;
  readonly end?: string;
}

/**
 * A series of samples a device took (`cascade:SampledData`), each number as written. One with no `values` says
 * `traceNotSent`: the source said a trace was made and did not send it.
 */
export type SampledDataShown = {
  readonly node: string;
  readonly origin: string;
  readonly originUnit?: string;
  readonly originUnitText?: string;
  /** The milliseconds from one moment to the next. */
  readonly intervalMilliseconds: string;
  readonly factor?: string;
  readonly lowerLimit?: string;
  readonly upperLimit?: string;
  readonly dimensions: string;
} & ({ readonly values: string } | { readonly traceNotSent: true });

/** The value of a result's or a component's version of a kind a row has no words for, and the words of its flags. */
export interface ValueShown {
  readonly valueBoolean?: boolean;
  readonly valueDateTime?: string;
  readonly valueTimeOfDay?: string;
  readonly valuePeriod?: PeriodShown;
  readonly sampledData?: SampledDataShown;
  /** The words the source gave for its flags, one for each, beside the codes of `flag`. */
  readonly interpretationTexts?: readonly string[];
}

/** A record a version names: its reference left out when the pod holds no such record. */
export interface LinkedRecordShown {
  readonly record: string;
  readonly ref?: string;
}

/** A specimen a version names, with what its own current version says of it. */
export interface SpecimenShown extends LinkedRecordShown {
  readonly type?: CodedShown;
  readonly collected?: string;
  readonly status?: string;
  /** `true` for a specimen that says no, one its source entered in error. */
  readonly negative?: true;
  /** The report whose version names it, when the result's own version names none. */
  readonly report?: string;
}

/** One key image of a report: what the source says of it, and its reference to it as written. */
export interface MediaShown {
  readonly node: string;
  readonly comment?: string;
  readonly link?: string;
}

/** What `MemberIncluded` holds of the above. */
export interface DetailsShown extends ValueShown {
  readonly method?: CodedShown;
  readonly bodySite?: CodedShown;
  readonly specimenType?: CodedShown;
  readonly specimenCollected?: string;
  readonly specimens?: readonly SpecimenShown[];
  readonly basedOn?: readonly LinkedRecordShown[];
  readonly media?: readonly MediaShown[];
}

const HAS_RESULT = short("http://purl.obolibrary.org/obo/RO_0002351");
const SPECIMEN = "cascade:specimen";
const BASED_ON = "cascade:basedOn";
const MEDIA = "cascade:media";
const COLLECTED = "cascade:specimenCollectedTime";
const SAMPLED = "cascade:sampledData";
const INTERPRETED_AS = "cascade:resultInterpretationText";

/** The properties of the value kinds a member gives apart from its statements. */
export const VALUE_TERMS = [
  "cascade:resultValueBoolean",
  "cascade:resultValueDateTime",
  "cascade:resultValueTimeOfDay",
  "cascade:resultValuePeriodStart",
  "cascade:resultValuePeriodEnd",
  SAMPLED,
] as const;

/** Each thing said in words and codes, by its key: its words, its codes, and its codes with no IRI form. */
const CODED = {
  method: [
    "cascade:observationMethodText",
    "cascade:observationMethodCode",
    "cascade:observationMethodCodeInOtherSystem",
  ],
  bodySite: [
    "cascade:bodySiteText",
    "cascade:bodySiteCode",
    "cascade:bodySiteCodeInOtherSystem",
  ],
  specimenType: [
    "cascade:specimenTypeText",
    "cascade:specimenTypeCode",
    "cascade:specimenTypeCodeInOtherSystem",
  ],
} as const;

/** The kinds whose versions may state several body sites, given as `bodySites` and never as `bodySite`. */
export const MANY_SITED: readonly string[] = [
  "cascade:ProblemOrDiagnosis",
  "cascade:MedicalProcedure",
];

/** Each property of a `cascade:SampledData` node that is a number or the samples, by its key. */
const SAMPLED_DATA = {
  intervalMilliseconds: "cascade:sampleIntervalMilliseconds",
  factor: "cascade:sampledDataFactor",
  lowerLimit: "cascade:sampledDataLowerLimit",
  upperLimit: "cascade:sampledDataUpperLimit",
  dimensions: "cascade:sampledDataDimensions",
  values: "cascade:sampledDataValues",
} as const;
const ORIGIN = "cascade:sampledDataOrigin";
const ORIGIN_QUANTITY = {
  origin: "cascade:writtenValue",
  originUnit: "cascade:ucumUnit",
  originUnitText: "cascade:unitText",
} as const;

export const compared = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

export const byRecord = <T extends { readonly record: string }>(
  a: T,
  b: T,
): number => compared(a.record, b.record);

/** The first value of each property, by its key; a property with none is left out. */
export const firsts = (
  rows: readonly Row[],
  properties: Readonly<Record<string, string>>,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(properties).flatMap(([key, property]) => {
      const said = rows.find((row) => row["predicate"] === property);
      return said === undefined ? [] : [[key, objectOf(said)]];
    }),
  );

export const nodesOf = (rows: readonly Row[], property: string): string[] =>
  [
    ...new Set(
      rows
        .filter((row) => row["predicate"] === property && isNode(row))
        .map((row) => String(row["object"])),
    ),
  ].sort(compared);

export function codedOf(
  rows: readonly Row[],
  [text, code, other]: readonly [string, string, string],
): CodedShown | undefined {
  const all = (term: string) => rows.filter((row) => row["predicate"] === term);
  const words = all(text).map(objectOf).sort(compared)[0];
  const codes = all(code).filter(isNode).map(objectOf).sort(compared);
  const elsewhere = all(other)
    .map((row) => ({
      system: long(String(row["datatype"])),
      code: String(row["object"]),
    }))
    .sort((a, b) => compared(`${a.system} ${a.code}`, `${b.system} ${b.code}`));
  const shown: CodedShown = {
    ...(words === undefined ? {} : { text: words }),
    ...(codes.length === 0 ? {} : { codes }),
    ...(elsewhere.length === 0 ? {} : { codesInOtherSystem: elsewhere }),
  };
  return Object.keys(shown).length === 0 ? undefined : shown;
}

/** The details of the members of a page, each step one query for all of them, and none for a page that states none. */
export class ResultDetails {
  readonly #specimens;
  readonly #reports;

  constructor(
    db: Database,
    private readonly references: ShortReferences,
    private readonly statementsOf: StatementsOf,
  ) {
    this.#specimens = db.prepare(
      `SELECT record.iri AS record, current.version, ${statesNegative("current.version", "record.kind")} AS negative
       FROM json_each(?) wanted
       CROSS JOIN record ON record.iri = wanted.value
       CROSS JOIN current ON current.record = record.iri`,
    );
    // The reports whose current version names a result and a specimen, less those that say no: such a report says nothing of
    // the result.
    this.#reports = db.prepare(
      `SELECT DISTINCT wanted.value AS result, current.record AS report, specimen.object AS specimen
       FROM json_each(?) wanted
       CROSS JOIN other link INDEXED BY other_value ON link.predicate = '${HAS_RESULT}' AND link.object = wanted.value
       CROSS JOIN current ON current.version = link.subject
       CROSS JOIN record ON record.iri = current.record AND record.kind = 'cascade:DiagnosticReport'
       CROSS JOIN other specimen INDEXED BY other_subject ON specimen.subject = current.version
         AND specimen.predicate = '${SPECIMEN}'
       WHERE NOT ${statesNegative("current.version", "record.kind")}`,
    );
  }

  /** The values and flag words each of `subjects`, versions or component nodes, states, of the properties `asked`. */
  valuesOf(
    subjects: readonly string[],
    asked: (term: string) => boolean = () => true,
  ): Map<string, ValueShown> {
    const found = new Map<string, ValueShown>();
    const terms = [...VALUE_TERMS, INTERPRETED_AS].filter(asked);
    if (terms.length === 0) return found;
    const said = this.statementsOf(subjects, terms);
    const series = this.#sampled(
      [...said.values()].flatMap((rows) => nodesOf(rows, SAMPLED)),
    );
    for (const [subject, rows] of said) {
      const boolean = rows.find(
        (row) => row["predicate"] === "cascade:resultValueBoolean",
      );
      const period = firsts(rows, {
        start: "cascade:resultValuePeriodStart",
        end: "cascade:resultValuePeriodEnd",
      });
      const sampled = series.get(nodesOf(rows, SAMPLED)[0] ?? "");
      const texts = rows
        .filter((row) => row["predicate"] === INTERPRETED_AS)
        .map(objectOf)
        .sort(compared);
      found.set(subject, {
        ...(boolean === undefined
          ? {}
          : { valueBoolean: booleanValue(objectOf(boolean)) }),
        ...firsts(rows, {
          valueDateTime: "cascade:resultValueDateTime",
          valueTimeOfDay: "cascade:resultValueTimeOfDay",
        }),
        ...(Object.keys(period).length === 0 ? {} : { valuePeriod: period }),
        ...(sampled === undefined ? {} : { sampledData: sampled }),
        ...(texts.length === 0 ? {} : { interpretationTexts: texts }),
      });
    }
    return found;
  }

  #sampled(nodes: readonly string[]): Map<string, SampledDataShown> {
    const found = new Map<string, SampledDataShown>();
    const said = this.statementsOf(nodes);
    const origins = this.statementsOf(
      [...said.values()].flatMap((rows) => nodesOf(rows, ORIGIN)),
      Object.values(ORIGIN_QUANTITY),
    );
    for (const [node, rows] of said) {
      const { values, ...numbers } = firsts(rows, SAMPLED_DATA);
      const [origin] = nodesOf(rows, ORIGIN);
      found.set(node, {
        node: long(node),
        ...firsts(origins.get(origin ?? "") ?? [], ORIGIN_QUANTITY),
        ...numbers,
        ...(values === undefined ? { traceNotSent: true } : { values }),
      } as SampledDataShown);
    }
    return found;
  }

  /**
   * The details of each of `members`, by version, of the properties `asked`: of a result, its value; of a specimen, its own
   * type and time; of any, what its version names. A result whose version names no specimen has those of the reports that
   * name it.
   */
  of(
    members: readonly {
      readonly record: string;
      readonly version: string;
      readonly kind: string;
      readonly result: boolean;
    }[],
    asked: (term: string) => boolean,
  ): Map<string, DetailsShown> {
    const results = members.filter(({ result }) => result);
    const values = this.valuesOf(
      results.map(({ version }) => version),
      asked,
    );
    const links = [SPECIMEN, BASED_ON, MEDIA].filter(asked);
    const coded = Object.entries(CODED).filter(([, terms]) =>
      terms.some(asked),
    );
    const terms = [
      ...links,
      ...coded.flatMap(([, each]) => each),
      ...(asked(COLLECTED) ? [COLLECTED] : []),
    ];
    const said =
      terms.length === 0
        ? new Map<string, Row[]>()
        : this.statementsOf(
            members.map(({ version }) => version),
            terms,
          );
    const rowsOf = (version: string): readonly Row[] => said.get(version) ?? [];
    const fromReports = this.#fromReports(
      asked(SPECIMEN)
        ? results
            .filter(
              ({ version }) => nodesOf(rowsOf(version), SPECIMEN).length === 0,
            )
            .map(({ record }) => record)
        : [],
    );
    const linked = [...said.values()].flatMap((rows) => [
      ...nodesOf(rows, SPECIMEN),
      ...nodesOf(rows, BASED_ON),
    ]);
    const specimens = this.#specimensOf([
      ...[...said.values()].flatMap((rows) => nodesOf(rows, SPECIMEN)),
      ...[...fromReports.values()].flat().map(({ specimen }) => specimen),
    ]);
    const references =
      linked.length === 0 && fromReports.size === 0
        ? new Map<string, string>()
        : this.references.ofMany([...linked, ...specimens.keys()]);
    const recordOf = (record: string): LinkedRecordShown => {
      const ref = references.get(record);
      return { record: long(record), ...(ref === undefined ? {} : { ref }) };
    };
    const images = this.statementsOf(
      [...said.values()].flatMap((rows) => nodesOf(rows, MEDIA)),
    );
    const found = new Map<string, DetailsShown>();
    for (const { record, version, kind } of members) {
      const rows = rowsOf(version);
      const own = nodesOf(rows, SPECIMEN).map((specimen) => ({
        ...recordOf(specimen),
        ...specimens.get(specimen),
      }));
      const named = (fromReports.get(record) ?? []).map(
        ({ specimen, report }) => ({
          ...recordOf(specimen),
          ...specimens.get(specimen),
          report: long(report),
        }),
      );
      const basedOn = nodesOf(rows, BASED_ON).map(recordOf).sort(byRecord);
      const media = nodesOf(rows, MEDIA).map((node) => ({
        node: long(node),
        ...firsts(images.get(node) ?? [], {
          comment: "cascade:mediaComment",
          link: "cascade:mediaLink",
        }),
      }));
      const shown: DetailsShown = {
        ...values.get(version),
        ...Object.fromEntries(
          coded.flatMap(([key, terms]) => {
            const is =
              key === "bodySite" && MANY_SITED.includes(kind)
                ? undefined
                : codedOf(rows, terms);
            return is === undefined ? [] : [[key, is]];
          }),
        ),
        ...firsts(rows, { specimenCollected: COLLECTED }),
        ...(own.length + named.length === 0
          ? {}
          : { specimens: [...own, ...named].sort(byRecord) }),
        ...(basedOn.length === 0 ? {} : { basedOn }),
        ...(media.length === 0 ? {} : { media }),
      };
      if (Object.keys(shown).length > 0) found.set(version, shown);
    }
    return found;
  }

  #fromReports(
    results: readonly string[],
  ): Map<string, { readonly specimen: string; readonly report: string }[]> {
    const found = new Map<string, { specimen: string; report: string }[]>();
    if (results.length === 0) return found;
    for (const row of this.#reports.all(JSON.stringify(results))) {
      const result = String(row["result"]);
      found.set(result, [
        ...(found.get(result) ?? []),
        { specimen: String(row["specimen"]), report: String(row["report"]) },
      ]);
    }
    return found;
  }

  /** What the current version of each specimen the pod holds says of it. */
  #specimensOf(
    records: readonly string[],
  ): Map<string, Omit<SpecimenShown, keyof LinkedRecordShown | "report">> {
    const found = new Map<
      string,
      Omit<SpecimenShown, keyof LinkedRecordShown | "report">
    >();
    if (records.length === 0) return found;
    const held = this.#specimens.all(JSON.stringify([...new Set(records)]));
    const said = this.statementsOf(
      held.map((row) => String(row["version"])),
      [...CODED.specimenType, COLLECTED, "cascade:workflowStatus"],
    );
    for (const row of held) {
      const rows = said.get(String(row["version"])) ?? [];
      const type = codedOf(rows, CODED.specimenType);
      found.set(String(row["record"]), {
        ...(type === undefined ? {} : { type }),
        ...firsts(rows, {
          collected: COLLECTED,
          status: "cascade:workflowStatus",
        }),
        ...(row["negative"] === 1 ? { negative: true as const } : {}),
      });
    }
    return found;
  }
}
