import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PodStore } from "../src/index.js";
import { EntryCalls, EntryRows, newPodStore } from "../src/node.js";
import { keepNegatives } from "../src/negatives.js";
import { loadTurtle, reads, workOutAll } from "./derived.js";
import { meanings } from "./meanings.js";
import { statementsRun } from "./statements-run.js";

// An allergy's reactions are nodes of its version (the vocabulary's cascade:reaction, rule C6b). The expected answers are
// written from the vocabulary's rule (queries/derivations/top-severities.rq and its fixtures), not from what the runtime
// gives: the entry shows the most severe severity any positive member's current version states, on a reaction or for
// the allergy; says when one could not be ranked; counts nothing a refuted or none-known member states; and the review
// names the members that said less.

type Loose = Record<string, unknown>;

const SNOMED = "<http://snomed.info/id/";
/** A severity code no word ranks (SNOMED CT "Moderate to severe"). */
const UNRANKED = `${SNOMED}371924009>`;

/** One reaction node of a version: what it says, a text and a severity word, or a severity code alone. */
interface Reaction {
  readonly text?: string;
  /** More than one sign or symptom, each a manifestation text of the reaction. */
  readonly texts?: readonly string[];
  readonly severity?: "mild" | "moderate" | "severe";
  readonly code?: string;
  readonly onset?: string;
}

/** An allergy record whose current version states `says` and holds these reactions, each a node under the version. */
function allergy(
  name: string,
  reactions: readonly Reaction[],
  says = 'cascade:clinicalStatus "active"',
): string {
  const nodes = reactions.map((_, at) => `:${name}V-reaction-${at + 1}`);
  const link =
    nodes.length === 0 ? "" : `; cascade:reaction ${nodes.join(" , ")}`;
  return `:${name} a cascade:AllergyOrIntolerance .
    :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; cascade:allergenName "Peanuts" ; ${says} ${link} .
    :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
      cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .
    ${reactions
      .map(
        (reaction, at) =>
          `${nodes[at]} ${[
            reaction.text === undefined && reaction.texts === undefined
              ? ""
              : `cascade:reactionManifestationText ${[
                  ...(reaction.text === undefined ? [] : [reaction.text]),
                  ...(reaction.texts ?? []),
                ]
                  .map((text) => `"${text}"`)
                  .join(" , ")}`,
            reaction.severity === undefined
              ? ""
              : `cascade:reactionSeverity "${reaction.severity}"`,
            reaction.code === undefined
              ? ""
              : `cascade:reactionSeverityCode ${reaction.code}`,
            reaction.onset === undefined
              ? ""
              : `cascade:onsetDate "${reaction.onset}"^^xsd:date`,
          ]
            .filter((part) => part !== "")
            .join(" ; ")} .`,
      )
      .join("\n")}`;
}

const same = (id: string, ...members: string[]) =>
  `:${id} a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember ${members.map((m) => `:${m}`).join(" , ")} ;
     prov:wasAttributedTo :person ; prov:generatedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime .`;

