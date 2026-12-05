import { randomUUID } from "node:crypto";
import {
  blank,
  iri,
  literal,
  ntriples,
  OxigraphStore,
  type Triple,
} from "@cascade-runtime/runtime";
import { openDatabase } from "@cascade-runtime/runtime/node";
import { fileStatement } from "../src/filing.js";
import { long, PodSql } from "../src/index.js";

/**
 * `node dist/test/bench-writes.js <database file> <how many>`: over a database `load-pod` made, files that many notes
 * and then that many judgments, each a new file and its own transaction, and prints the average milliseconds a write
 * took over each 50. It builds each write's triples itself, and times parsing one note from Turtle apart from them.
 */
const [, , path, many] = process.argv;
const count = Number(many);
if (path === undefined || !Number.isInteger(count) || count < 1)
  throw new Error("usage: bench-writes <database file> <how many>");

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const PROV = "http://www.w3.org/ns/prov#";
const OA = "http://www.w3.org/ns/oa#";
const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const XSD_DATE_TIME = "http://www.w3.org/2001/XMLSchema#dateTime";
const TEXT = "A note a person wrote about one record of theirs. ".repeat(26);

const store = new PodSql(openDatabase(path));
const one = (sql: string): string => {
  const [row] = store.rows(sql);
  if (row === undefined) throw new Error(`no row answers: ${sql}`);
  return long(String(Object.values(row)[0]));
};
const record = iri(one("SELECT record FROM current LIMIT 1"));
const person = iri(
  one(
    "SELECT s FROM statement WHERE p = 'rdf:type' AND o = 'prov:Person' LIMIT 1",
  ),
);
const statements = (): number =>
  Number(store.rows("SELECT count(*) AS n FROM statement")[0]?.n);
console.log(
  `${path}: ${statements()} statements; target ${record.value}, person ${person.value}; note text ${TEXT.length} characters`,
);

const made = (name: string, kind: string): Triple[] => [
  [iri(name), iri(`${RDF}type`), iri(kind)],
  [iri(name), iri(`${PROV}wasAttributedTo`), person],
  [
    iri(name),
    iri(`${PROV}generatedAtTime`),
    literal(new Date().toISOString(), XSD_DATE_TIME),
  ],
];
const note = (name: string): Triple[] => [
  ...made(name, `${OA}Annotation`),
  [iri(name), iri(`${OA}hasTarget`), record],
  [iri(name), iri(`${OA}hasBody`), blank("body")],
  [blank("body"), iri(`${RDF}type`), iri(`${OA}TextualBody`)],
  [blank("body"), iri(`${RDF}value`), literal(TEXT)],
];
const judgment = (name: string): Triple[] => [
  ...made(name, `${CASCADE}Judgment`),
  [iri(name), iri(`${CASCADE}verdict`), iri(`${CASCADE}Taking`)],
  [iri(name), iri(`${PROV}hadMember`), record],
];

function timed(
  what: string,
  folder: string,
  triples: (name: string) => Triple[],
): void {
  console.log(`${what}: average ms per write, by 50 writes`);
  let spent = 0;
  for (let written = 1; written <= count; written++) {
    const uuid = randomUUID();
    const started = performance.now();
    const { refused } = fileStatement(
      store,
      `${folder}/${uuid.slice(0, 2)}/${uuid}.ttl`,
      triples(`urn:uuid:${uuid}`),
    );
    spent += performance.now() - started;
    if (refused !== undefined) throw new Error(refused);
    if (written % 50 === 0 || written === count) {
      const over = written % 50 || 50;
      console.log(
        `  ${String(written - over + 1).padStart(5)}-${String(written).padEnd(5)} ${(spent / over).toFixed(3)}`,
      );
      spent = 0;
    }
  }
}

timed("notes", "annotations", note);
timed("judgments", "judgments", judgment);
console.log(`${statements()} statements after`);

// Parsing, which a write that arrives as Turtle pays before any of the above: the first parse, and then the same
// text again, since the first also starts the parser.
const turtle = ntriples(note(`urn:uuid:${randomUUID()}`));
const parser = new OxigraphStore();
let started = performance.now();
await parser.parse(turtle, "https://pod.example/annotations/note.ttl");
console.log(
  `parsing one note from Turtle (${turtle.length} bytes): first ${(performance.now() - started).toFixed(3)} ms`,
);
started = performance.now();
for (let again = 0; again < 100; again++)
  await parser.parse(turtle, "https://pod.example/annotations/note.ttl");
console.log(
  `  then ${((performance.now() - started) / 100).toFixed(3)} ms each, over 100`,
);
store.db.close();
