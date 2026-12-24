import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkouts,
  findRoot,
  FolderFiles,
} from "@cascade-runtime/runtime/node";
import { partsOf } from "../src/node/resolved.js";

/**
 * A bench of the reference tables' lookups in a long-lived process, over a package's starter copies (its
 * `components/tables/`): `node --expose-gc dist/test/tables-bench.js <starter> <work> fill`, then
 * `... <starter> <work> measure`. `fill` starts the tables of a pods folder in `<work>` on a shared folder in `<work>`,
 * as the first pods folder on a machine does, and reports how long that took; `measure`, in a new process, opens them
 * again and times the first and the warm lookup of each kind, then the resident memory once every kind has been read.
 * It prints one JSON object.
 */

const [starter, work, mode] = process.argv.slice(2);
if (starter === undefined || work === undefined || mode === undefined)
  throw new Error("usage: tables-bench.js <starter> <work> fill|measure");

const LOINC_NAMES = "urn:uuid:b6ba7e56-1361-4d73-abef-42efe31e6943";
const RXNORM_NAMES = "urn:uuid:9e794869-eb5a-4818-a8d9-1cff8abae5ba";
const LOINC = "http://loinc.org/rdf/";
const RXNORM = "https://ns.cascadeprotocol.org/codes/rxnorm/";

const megabytes = (bytes: number): number => Math.round(bytes / 2 ** 20);
const resident = (): number => {
  globalThis.gc?.();
  return megabytes(process.memoryUsage().rss);
};

async function timed<T>(
  work: () => Promise<T>,
): Promise<{ ms: number; value: T }> {
  const start = performance.now();
  const value = await work();
  return { ms: Math.round((performance.now() - start) * 10) / 10, value };
}

const store = join(work, "store");
const pods = join(work, "pods");
mkdirSync(pods, { recursive: true });
const before = resident();
const parts = await partsOf(
  await checkouts(findRoot(dirname(fileURLToPath(import.meta.url)))),
  { starter: new FolderFiles(starter), store },
);
const tables = parts.tablesIn(join(pods, ".tables"));
const out: Record<string, unknown> = { mode, residentImported: before };

if (mode === "fill") {
  out.startMs = (await timed(() => tables.start())).ms;
} else {
  out.residentOpened = resident();
  const first: Record<string, number> = {};
  const warm: Record<string, number> = {};
  const lookups: Record<string, () => Promise<unknown>> = {
    about: () => tables.about([`${LOINC}2345-7`, `${RXNORM}197361`]),
    searchGlucose: () => tables.search(LOINC_NAMES, "glucose"),
    codeNamed: () => tables.codeNamed(RXNORM_NAMES, "197361"),
    facts: () => tables.facts(`${RXNORM}197361`),
    inPanels: () => tables.inPanels(`${LOINC}2345-7`),
    panelRows: () => tables.panelRows(`${LOINC}24323-8`),
    reached: () => tables.reached([`${RXNORM}197361`]),
    classedElsewhere: () => tables.classedElsewhere([`${RXNORM}314076`]),
    variant: () =>
      tables.variantClassification({
        gene: "MLH1",
        hgvs: [],
        variations: ["1000222"],
      }),
    searchMetformin: () => tables.search(RXNORM_NAMES, "metformin"),
  };
  const counts: Record<string, unknown> = {};
  for (const [name, lookup] of Object.entries(lookups)) {
    const { ms, value } = await timed(lookup);
    first[name] = ms;
    if (name.startsWith("search"))
      counts[name] = (value as { total: number }).total;
  }
  for (const [name, lookup] of Object.entries(lookups)) {
    const runs: number[] = [];
    for (let run = 0; run < 3; run += 1) runs.push((await timed(lookup)).ms);
    warm[name] = runs.sort((a, b) => a - b)[1]!;
  }
  Object.assign(out, {
    first,
    warm,
    counts,
    residentAfterAll: resident(),
  });
}
process.stdout.write(`${JSON.stringify(out)}\n`);
process.exit(0);
