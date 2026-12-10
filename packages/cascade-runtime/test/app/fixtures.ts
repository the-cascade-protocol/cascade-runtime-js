// What the tests of `said.ts` share: a table series, and the ClinVar concepts and row they name.
import assert from "node:assert/strict";
import { codeStems, terms, type Terms } from "cascade-runtime";

export const GROUPS = {
  iri: "urn:uuid:c1a6678c-2b4d-4287-b852-9039e6a71afd",
  label: "Example vaccine groups",
  licence: "http://creativecommons.org/publicdomain/zero/1.0/",
  publisher: "https://publisher.example/",
  credit: "Source: an example publisher",
  current: { iri: "ni:///v2", label: "2", issued: "2026-10-08T19:22:23Z" },
  versions: [
    { iri: "ni:///v2", label: "2", issued: "2026-10-08T19:22:23Z" },
    { iri: "ni:///v1", label: "1", issued: "2026-10-01T00:00:00Z" },
  ],
  checked: "2026-10-08T21:55:00Z",
  watched: { at: "2026-10-08T20:00:00Z", found: "nothing new" },
};

const ACMG_LABELS = {
  Pathogenic: "Pathogenic",
  LikelyPathogenic: "Likely pathogenic",
  UncertainSignificance: "Uncertain significance",
  LikelyBenign: "Likely benign",
  Benign: "Benign",
} as const;
const CLINVAR_LABELS = {
  ClinVarConflicting: "Conflicting classifications of pathogenicity",
  ClinVarConflictingData: "conflicting data from submitters",
  ClinVarCombinationOnly: "-",
  ClinVarVusHigh: "VUS-high",
  ClinVarRiskFactor: "risk factor",
  ClinVarMultipleSubmittersNoConflicts:
    "criteria provided, multiple submitters, no conflicts",
  ClinVarSingleSubmitter: "criteria provided, single submitter",
  ClinVarNoAssertionCriteria: "no assertion criteria provided",
} as const;
const CONCEPTS: Record<string, string> = {
  ...ACMG_LABELS,
  ...CLINVAR_LABELS,
};
export const concept = (name: string) => {
  assert.ok(name in CONCEPTS, name);
  return { iri: terms[name as keyof Terms] as string, label: CONCEPTS[name] };
};
export const VERSION = "ni:///clinvar-1";
export const ROW = `${codeStems.ClinVar}90011`;
