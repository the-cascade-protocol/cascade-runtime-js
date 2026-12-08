import type { AdaptersOf } from "./bridge.js";
import { type Assertion, featureStory } from "./conformance.js";
import type { Files } from "./files.js";
import { triples } from "./graphs.js";
import type { Importer } from "./importer.js";
import { kitImports } from "./kit-bridge.js";
import { kitsOf } from "./kit.js";
import { OxigraphStore } from "./oxigraph-store.js";
import { Shapes } from "./shapes.js";

const SH_VIOLATION = "http://www.w3.org/ns/shacl#Violation";

/**
 * The name of the check a kit is held to beside those of `KIT_CHECKS`: each document its story imports that an adapter
 * accepts converts, and draws no finding of severity Violation.
 */
export const KIT_FINDINGS_CHECK = "the-documents-of-the-kit-are-converted";

/** The imports, by kit and step, whose export its importer cannot read. */
export const KNOWN_SKIPPED: readonly string[] = [
  "conformance/priya-natarajan E11",
];

/** What holds a kit's check from passing on nothing: an import skipped that is not known, or no document converted. */
export function unvouchedFor(
  kit: string,
  found: { readonly skipped: readonly string[]; readonly converted: number },
): string[] {
  return [
    ...found.skipped
      .filter((name) => !KNOWN_SKIPPED.includes(name))
      .map((name) => `${name}: its importer failed, which is not a known skip`),
    ...(found.converted === 0 ? [`${kit} converted nothing`] : []),
  ];
}

/**
 * Each result of severity Violation the vocabulary's shapes give of a graph, as a person reads one: for a
 * conversion that comes with no findings, because its adapter's own module converts and validates nothing.
 */
export async function shapeViolations(
  graph: Uint8Array,
  shapes: Shapes,
): Promise<string[]> {
  return (await shapes.results(triples(graph)))
    .filter(({ severity }) => severity.value === SH_VIOLATION)
    .map(({ sourceConstraintComponent, path, focusNode, message }) => {
      const said = message.join(" ");
      return `${sourceConstraintComponent.value} is a violation of the vocabulary's shapes at ${path?.value ?? focusNode.value}${said === "" ? "" : `: ${said}`}`;
    });
}

/** What the kits' documents fail. */
export interface KitFindings {
  /** One line for each failure, with the kit's name first. */
  readonly differ: string[];
  readonly skipped: string[];
  /** The documents converted, each once in its kit. */
  readonly converted: number;
  /** The documents no adapter accepts, each once in its kit: its step's example says what becomes of it. */
  readonly unaccepted: number;
}

/** The one line a run of the kit check prints: how many documents were converted, and how many no adapter accepts. */
export function kitCountsLine(found: KitFindings): string {
  return `the kits' documents: ${found.converted} converted, ${found.unaccepted} that no adapter accepts`;
}

/** The assertions of the kit check, one for each kit: failed where its documents fail. */
export function kitAssertions(
  found: KitFindings,
  kits: readonly string[],
  iri: string,
): Assertion[] {
  return kits.map((kit): Assertion => {
    const mine = found.differ.filter((line) => line.startsWith(`${kit} `));
    return {
      test: `${iri}${kit}/#${KIT_FINDINGS_CHECK}`,
      name: KIT_FINDINGS_CHECK,
      outcome: mine.length === 0 ? "passed" : "failed",
      ...(mine.length === 0 ? {} : { why: mine.join("\n") }),
    };
  });
}

/**
 * What fails, by kit, step and stem, for each document its importers find in an import step's download: the first adapter
 * to accept it converts it, and fails it where the Bridge leaves the graph unvalidated or its output validation draws a
 * Violation. A conversion that comes with no findings is validated here, against the vocabulary's shapes. A document no
 * adapter accepts is counted, not failed.
 */
export async function kitFindings(options: {
  readonly vocabulary: Files;
  readonly importers: readonly Importer[];
  readonly adaptersOf: AdaptersOf;
}): Promise<KitFindings> {
  const { vocabulary: files, importers, adaptersOf } = options;
  const differ: string[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();
  let converted = 0;
  let unaccepted = 0;
  let shapes: Promise<Shapes> | undefined;
  for (const kit of await kitsOf(files)) {
    const skippedBefore = skipped.length;
    const convertedBefore = converted;
    const { person, steps } = await featureStory(
      files,
      `${kit}/${kit.slice(kit.lastIndexOf("/") + 1)}.feature`,
      () => new OxigraphStore(),
    );
    for (const { step, failure, documents } of await kitImports({
      vocabulary: files,
      folder: person.folder,
      steps,
      importers,
      adaptersOf,
    })) {
      if (failure !== undefined) {
        skipped.push(`${kit} ${step.name}`);
        continue;
      }
      for (const {
        stem,
        path: documentPath,
        iri: iriOf,
        offered,
        accepting,
      } of documents) {
        const where = `${kit} ${step.name} ${stem} (${documentPath})`;
        const known = `${kit} ${iriOf}`;
        if (seen.has(known)) continue;
        seen.add(known);
        if (accepting === undefined) {
          unaccepted++;
          continue;
        }
        converted++;
        const made = await accepting.convert(offered);
        const violations = await shapeViolations(
          made.graph,
          await (shapes ??= Shapes.read(files, () => new OxigraphStore())),
        );
        for (const violation of violations)
          differ.push(`${where}: ${violation}`);
      }
    }
    differ.push(
      ...unvouchedFor(kit, {
        skipped: skipped.slice(skippedBefore),
        converted: converted - convertedBefore,
      }).map((line) => (line.startsWith(kit) ? line : `${kit} ${line}`)),
    );
  }
  return { differ, skipped, converted, unaccepted };
}
