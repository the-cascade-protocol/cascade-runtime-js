import { codeIri, type Database } from "@cascade-runtime/runtime";
import { workOutExport } from "./export.js";
import { lifecycle as lifecycleOf } from "./medications.js";
import { long } from "./terms.js";

// What a screen reads of each entry beyond its list fields: a lab result's value and unit, a medication's dates and
// code, and which reference tables joined an entry. Each is read from the entry's lead's current version, as the
// entry's own fields are (src/entry-rows.ts).

const RXNORM = "https://ns.cascadeprotocol.org/codes/rxnorm/";

/** A lab result entry: its lead's current version's test, code, value, unit, time and status. */
export type LabResult = {
  readonly entry: string;
  readonly lead: string;
  readonly test?: string;
  readonly code?: string;
  readonly value?: string;
  readonly unit?: string;
  readonly performed?: string;
  readonly status?: string;
};

/** A medication entry: its lead's current version's name, code, status, lifecycle (L1) and dates. */
export type MedicationHistory = {
  readonly entry: string;
  readonly lead: string;
  readonly medication?: string;
  /** The code the source selected, else the one RxNorm code it states, as an IRI; none for two or more. */
  readonly code?: string;
  readonly status?: string;
  readonly lifecycle?: string;
  readonly started?: string;
  readonly written?: string;
  readonly ended?: string;
};

/** An entry and a reference table version a counting matcher Same cited while joining one of its records. */
export interface JoinedBy {
  readonly entry: string;
  readonly used: string;
}

/** The first statement of each property, `property` to a column. */
const pick = (column: string, property: string) =>
  `MIN(CASE WHEN said.predicate = '${property}' THEN said.object END) AS ${column}`;

/** A value of the node the version states by `via`: the quantity, ratio parts or range ends of a result. */
const nested = (column: string, via: string, property: string) =>
  `(SELECT value.object FROM other node JOIN other value ON value.subject = node.object AND value.predicate = '${property}'
    WHERE node.subject = current.version AND node.predicate = '${via}' ORDER BY value.object LIMIT 1) AS ${column}`;

/** A row's columns that hold a value, the others left out. */
function present<T>(row: Record<string, unknown>): T {
  return Object.fromEntries(
    Object.entries(row)
      .filter(([, value]) => value !== null && value !== undefined)
      .map(([key, value]) => [key, String(value)]),
  ) as T;
}

/** A judgment of the pod, and whether each lens counts it. */
export interface LensCount {
  readonly judgment: string;
  readonly everyday: boolean;
  readonly export: boolean;
}

export class Facts {
  readonly #labs;
  readonly #medications;
  readonly #joinedBy;

