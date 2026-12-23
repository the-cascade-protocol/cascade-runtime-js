import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { stateNodeName } from "../src/names.js";
import { OxigraphStore } from "../src/oxigraph-store.js";
import { type Triple, written } from "../src/rdf.js";
import { judgmentFiled } from "../src/shown.js";

// The filing path a judgment given as Turtle takes (judgeTurtle, a model's proposal, a story's step): what it refuses,
// and the names it gives a judgment's state nodes (N16). The pod is a few made-up statements, read as the store reads.

const PREFIXES = `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> .
@prefix prov: <http://www.w3.org/ns/prov#> .
@prefix : <urn:x:> .
`;
const JUDGMENT = "urn:uuid:6b1f9c42-0d7e-4a85-b3c1-8e2a5d4f7109";
const CASCADE = "https://ns.cascadeprotocol.org/cascade#";

const parse = (turtle: string): Promise<Triple[]> =>
  new OxigraphStore().parse(PREFIXES + turtle, "urn:x:");

const pod = await parse(`
:allergy a cascade:AllergyIntolerance .
:allergyVersion prov:specializationOf :allergy .
:summary cascade:statesVersion :allergyVersion .
:session a cascade:HandEntrySession .
:otherSession a cascade:HandEntrySession .
:import a cascade:DocumentImport .
`);

/** What filing the judgment `turtle` states, named `JUDGMENT`, answers over the pod. */
async function filed(turtle: string) {
  return judgmentFiled(
    {
      shownFrom: () => Promise.resolve(new Map()),
      statingDocuments: () => Promise.resolve(new Set(["urn:x:summary"])),
    },
    await parse(`<${JUDGMENT}> a cascade:Judgment ; ${turtle}`),
    {
      statedOf: (subjects) =>
        Promise.resolve(pod.filter(([s]) => subjects.includes(s.value))),
    },
    () => Promise.resolve({ resultsOf: () => Promise.resolve([]) }),
    () => Promise.resolve(new Set([`${CASCADE}ClockBehind`])),
  );
}

const ERRONEOUS = "cascade:verdict cascade:Erroneous ; prov:hadMember :allergy";
const DISCOUNTED = "cascade:verdict cascade:ClockDiscounted";

describe("Filing a person's judgment given as Turtle · judgmentFiled()", () => {
  it("refuses what the rules refuse, and says why", async () => {
    const rows: [string, string, RegExp][] = [
      [
        "an Erroneous that names an entry session",
        `${ERRONEOUS} ; cascade:judgedEntrySession :session .`,
        /^only a ClockDiscounted, or an Acknowledged of cascade:ClockBehind, names an entry session \(cascade:judgedEntrySession\)$/,
      ],
      [
        "a ClockDiscounted of two entry sessions",
        `${DISCOUNTED} ; cascade:judgedEntrySession :session, :otherSession .`,
        /^a judgment names one entry session \(cascade:judgedEntrySession\): it names /,
      ],
      [
        "a ClockDiscounted of an entry session and a document",
        `${DISCOUNTED} ; cascade:judgedEntrySession :session ; prov:hadMember :summary .`,
        /^a judgment that names an entry session \(cascade:judgedEntrySession\) names no member: it names urn:x:summary$/,
      ],
      [
        "a ClockDiscounted of a document named as an entry session",
        `${DISCOUNTED} ; cascade:judgedEntrySession :summary .`,
        /^urn:x:summary is no entry session \(cascade:HandEntrySession\): cascade:judgedEntrySession names one$/,
      ],
      [
        "a ClockDiscounted of an entry session named as a member",
        `${DISCOUNTED} ; prov:hadMember :session .`,
        /^urn:x:session is an act: .*; an entry session is named by cascade:judgedEntrySession$/,
      ],
      [
        "an Erroneous over an import",
        "cascade:verdict cascade:Erroneous ; prov:hadMember :import .",
        /^urn:x:import is an act: a person's judgment names the documents an import kept, never the import/,
      ],
      [
        "a state named with another hash than N16 gives it",
        `${ERRONEOUS} ; cascade:judgedState <${JUDGMENT}#judged-state-AAAAAAAAAAAAAAAA> .
<${JUDGMENT}#judged-state-AAAAAAAAAAAAAAAA> cascade:stateOfRecord :allergy ; cascade:stateInDocument :summary .`,
        /^<urn:uuid:6b1f9c42-0d7e-4a85-b3c1-8e2a5d4f7109#judged-state-AAAAAAAAAAAAAAAA> is a state named other than N16 names it: <urn:uuid:6b1f9c42-0d7e-4a85-b3c1-8e2a5d4f7109#judged-state-[\w-]{16}>/,
      ],
    ];
    for (const [name, turtle, why] of rows) {
      const answer = await filed(turtle);
      assert.ok("refused" in answer, `${name}: filed`);
      assert.match(answer.refused, why, name);
    }
  });

  it("names a state given as a blank node or as <urn:cascade:this-judgment#…> as N16 names it, and keeps one given its N16 name (N16)", async () => {
    const name = await stateNodeName(
      JUDGMENT,
      `${CASCADE}judgedState`,
      "urn:x:allergy",
      "urn:x:summary",
    );
    for (const given of [
      "_:state",
      "<urn:cascade:this-judgment#state>",
      `<${name}>`,
    ]) {
      const answer = await filed(
        `${ERRONEOUS} ; cascade:judgedState ${given} .
${given} cascade:stateOfRecord :allergy ; cascade:stateInDocument :summary .`,
      );
      assert.ok(!("refused" in answer), `${given}: refused`);
      const lines = answer.triples.map((triple) =>
        triple.map(written).join(" "),
      );
      assert.ok(
        lines.includes(`<${JUDGMENT}> <${CASCADE}judgedState> <${name}>`),
        `${given}: ${lines.join("\n")}`,
      );
      assert.ok(
        lines.includes(`<${name}> <${CASCADE}stateOfRecord> <urn:x:allergy>`),
        `${given}: ${lines.join("\n")}`,
      );
      assert.ok(
        !lines.some((line) => line.includes("this-judgment#")),
        `${given}: ${lines.join("\n")}`,
      );
    }
  });
});
