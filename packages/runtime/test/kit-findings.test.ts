import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { MemoryFiles } from "../src/files.js";
import { shapeViolations } from "../src/kit-findings.js";
import { OxigraphStore } from "../src/oxigraph-store.js";
import { Shapes } from "../src/shapes.js";

const SH = "http://www.w3.org/ns/shacl#";
const PREFIXES = `@prefix sh: <${SH}> .
@prefix ex: <https://example.org/> .
`;
const graph = (turtle: string) => new TextEncoder().encode(PREFIXES + turtle);

/**
 * An adapter's own module converts and validates nothing, so its conversion comes with no findings, and the kit check
 * validates the graph itself.
 */
describe("Checking a converted graph that comes with no findings · shapeViolations()", () => {
  let shapes: Shapes;

  before(async () => {
    const files = new MemoryFiles("https://vocabulary.example/");
    await files.write(
      "ontologies/test.shapes.ttl",
      graph(`ex:NamedShape a sh:NodeShape ; sh:targetClass ex:Thing ;
        sh:property [ sh:path ex:name ; sh:minCount 1 ; sh:message "a thing has a name" ] ;
        sh:property [ sh:path ex:colour ; sh:minCount 1 ; sh:severity sh:Warning ; sh:message "a thing has a colour" ] .`),
    );
    await files.write("ontologies/test.ttl", graph(""));
    shapes = await Shapes.read(files, () => new OxigraphStore());
  });

  it("returns nothing for a graph the shapes hold of", async () => {
    assert.deepEqual(
      await shapeViolations(
        graph(`ex:a a ex:Thing ; ex:name "A" ; ex:colour "red" .`),
        shapes,
      ),
      [],
    );
  });

  it("returns a result of severity Violation as its constraint, its path and its message", async () => {
    assert.deepEqual(
      await shapeViolations(
        graph(`ex:a a ex:Thing ; ex:colour "red" .`),
        shapes,
      ),
      [
        `${SH}MinCountConstraintComponent is a violation of the vocabulary's shapes at https://example.org/name: a thing has a name`,
      ],
    );
  });

  it("returns nothing for a result of another severity", async () => {
    assert.deepEqual(
      await shapeViolations(graph(`ex:a a ex:Thing ; ex:name "A" .`), shapes),
      [],
    );
  });
});