  constructor(readonly db: Database) {
    this.#labs = db.prepare(
      `SELECT entry.iri AS entry, entry.lead,
              ${pick("test", "cascade:testName")}, ${pick("code", "cascade:testCode")},
              ${pick("text", "cascade:resultValueText")}, ${pick("textUnit", "cascade:resultUnitText")},
              ${nested("written", "cascade:resultQuantity", "cascade:writtenValue")},
              ${nested("comparator", "cascade:resultQuantity", "cascade:quantityComparator")},
              ${nested("unitText", "cascade:resultQuantity", "cascade:unitText")},
              ${nested("ucumUnit", "cascade:resultQuantity", "cascade:ucumUnit")},
              ${nested("numerator", "cascade:resultRatioNumerator", "cascade:writtenValue")},
              ${nested("denominator", "cascade:resultRatioDenominator", "cascade:writtenValue")},
              ${nested("low", "cascade:resultValueRangeLow", "cascade:writtenValue")},
              ${nested("high", "cascade:resultValueRangeHigh", "cascade:writtenValue")},
              ${pick("performed", "cascade:resultClinicallyRelevantTime")}, ${pick("status", "cascade:workflowStatus")}
       FROM entry
       JOIN current ON current.record = entry.lead
       LEFT JOIN other said ON said.subject = current.version
       WHERE entry.kind = 'cascade:LaboratoryTestResult'
       GROUP BY entry.iri
       ORDER BY COALESCE(SUBSTR(performed, 1, 10), '') DESC, COALESCE(performed, '') DESC, test, entry.iri`,
    );
    this.#medications = db.prepare(
      `SELECT entry.iri AS entry, entry.lead,
              ${pick("medication", "cascade:drugName")}, ${pick("status", "cascade:workflowStatus")},
              ${pick("started", "cascade:medicationUseStartDate")}, ${pick("written", "cascade:prescriptionWrittenDate")},
              ${pick("ended", "cascade:medicationUseEndDate")}, ${pick("selected", "cascade:userSelectedCode")},
              COUNT(DISTINCT CASE WHEN said.predicate = 'cascade:rxNormCode' THEN said.object END) AS codes,
              ${pick("rxnorm", "cascade:rxNormCode")}
       FROM entry
       JOIN current ON current.record = entry.lead
       LEFT JOIN other said ON said.subject = current.version
       WHERE entry.kind = 'cascade:PrescribedOrReportedMedication'
       GROUP BY entry.iri
       ORDER BY medication, entry.iri`,
    );
    this.#joinedBy = db.prepare(
      `SELECT DISTINCT member.entry, cited.source AS used
       FROM counting_judgment judgment
       JOIN judgment_member joined ON joined.judgment = judgment.iri
       JOIN entry_member member ON member.record = joined.member
       JOIN judgment_derived_from cited ON cited.judgment = judgment.iri
       JOIN version ON version.iri = cited.source
       WHERE judgment.verdict = 'cascade:Same' AND judgment.attributed_to = 'cascade:CascadeMatcher'
         AND EXISTS (SELECT 1 FROM other kind WHERE kind.subject = version.record AND kind.predicate = 'cascade:tableKind')
       ORDER BY member.entry, cited.source`,
    );
  }

  /** Every lab result entry, the latest first; given `code` (a LOINC IRI), that test's alone. */
  labResults({ code }: { readonly code?: string } = {}): LabResult[] {
    return this.#labs
      .all()
      .map((row) => {
        const {
          text,
          textUnit,
          written,
          comparator,
          unitText,
          ucumUnit,
          numerator,
          denominator,
          low,
          high,
          ...rest
        } = row;
        // The value and unit as the vocabulary's lab results view gives them: a quantity (with its comparator), else a
        // ratio, else a range, else the result as text; the quantity's unit as written, else its UCUM unit, else the
        // text's.
        const value =
          written !== null
            ? `${comparator ?? ""}${String(written)}`
            : numerator !== null && denominator !== null
              ? `${String(numerator)}:${String(denominator)}`
              : low !== null && high !== null
                ? `${String(low)}-${String(high)}`
                : low !== null
                  ? `>=${String(low)}`
                  : high !== null
                    ? `<=${String(high)}`
                    : text;
        return present<LabResult>({
          ...rest,
          value,
          unit: unitText ?? ucumUnit ?? textUnit,
          entry: long(String(rest["entry"])),
          lead: long(String(rest["lead"])),
        });
      })
      .filter((row) => code === undefined || row.code === code);
  }

  /** Every medication entry, by name. */
  medicationHistory(): MedicationHistory[] {
    return this.#medications.all().map((row) => {
      const { selected, rxnorm, codes, ...rest } = row;
      // The code the source selected when it is an RxNorm code, else the one RxNorm code it states, a literal read as
      // that code's IRI, as `pod/My medication history` gives it.
      const asIri = (value: unknown): string =>
        String(value).includes("://")
          ? long(String(value))
          : codeIri(RXNORM, String(value));
      const chosen =
        selected === null || selected === undefined ? null : asIri(selected);
      const code =
        chosen !== null && chosen.startsWith(RXNORM)
          ? chosen
          : Number(codes) === 1 && rxnorm !== null && rxnorm !== undefined
            ? asIri(rxnorm)
            : null;
      return present<MedicationHistory>({
        ...rest,
        entry: long(String(rest["entry"])),
        lead: long(String(rest["lead"])),
        lifecycle: long(
          lifecycleOf(
            rest["status"] === null ? undefined : String(rest["status"]),
          ),
        ),
        code,
      });
    });
  }

  /** The reference table versions that joined each entry's records (`tables/joined-by.rq`). */
  joinedBy(): JoinedBy[] {
    return this.#joinedBy.all().map((row) => ({
      entry: long(String(row["entry"])),
      used: long(String(row["used"])),
    }));
  }

  /**
   * Every judgment of the pod and whether each lens counts it: the everyday lens, kept up at each write, and the export
   * lens (the vocabulary's queries/lenses/export.rq), worked out over the whole store first.
   */
  exportLens(): LensCount[] {
    workOutExport(this.db);
    return this.db
      .prepare(
        `SELECT judgment.iri,
                EXISTS (SELECT 1 FROM counting_judgment c WHERE c.iri = judgment.iri) AS everyday,
                EXISTS (SELECT 1 FROM export_judgment e WHERE e.iri = judgment.iri) AS export
         FROM judgment ORDER BY judgment.iri`,
      )
      .all()
      .map((row) => ({
        judgment: long(String(row["iri"])),
        everyday: Number(row["everyday"]) === 1,
        export: Number(row["export"]) === 1,
      }));
  }
}
