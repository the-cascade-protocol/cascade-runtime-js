import { codeIri, Graph, iri, readText } from "@cascade-runtime/runtime";
import { type Row, rowsAbout, SKOS, values } from "../rows.js";
import { CLASSIFICATIONS, RDFS, CASCADE } from "./constants.js";
import { currentOfKind } from "./references-index.js";
import type {
  ClassificationRow,
  Concept,
  TablesContext,
  TablesOptions,
  VariantAsked,
  WhatClinVarSays,
} from "./types.js";

const ONTOLOGY = "ontologies/cascade.ttl";

export async function variantClassification(
  context: TablesContext,
  variant: VariantAsked,
): Promise<WhatClinVarSays> {
  const [references, { codeSystems }] = await Promise.all([
    context.references(),
    context.terms(),
  ]);
  const held = currentOfKind(
    references,
    context.options.preference,
    CLASSIFICATIONS,
  ).map((fact) => ({
    ...fact,
    genes: references.index
      .objects(iri(fact.version), `${CASCADE}coversGene`)
      .map(({ value }) => value),
  }));
  const [first] = held;
  if (first === undefined) return { found: "no series" };
  const stem = (system: string): string => {
    const found = codeSystems.find(
      (each) => each.iri === `${CASCADE}${system}`,
    );
    if (found === undefined)
      throw new Error(
        `the vocabulary registers no code system cascade:${system}`,
      );
    return found.uriSpace;
  };
  const codes =
    variant.variations.length > 0
      ? variant.variations.map((each) => codeIri(stem("ClinVar"), each))
      : variant.hgvs.map((each) => codeIri(stem("HGVS"), each));
  const answer = async (
    one: (typeof held)[number],
  ): Promise<WhatClinVarSays> => {
    const index = await context.indexes.codesIn(one.version);
    const subjects = new Set(codes.flatMap((code) => index.get(code) ?? []));
    const [subject, ...others] = subjects;
    const { series, version } = one;
    if (subject === undefined || others.length > 0)
      return { found: "not found", series, version };
    return {
      found: "rows",
      series,
      version,
      rows: [
        await classificationRow(
          context,
          subject,
          rowsAbout(await context.indexes.text(version), subject),
        ),
      ],
    };
  };
  const read = async (
    among: readonly (typeof held)[number][],
  ): Promise<WhatClinVarSays | undefined> => {
    for (const one of among) {
      const answered = await answer(one);
      if (answered.found === "rows") return answered;
    }
    return undefined;
  };
  if (variant.gene === undefined)
    return (
      (await read(held)) ?? {
        found: "not found",
        series: first.series,
        version: first.version,
      }
    );
  const covering = held.find(({ genes }) => genes.includes(variant.gene!));
  if (covering !== undefined) return answer(covering);
  const unnamed = await read(held.filter(({ genes }) => genes.length === 0));
  if (unnamed !== undefined) return unnamed;
  const stating = held.find(({ genes }) => genes.length > 0);
  return stating === undefined
    ? { found: "not found", series: first.series, version: first.version }
    : {
        found: "not covered",
        series: stating.series,
        version: stating.version,
        genes: [...stating.genes].sort(),
      };
}

/**
 * The rows a variant finds in the current version of every variant classifications series, as `tables/agreement.rq`
 * finds them: through its ClinVar IDs when it has any, through its HGVS expressions only when it has none. Each version
 * comes with the row subjects it holds for the variant; a version holding none is left out.
 */
export async function variantRowsFound(
  context: TablesContext,
  variant: VariantAsked,
): Promise<{ series: string; version: string; rows: ClassificationRow[] }[]> {
  const [references, { codeSystems }] = await Promise.all([
    context.references(),
    context.terms(),
  ]);
  const uri = (system: string): string => {
    const found = codeSystems.find(
      (each) => each.iri === `${CASCADE}${system}`,
    );
    if (found === undefined)
      throw new Error(
        `the vocabulary registers no code system cascade:${system}`,
      );
    return found.uriSpace;
  };
  const codes =
    variant.variations.length > 0
      ? variant.variations.map((each) => codeIri(uri("ClinVar"), each))
      : variant.hgvs.map((each) => codeIri(uri("HGVS"), each));
  const found: {
    series: string;
    version: string;
    rows: ClassificationRow[];
  }[] = [];
  for (const { series, version } of currentOfKind(
    references,
    context.options.preference,
    CLASSIFICATIONS,
  )) {
    const index = await context.indexes.codesIn(version);
    const subjects = [
      ...new Set(codes.flatMap((code) => index.get(code) ?? [])),
    ];
    if (subjects.length === 0) continue;
    const text = await context.indexes.text(version);
    const rows: ClassificationRow[] = [];
    for (const subject of subjects)
      rows.push(
        await classificationRow(context, subject, rowsAbout(text, subject)),
      );
    found.push({ series, version, rows });
  }
  return found;
}

/** A variant classifications row, read from the lines of its subject. */
export async function classificationRow(
  context: TablesContext,
  variation: string,
  rows: readonly Row[],
): Promise<ClassificationRow> {
  const classes = values(rows, `${CASCADE}clinvarClassification`);
  const [status] = values(rows, `${CASCADE}clinvarReviewStatus`);
  const [evaluated] = values(rows, `${CASCADE}lastEvaluated`);
  const [contributing] = values(rows, `${CASCADE}contributingSubmitterCount`);
  const [submitters] = values(rows, `${CASCADE}submitterCount`);
  const named = await context.labels([...classes, ...(status ? [status] : [])]);
  const concept = (each: string): Concept => ({
    iri: each,
    label: named.get(each) ?? each,
  });
  return {
    variation,
    classification: classes.map(concept),
    ...(status === undefined ? {} : { reviewStatus: concept(status) }),
    ...(evaluated === undefined ? {} : { lastEvaluated: evaluated }),
    ...(contributing === undefined
      ? {}
      : { contributingSubmitters: Number(contributing) }),
    ...(submitters === undefined ? {} : { submitters: Number(submitters) }),
  };
}

/** Each concept's `skos:prefLabel`, else `rdfs:label`, in the vocabulary's records ontology. */
export async function conceptLabels({
  vocabulary,
  newStore,
}: Pick<TablesOptions, "vocabulary" | "newStore">): Promise<
  ReadonlyMap<string, string>
> {
  const graph = new Graph(
    await newStore().parse(
      await readText(vocabulary, ONTOLOGY),
      vocabulary.iri + ONTOLOGY,
    ),
  );
  const labels = new Map<string, string>();
  for (const predicate of [`${SKOS}prefLabel`, `${RDFS}label`])
    for (const [subject, , label] of graph.match(undefined, predicate))
      if (!labels.has(subject.value)) labels.set(subject.value, label.value);
  return labels;
}
