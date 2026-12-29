import { EntryRows, newPodStore } from "../src/node.js";
import { loadTurtle, workOutAll } from "./derived.js";
import type { PodStore } from "../src/index.js";

/**
 * A store holding `count` lab results, cycling through the four shapes of a result's value (a quantity
 * with a comparator, a ratio, a range and plain text), everything worked out. Result `n` is the record `urn:x:r<n>`.
 * `ranges` gives two results of every three a reference range, one normal range for everyone (a node of the version): a low bound with a unit as written and a high bound with
 * a UCUM unit alone. `store` is the store they are loaded into, a new one when not given. `reports` adds that many reports: report `k` is `urn:x:p<k>`, named "Panel k", and names the ten
 * results `10k` to `10k + 9`, with `urn:x:nowhere` among them for report 0.
 */
export async function labsStore(
  count: number,
  {
    ranges = false,
    reports = 0,
    store = newPodStore(),
  }: {
    readonly ranges?: boolean;
    readonly reports?: number;
    /** The store to fill, when it is not an ordinary one. */
    readonly store?: PodStore;
  } = {},
): Promise<PodStore> {
  const result = (n: number): string => {
    const stated = [
      `cascade:resultQuantity :q${n}`,
      `cascade:resultRatioNumerator :n${n} ; cascade:resultRatioDenominator :d${n}`,
      `cascade:resultValueRangeLow :lo${n} ; cascade:resultValueRangeHigh :hi${n}`,
      `cascade:resultValueText "negative" ; cascade:resultUnitText "qual"`,
    ][n % 4];
    const nodes = [
      `:q${n} cascade:writtenValue "${n}.5" ; cascade:quantityComparator "<" ; cascade:unitText "mg/dl" ; cascade:ucumUnit "mg/dL" .`,
      `:n${n} cascade:writtenValue "${n}" . :d${n} cascade:writtenValue "80" .`,
      `:lo${n} cascade:writtenValue "${n}" . :hi${n} cascade:writtenValue "${n + 9}" .`,
      "",
    ][n % 4];
    const bounded = ranges && n % 3 !== 2;
    return `:r${n} a cascade:LaboratoryTestResult .
      :r${n}V prov:specializationOf :r${n} ; cascade:patient :subject ; cascade:testName "Test ${n % 40}" ;
        cascade:testCode <http://loinc.org/rdf#${1000 + (n % 40)}-1> ; ${stated} ;
        ${bounded ? `cascade:referenceRange :rr${n} ;` : ""}
        cascade:resultClinicallyRelevantTime "2025-01-01T00:00:00Z"^^xsd:dateTime ; cascade:workflowStatus "final" ;
        ${n % 4 === 0 ? 'cascade:resultInterpretationCode "H"' : 'cascade:resultInterpretationCode "N" , "A"'} .
      ${nodes}
      ${bounded ? `:rr${n} cascade:referenceRangeLow :rl${n} ; cascade:referenceRangeHigh :rh${n} . :rl${n} cascade:writtenValue "${n % 7}" ; cascade:unitText "mg/dl" . :rh${n} cascade:writtenValue "${(n % 7) + 10}" ; cascade:ucumUnit "mg/dL" .` : ""}
      :r${n}Revision a cascade:Revision ; cascade:revisionOf :r${n} ; cascade:version :r${n}V ;
        cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`;
  };
  const report = (k: number): string => `:p${k} a cascade:DiagnosticReport .
      :p${k}V prov:specializationOf :p${k} ; cascade:patient :subject ; cascade:reportName "Panel ${k}" ;
        <http://purl.obolibrary.org/obo/RO_0002351> ${[...Array(10).keys()].map((i) => `:r${k * 10 + i}`).join(" , ")}${k === 0 ? " , :nowhere" : ""} .
      :p${k}Revision a cascade:Revision ; cascade:revisionOf :p${k} ; cascade:version :p${k}V ;
        cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`;
  await loadTurtle(
    store,
    "results.ttl",
    `:subject a cascade:Subject .\n${Array.from({ length: count }, (_, n) => result(n)).join("\n")}
${Array.from({ length: reports }, (_, k) => report(k)).join("\n")}`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  return store;
}