async function podOf(turtle: string): Promise<PodStore> {
  const store = newPodStore();
  keepNegatives(store.db, meanings.negatives);
  await loadTurtle(
    store,
    "reactions.ttl",
    `:subject a cascade:Subject . :person a prov:Person . ${turtle}`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  return store;
}

/** The entries of the allergy kind, each by its row's severity fields as `entries` gives them, in name order. */
const rowsOf = (store: PodStore): Loose[] =>
  new EntryCalls(store.db).entries({
    kind: "allergy",
    fields: ["name", "severity", "severityNotRanked"],
    sort: "name",
  }).items as unknown as Loose[];

const severityOf = (store: PodStore) => {
  const [row] = rowsOf(store);
  return [row?.["severity"], row?.["severityNotRanked"]];
};

describe("an allergy entry shows the most severe severity its members state (C6b)", () => {
  it("reads severe for hives (mild) and wheezing (severe), and lists both reactions on the member, each with its own severity", async () => {
    const store = await podOf(
      allergy("a", [
        { text: "hives", severity: "mild" },
        { text: "wheezing", severity: "severe" },
      ]),
    );
    assert.deepEqual(severityOf(store), ["severe", undefined]);
    const calls = new EntryCalls(store.db);
    const [row] = calls.entries({ kind: "allergy", fields: ["id"] }).items;
    const entry = calls.entry(row!.id!, {
      include: ["members"],
    }) as unknown as {
      severity: string | null;
      severityNotRanked: boolean;
      members: { reactions?: Loose[] }[];
    };
    assert.equal(entry.severity, "severe");
    assert.equal(entry.severityNotRanked, false);
    const reactions = entry.members[0]?.reactions ?? [];
    assert.deepEqual(
      reactions.map(({ manifestationTexts, severity }) => [
        manifestationTexts,
        severity,
      ]),
      [
        [["hives"], "mild"],
        [["wheezing"], "severe"],
      ],
    );
    for (const reaction of reactions)
      assert.match(String(reaction["node"]), /^urn:x:aV-reaction-[12]$/);
  });

  it("reads mild with the not-ranked flag for mild and one severity no word ranks, and no severity but the flag for the unranked one alone", async () => {
    const mixed = await podOf(
      allergy("a", [
        { text: "hives", severity: "mild" },
        { text: "wheezing", code: UNRANKED },
      ]),
    );
    assert.deepEqual(severityOf(mixed), ["mild", true]);
    const alone = await podOf(
      allergy("a", [{ text: "wheezing", code: UNRANKED }]),
    );
    assert.deepEqual(severityOf(alone), [undefined, true]);
    const calls = new EntryCalls(alone.db);
    const [row] = calls.entries({ kind: "allergy", fields: ["id"] }).items;
    const entry = calls.entry(row!.id!);
    assert.equal(entry?.severity, null);
    assert.equal(entry?.severityNotRanked, true);
    // A code with a word beside it is ranked: nothing is unranked.
    const ranked = await podOf(
      allergy("a", [
        { text: "hives", severity: "mild", code: `${SNOMED}255604002>` },
      ]),
    );
    assert.deepEqual(severityOf(ranked), ["mild", undefined]);
  });

  it("reads no severity for an allergy that states none, and for another kind", async () => {
    const store = await podOf(allergy("a", [{ text: "hives" }]));
    assert.deepEqual(severityOf(store), [undefined, undefined]);
    const none = await podOf(allergy("a", []));
    assert.deepEqual(severityOf(none), [undefined, undefined]);
  });

  it("counts nothing a refuted member or a none-known member states, however severe", async () => {
    const store = await podOf(
      `${allergy("peanut", [{ text: "hives", severity: "mild" }])}
       ${allergy("refuted", [{ text: "anaphylaxis", severity: "severe" }], 'cascade:verificationStatus "refuted"')}
       ${allergy("noKnown", [{ text: "anaphylaxis", severity: "severe" }], "cascade:noneKnownCode <http://snomed.info/id/716186003>")}
       ${same("s1", "peanut", "refuted", "noKnown")}`,
    );
    assert.deepEqual(severityOf(store), ["mild", undefined]);
    // The refuted member's severe reaction alone: nothing is shown.
    const alone = await podOf(
      allergy(
        "refuted",
        [{ text: "anaphylaxis", severity: "severe" }],
        'cascade:verificationStatus "refuted"',
      ),
    );
    assert.deepEqual(severityOf(alone), [undefined, undefined]);
  });

  it("takes the most severe across members, from each member's current version only", async () => {
    const store = await podOf(
      `${allergy("a", [{ text: "hives", severity: "mild" }])}
       ${allergy("b", [{ text: "wheezing", severity: "moderate" }])}
       ${same("s1", "a", "b")}`,
    );
    assert.deepEqual(severityOf(store), ["moderate", undefined]);
    // A second version of `a` that says severe replaces the first: the old version states nothing now.
    const revised = await podOf(
      `${allergy("a", [{ text: "hives", severity: "severe" }])}
       :aV2 prov:specializationOf :a ; cascade:patient :subject ; cascade:allergenName "Peanuts" ; cascade:reaction :aV2-reaction-1 .
       :aV2-reaction-1 cascade:reactionManifestationText "hives" ; cascade:reactionSeverity "mild" .
       :aR2 a cascade:Revision ; cascade:revisionOf :a ; cascade:version :aV2 ; prov:wasRevisionOf :aR ;
         cascade:observedAsOf "2026-03-01T00:00:00Z"^^xsd:dateTime .`,
    );
    assert.deepEqual(severityOf(revised), ["mild", undefined]);
  });

  it("counts a severity stated for the allergy, and the most severe of that and a reaction's in one version, and shows it on the member", async () => {
    const forAllergy = await podOf(
      allergy(
        "a",
        [{ text: "hives", severity: "mild" }],
        'cascade:severityStatedForAllergy "moderate"',
      ),
    );
    assert.deepEqual(severityOf(forAllergy), ["moderate", undefined]);
    const both = await podOf(
      allergy(
        "a",
        [{ text: "hives", severity: "mild" }],
        'cascade:severityStatedForAllergy "severe"',
      ),
    );
    assert.deepEqual(severityOf(both), ["severe", undefined]);
    const calls = new EntryCalls(both.db);
    const [row] = calls.entries({ kind: "allergy", fields: ["id"] }).items;
    const member = (
      calls.entry(row!.id!, { include: ["members"] }) as unknown as {
        members: Loose[];
      }
    ).members[0];
    assert.equal(member?.["severityStatedForAllergy"], "severe");
    assert.deepEqual(
      (member?.["reactions"] as Loose[]).map(({ severity }) => severity),
      ["mild"],
    );
    // An allergy-level code with no word is a severity not ranked, never dropped.
    const unranked = await podOf(
      allergy("a", [], `cascade:severityCodeStatedForAllergy ${UNRANKED}`),
    );
    assert.deepEqual(severityOf(unranked), [undefined, true]);
    const shown = new EntryCalls(unranked.db);
    const [unrankedRow] = shown.entries({
      kind: "allergy",
      fields: ["id"],
    }).items;
    const unrankedMember = (
      shown.entry(unrankedRow!.id!, { include: ["members"] }) as unknown as {
        members: Loose[];
      }
    ).members[0];
    assert.equal(
      unrankedMember?.["severityCodeStatedForAllergy"],
      "http://snomed.info/id/371924009",
    );
    assert.equal(unrankedMember?.["severityStatedForAllergy"], undefined);
  });

  it("gives each reaction its own manifestations, severity, severity code, onset and no other's", async () => {
    const store = await podOf(
      allergy("a", [
        { text: "hives", severity: "mild", onset: "2026-01-02" },
        { text: "wheezing", code: UNRANKED },
      ]),
    );
    const calls = new EntryCalls(store.db);
    const [row] = calls.entries({ kind: "allergy", fields: ["id"] }).items;
    const member = (
      calls.entry(row!.id!, { include: ["members"] }) as unknown as {
        members: Loose[];
      }
    ).members[0];
    assert.deepEqual(member?.["reactions"], [
      {
        node: "urn:x:aV-reaction-1",
        manifestationTexts: ["hives"],
        severity: "mild",
        onset: "2026-01-02",
      },
      {
        node: "urn:x:aV-reaction-2",
        manifestationTexts: ["wheezing"],
        severityCode: "http://snomed.info/id/371924009",
      },
    ]);
  });

  it("names the members that said less when members disagree, and none that said nothing, could not be ranked or says no (severity-disagrees)", async () => {
    const store = await podOf(
      `${allergy("a", [{ text: "hives", severity: "mild" }])}
       ${allergy("b", [{ text: "wheezing", severity: "severe" }])}
       ${allergy("c", [{ text: "cough" }])}
       ${allergy("d", [{ text: "cough", code: UNRANKED }])}
       ${allergy("e", [{ text: "rash", severity: "mild" }], 'cascade:verificationStatus "refuted"')}
       ${same("s1", "a", "b", "c", "d", "e")}`,
    );
    const items = reads(store)
      .review()
      .filter(({ kind }) => kind === "severity-disagrees");
    assert.equal(items.length, 1);
    assert.deepEqual(
      items[0]?.names.map(({ iri }) => iri),
      ["urn:x:a"],
    );
    const [entry] = new EntryCalls(store.db).entries({
      kind: "allergy",
      fields: ["id"],
    }).items;
    assert.equal(items[0]?.about, entry?.id);
    // Members that agree give no item.
    const agree = await podOf(
      `${allergy("a", [{ severity: "mild" }])}
       ${allergy("b", [{ severity: "mild" }])}
       ${same("s1", "a", "b")}`,
    );
    assert.deepEqual(
      reads(agree)
        .review()
        .filter(({ kind }) => kind === "severity-disagrees"),
      [],
    );
  });

  it("gives an allergy's facts one node for each reaction, each with its own severity", async () => {
    const store = await podOf(
      allergy("a", [
        { text: "hives", severity: "mild" },
        { text: "wheezing", severity: "severe" },
      ]),
    );
    const calls = new EntryCalls(store.db);
    const [row] = calls.entries({ kind: "allergy", fields: ["id"] }).items;
    const severities = calls
      .facts(row!.id!)
      .filter(({ field }) => field.endsWith("#reactionSeverity"))
      .map(({ value, node, part }) => [value, node, part]);
    assert.deepEqual(severities, [
      ["mild", "urn:x:aV-reaction-1", "reaction"],
      ["severe", "urn:x:aV-reaction-2", "reaction"],
    ]);
    const texts = calls
      .facts(row!.id!)
      .filter(({ field }) => field.endsWith("#reactionManifestationText"))
      .map(({ value, node }) => [value, node]);
    assert.deepEqual(texts, [
      ["hives", "urn:x:aV-reaction-1"],
      ["wheezing", "urn:x:aV-reaction-2"],
    ]);
  });

  it("lists every manifestation text of a reaction on the member, and a none-known member's reaction as it states it while the entry counts none of it", async () => {
    const store = await podOf(
      allergy("a", [{ texts: ["wheezing", "hives"], severity: "mild" }]),
    );
    const calls = new EntryCalls(store.db);
    const members = (kind: string) => {
      const [row] = calls.entries({ kind, fields: ["id"] }).items;
      return calls.entry(row!.id!, { include: ["members"] }) as unknown as {
        severity: string | null;
        negative?: true;
        members: { reactions?: Loose[] }[];
      };
    };
    const [reaction] = members("allergy").members[0]?.reactions ?? [];
    assert.deepEqual(
      [...(reaction?.["manifestationTexts"] as string[])].sort(),
      ["hives", "wheezing"],
    );
    const none = await podOf(
      allergy(
        "noKnown",
        [{ text: "anaphylaxis", severity: "severe" }],
        "cascade:noneKnownCode <http://snomed.info/id/716186003>",
      ),
    );
    const noKnown = new EntryCalls(none.db);
    const [row] = noKnown.entries({ kind: "allergy", fields: ["id"] }).items;
    const entry = noKnown.entry(row!.id!, {
      include: ["members"],
    }) as unknown as {
      severity: string | null;
      members: { reactions?: Loose[] }[];
    };
    assert.equal(entry.severity, null, "the entry counts none of it");
    assert.deepEqual(
      entry.members[0]?.reactions?.map(({ severity }) => severity),
      ["severe"],
      "the member says what it states",
    );
  });

  it("runs as many statements for a page of nine allergies with reactions as for a page of one", async () => {
    const store = await podOf(
      Array.from({ length: 9 }, (_, at) =>
        allergy(`n${at}`, [
          { text: "hives", severity: "mild" },
          { text: "wheezing", code: UNRANKED },
        ]).replaceAll('"Peanuts"', `"Peanuts ${at}"`),
      ).join("\n"),
    );
    const query = (limit: number) =>
      statementsRun(store, (db) =>
        new EntryCalls(db).entries({
          kind: "allergy",
          include: ["members"],
          limit,
        }),
      );
    assert.equal(query(9), query(1));
    assert.equal(
      new EntryCalls(store.db).entries({ kind: "allergy", limit: 9 }).items
        .length,
      9,
    );
  });
});
