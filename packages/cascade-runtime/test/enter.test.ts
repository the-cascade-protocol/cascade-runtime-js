import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import {
  enteredRecordName,
  openPod,
  type Pod,
  type Session,
} from "cascade-runtime";
import {
  blank,
  iri,
  literal,
  namedNodes,
  OxigraphStore,
  Shapes,
  type Triple,
} from "@cascade-runtime/runtime";
import {
  findRoot,
  FolderFiles,
  readConfig,
  resolveVocabulary,
} from "@cascade-runtime/runtime/node";
import { NODE_CLASSES, vocabularyOf } from "../src/entering.js";
import type { EnterNode, EnterNodes } from "../src/api.generated.js";
import { APP, enterAsSubject } from "./writing.js";
import { checkedPod } from "./answers.js";

// An app enters what a person says as JSON on a session (the vocabulary's runtime/writes.feature, D3): the records are
// typed by the vocabulary's own ranges, matched, and answered by reference. Each thing is reached through the
// references the call answered. The tests run in order on one pod, each leaving what the next reads.

const id = () => `urn:uuid:${crypto.randomUUID()}`;
const RXNORM = "http://www.nlm.nih.gov/research/umls/rxnorm";
const SNOMED = "http://snomed.info/sct";
const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const V3_ROLE = "http://terminology.hl7.org/CodeSystem/v3-RoleCode";

interface Entered {
  records: { ref: string; version: string; entry: string }[];
}

interface Included {
  dosages?: { dose?: string; doseUnitText?: string; frequency?: string }[];
  reactions?: {
    node: string;
    manifestationTexts?: string[];
    severity?: string;
  }[];
}

type Merged = Entered["records"][number] & {
  dosagesMerged?: { node: string; count: number }[];
};

describe("A session enters records as JSON · session.write.enter", () => {
  let pod: Pod;
  let session: Session;
  let asthma: Entered["records"][number];
  const firstId = id();

  const entry = (reference: string) =>
    pod.store.entry(pod.refs.resolve(reference)!.iri)!;
  const audits = () => {
    const found: (typeof pod.store.audit extends (...a: never[]) => {
      items: readonly (infer R)[];
    }
      ? R
      : never)[] = [];
    let cursor: string | undefined;
    do {
      const page = pod.store.audit({
        limit: 500,
        ...(cursor === undefined ? {} : { cursor }),
      });
      found.push(...page.items);
      cursor = page.next;
    } while (cursor !== undefined);
    return found;
  };
  const held = () =>
    JSON.stringify([pod.store.activity().items.length, pod.store.counts()]);

  before(async () => {
    pod = await checkedPod(await openPod(undefined, { app: APP }));
    session = await pod.session({ requestingPerson: pod.subject });
  });
  after(() => pod.close());

  it("enters a resolved condition with an onset year and an allergy with a coded allergen, reads each back from its list by the references answered; the same body again answers them", async () => {
    const body = {
      id: firstId,
      records: [
        {
          kind: "condition",
          fields: {
            conditionName: "Asthma",
            clinicalStatus: "resolved",
            onsetDate: "2019",
          },
        },
        {
          kind: "allergy",
          fields: {
            allergenName: "Codeine phosphate",
            allergenCode: { system: RXNORM, code: "2670" },
            onsetDate: "2019-04",
          },
        },
      ],
    };
    const answered = (await session.write.enter(body)) as Entered;
    assert.equal(answered.records.length, 2);
    asthma = answered.records[0]!;
    // An app names what it entered before the call answers: the package exports the rule the runtime names it by.
    assert.deepEqual(
      answered.records.map(({ ref }) => pod.refs.resolve(ref)?.iri),
      [
        await enteredRecordName(firstId, 0),
        await enteredRecordName(firstId, 1),
      ],
    );
    const conditions = pod.store.entries({
      kind: "condition",
      fields: ["onsetDate", "clinicalStatus"],
    }).items;
    assert.deepEqual(
      conditions.map(({ ref, onsetDate, clinicalStatus }) => ({
        ref,
        onsetDate,
        clinicalStatus,
      })),
      [{ ref: asthma.entry, onsetDate: "2019", clinicalStatus: "resolved" }],
    );
    const [member] = entry(asthma.entry).members;
    assert.deepEqual(
      { ref: member?.ref, version: member?.versionRef },
      { ref: asthma.ref, version: asthma.version },
    );
    const allergy = answered.records[1]!;
    for (const [kind, ref] of [
      ["condition", asthma.entry],
      ["allergy", allergy.entry],
    ] as const) {
      const only = (entered: boolean) =>
        pod.store.entries({ kind, entered }).items.map((each) => each.ref);
      assert.deepEqual(only(true), [ref], `the ${kind} is the family's own`);
      assert.deepEqual(only(false), []);
    }
    assert.deepEqual(entry(allergy.entry).codes, [
      "https://ns.cascadeprotocol.org/codes/rxnorm/2670",
    ]);

    const before = held();
    const again = await session.write.enter({
      records: body.records,
      id: body.id,
    });
    assert.deepEqual(again, answered);
    assert.equal(held(), before);
    assert.deepEqual(
      audits()
        .filter(({ callId }) => callId === firstId)
        .map(({ action, outcome }) => [action, outcome]),
      [
        ["enter", "succeeded"],
        ["enter", "succeeded"],
      ],
    );
  });

  it("enters a medication for the condition it names by the reference answered, a coded reason and the moment it began", async () => {
    const answered = (await session.write.enter({
      id: id(),
      records: [
        {
          kind: "medication",
          fields: {
            drugName: "Albuterol inhaler",
            prescribedOrReported: "reportedUse",
            medicationUseStartDate: "2024-01-05T08:00:00Z",
            reasonCondition: asthma.ref,
            reasonCode: [{ system: SNOMED, code: "195967001" }],
          },
        },
      ],
    })) as Entered;
    const fields = entry(answered.records[0]!.entry).fields;
    const said = (field: string) =>
      fields.find(({ field: each }) => each.endsWith(`#${field}`))?.value;
    assert.equal(said("reasonCondition"), pod.refs.resolve(asthma.ref)!.iri);
    assert.equal(said("reasonCode"), "http://snomed.info/id/195967001");
    assert.equal(said("medicationUseStartDate"), "2024-01-05T08:00:00Z");
  });

  it("enters a concern, and reads it back from the conditions list with its category, its words and its onset year", async () => {
    await session.write.enter({
      id: id(),
      records: [
        {
          kind: "condition",
          fields: {
            conditionName: "Worried about her sleep",
            conditionCategory: "health-concern",
            narrativeText: "Wakes twice a night since the move.",
            onsetDate: "2024",
          },
        },
      ],
    });
    const concerns = pod.store
      .entries({
        kind: "condition",
        fields: ["conditionCategory", "narrativeText", "onsetDate"],
      })
      .items.filter(({ conditionCategory }) => conditionCategory !== undefined);
    assert.deepEqual(
      concerns.map(({ name, conditionCategory, narrativeText, onsetDate }) => ({
        name,
        conditionCategory,
        narrativeText,
        onsetDate,
      })),
      [
        {
          name: "Worried about her sleep",
          conditionCategory: "health-concern",
          narrativeText: "Wakes twice a night since the move.",
          onsetDate: "2024",
        },
      ],
    );
  });

  it("enters a quick note as an observation of the text kind, and reads it back from the observations list with its words", async () => {
    await session.write.enter({
      id: id(),
      records: [
        {
          kind: "observation",
          fields: {
            resultValueKind: `${CASCADE}TextResultValue`,
            resultValueText: "about five hours",
            narrativeText: "Said she felt tired.",
          },
        },
      ],
    });
    const notes = pod.store.entries({
      kind: "observation",
      fields: ["resultValueText", "narrativeText"],
    }).items;
    assert.deepEqual(
      notes.map(({ resultValueText, narrativeText }) => ({
        resultValueText,
        narrativeText,
      })),
      [
        {
          resultValueText: "about five hours",
          narrativeText: "Said she felt tired.",
        },
      ],
    );
  });

  it("enters what a model drafted, and activity() reads the entry as the model's while the person said it", async () => {
    const drafted = id();
    const model = {
      iri: "https://app.example/models/drafter",
      label: "Drafter",
      version: "2026-11",
    };
    const answered = (await session.write.enter({
      id: drafted,
      records: [{ kind: "condition", fields: { conditionName: "Eczema" } }],
      draftedByModel: model,
    })) as Entered;
    assert.equal(answered.records.length, 1);
    const [act] = pod.store
      .activity({ limit: 500 })
      .items.filter(({ id: each }) => each === drafted);
    assert.deepEqual(
      [
        act?.kind,
        act?.proposedByModel,
        act?.proposedBy,
        act?.saidBy.map(({ name }) => name),
      ],
      [
        "entry",
        true,
        { id: model.iri, label: "Drafter", version: "2026-11" },
        ["the patient"],
      ],
    );
  });

  it("enters a parent as a related person; a session opened as them files a note said by them, which activity() reads back as theirs; the same body again answers the same reference", async () => {
    const body = {
      id: id(),
      records: [
        {
          kind: "related-person",
          fields: {
            name: "Sally",
            relationshipToSubject: { system: V3_ROLE, code: "MTH" },
            relationshipToSubjectSince: "2015",
            address: {
              "street-address": "1 Fern Way",
              locality: "Salem",
              "postal-code": "97301",
            },
            contactPoint: {
              contactPointSystem: "phone",
              contactPointValue: "555-0100",
            },
          },
        },
      ],
    };
    const answered = (await session.write.enter(body)) as {
      records: { ref: string }[];
    };
    const [{ ref: sallyRef = "" } = {}] = answered.records;
    assert.match(sallyRef, /^person:[0-9a-f]{12}$/);
    assert.deepEqual(answered.records, [{ ref: sallyRef }]);
    const sally = pod.refs.resolve(sallyRef)!.iri;
    assert.deepEqual(
      pod.store.people().filter((one) => one !== pod.subject),
      [sally],
    );

    const before = held();
    assert.deepEqual(await session.write.enter({ ...body }), answered);
    assert.equal(held(), before);

    const asSally = await pod.session({ requestingPerson: sallyRef });
    const note = (await asSally.write.annotate({
      id: id(),
      text: "She has had this since she was small.",
      about: [asthma.ref],
      purpose: "comment",
    })) as { annotation: string };
    const said = await session.write.annotate({
      id: id(),
      text: "Mum says the same.",
      about: [asthma.ref],
      purpose: "comment",
      saidBy: sallyRef,
    });
    const saidBy = (answer: object) =>
      pod.store
        .activity()
        .items.find(
          ({ id: each }) =>
            each ===
            pod.refs.resolve((answer as { annotation: string }).annotation)
              ?.iri,
        )
        ?.saidBy.map(({ name }) => name);
    assert.deepEqual([saidBy(note), saidBy(said)], [["Sally"], ["Sally"]]);

    // A record she enters reads back from its source with her as its writer, named by her record's name, and the
    // patient as the writer of one the patient enters.
    const family = (await asSally.write.enter({
      id: id(),
      records: [{ kind: "condition", fields: { conditionName: "Migraine" } }],
    })) as Entered;
    const from = (entered: Entered) =>
      pod.store.recordFrom(pod.refs.resolve(entered.records[0]!.ref)!.iri);
    assert.deepEqual(from(family).writers, [
      { id: sally, name: "Sally", kind: "person" },
    ]);
    assert.deepEqual(from(family).activities, []);
    assert.deepEqual(from({ records: [asthma] }).writers, [
      { id: pod.subject, name: "the patient", kind: "person" },
    ]);
  });

  it("refuses what the rules refuse, and writes nothing but its audit record; a reference that names nothing is invalid", async () => {
    const asthmaFields = { conditionName: "Asthma" };
    const record = (kind: string, fields: object) => ({ kind, fields });
    const noOne = await pod.session({ requestingPerson: null });
    const named = await enterAsSubject(
      pod,
      `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> .
@prefix prov: <http://www.w3.org/ns/prov#> .
<urn:uuid:5f0c2a7e-3b1d-4e8a-9c64-2d7b1e0a3f58> a prov:Activity ;
  prov:qualifiedAssociation [ prov:agent <${pod.subject}> ; prov:hadRole cascade:AuthorRole, cascade:PatientRole ] .
<urn:cascade:output-0> a cascade:ProblemOrDiagnosis .
<urn:cascade:output-0-version> prov:specializationOf <urn:cascade:output-0> ; cascade:patient <urn:uuid:428ff610-55f5-8b55-8661-4540e8cb2517> ; cascade:conditionName "Eczema" .
`,
      { match: false },
    );
    assert.equal(named.refused, undefined, named.refused);
    const profileRef = pod.refs.of(
      "urn:uuid:428ff610-55f5-8b55-8661-4540e8cb2517",
    );
    assert.ok(profileRef, "the pod holds no profile");
    const medicine = (fields: object) => ({
      records: [
        record("medication", {
          drugName: "Albuterol inhaler",
          prescribedOrReported: "reportedUse",
          ...fields,
        }),
      ],
    });
    const entering = id();
    const table: [string, Session, object, object, RegExp][] = [
      [
        "no record",
        session,
        { records: [] },
        {},
        /records is a list of at least 1/,
      ],
      [
        "a drafting model named like the record the call enters",
        session,
        {
          id: entering,
          records: [record("condition", asthmaFields)],
          draftedByModel: {
            iri: await enteredRecordName(entering, 0),
            label: "Drafter",
          },
        },
        {},
        /name this call gives what it writes/,
      ],
      [
        "a field the vocabulary does not define",
        session,
        { records: [record("condition", { diagnosisName: "Asthma" })] },
        {},
        /diagnosisName is no property[^]*keys condition takes are[^]*\bconditionName\b/,
      ],
      ...["issued", "created", "retrievedBy"].map(
        (key): [string, Session, object, object, RegExp] => [
          `${key}, a term of Dublin Core or PAV, which no field takes`,
          session,
          { records: [record("condition", { ...asthmaFields, [key]: "x" })] },
          {},
          new RegExp(`${key} is no property`),
        ],
      ),
      [
        "a field of an allergy that no class declares, which its shape names",
        session,
        { records: [record("allergy", { allergyCritcality: "high" })] },
        {},
        /allergyCritcality is no property[^]*\ballergyCriticality\b[^]*\bverificationStatus\b/,
      ],
      [
        "the terms a derivation gives are no keys to enter",
        session,
        medicine({ medicationName: "Albuterol inhaler" }),
        {},
        /medicationName is no property(?![^]*\b(?:statusLifecycle|medicationExposureStart|dispenseRequestQuantity|expectedSupplyDuration|initialFillDuration|numberOfRepeatsAllowed|dispenseRequestValidityPeriodStart|dispenseRequestValidityPeriodEnd)\b)[^]*\bdrugName\b/,
      ],
      [
        "a date that is no date",
        session,
        {
          records: [
            record("condition", { ...asthmaFields, onsetDate: "spring 2019" }),
          ],
        },
        {},
        /a date is written as/,
      ],
      [
        "a time of day with no seconds",
        session,
        { records: [record("observation", { resultValueTimeOfDay: "7:30" })] },
        {},
        /a time of day is written as/,
      ],
      [
        "a day that is not on the calendar",
        session,
        {
          records: [
            record("condition", { ...asthmaFields, onsetDate: "2019-02-30" }),
          ],
        },
        {},
        /a date is written as/,
      ],
      [
        "a number where the range is a string",
        session,
        { records: [record("condition", { conditionName: 5 })] },
        {},
        /conditionName takes xsd:string, not 5/,
      ],
      [
        "a kind the pod files nowhere",
        session,
        { records: [record("symptom", asthmaFields)] },
        {},
        /is no kind of record/,
      ],
      [
        "a medication that does not say where it came from",
        session,
        { records: [record("medication", { drugName: "Albuterol inhaler" })] },
        {},
        /conform to the vocabulary's shapes.*once whether it is a request/s,
      ],
      [
        "a code in a system the vocabulary gives no IRI form",
        session,
        {
          records: [
            record("allergy", {
              allergenName: "Codeine",
              allergenCode: { system: "http://www.whocc.no/atc", code: "R05" },
            }),
          ],
        },
        {},
        /no code system of the vocabulary/,
      ],
      [
        "a nested value",
        session,
        {
          records: [record("condition", { conditionName: { text: "Asthma" } })],
        },
        {},
        /conditionName takes no text: its keys are system and code/,
      ],
      ...(
        [
          [
            "a scalar where the range is a node class, which the schema refuses",
            record("allergy", { allergenName: "Codeine", reaction: "hives" }),
            /reaction is an object/,
          ],
          [
            "an empty object as a node",
            record("allergy", { allergenName: "Codeine", reaction: {} }),
            /reaction: a node holds at least one field/,
          ],
          [
            "a code as a node",
            record("allergy", {
              allergenName: "Codeine",
              reaction: { system: SNOMED, code: "247472004" },
            }),
            /reaction: a code is no node/,
          ],
          [
            "a key of a dosage on a reaction",
            record("allergy", {
              allergenName: "Codeine",
              reaction: { dosageText: "2 tablets" },
            }),
            /dosageText is no property of the AllergyReaction that reaction holds[^]*keys it takes are[^]*\breactionSeverity\b/,
          ],
          [
            "an object where a node's key takes a string",
            record("allergy", {
              allergenName: "Codeine",
              reaction: { onsetDate: "2019", reactionSeverity: { value: 1 } },
            }),
            /reactionSeverity takes xsd:string, not \{/,
          ],
          [
            "a field of a version on a quantity",
            record("medication", {
              drugName: "Albuterol inhaler",
              prescribedOrReported: "reportedUse",
              structuredDosage: {
                dosageDoseQuantity: { drugName: "Albuterol inhaler" },
              },
            }),
            /drugName is no property of the Quantity that dosageDoseQuantity holds[^]*keys it takes are[^]*\bdecimalValue\b/,
          ],
          [
            "a nested value for a key that takes none, which the schema refuses",
            record("medication", {
              drugName: { dosageText: "2 tablets" },
              prescribedOrReported: "reportedUse",
            }),
            /drugName takes no dosageText/,
          ],
          [
            "a nested value for a key whose range is a code's IRI, which the schema refuses",
            record("medication", {
              drugName: "Albuterol inhaler",
              prescribedOrReported: "reportedUse",
              reasonCondition: { dosageText: "x" },
            }),
            /reasonCondition takes no dosageText/,
          ],
          [
            "a dosage on an allergy, a node of another kind",
            record("allergy", {
              allergenName: "Codeine",
              structuredDosage: { dosageText: "2 tablets" },
            }),
            /structuredDosage is not a key of allergy: the keys of allergy that take a nested value are [A-Za-z, ]*\breaction\b/,
          ],
          [
            "a reaction's severity at the allergy's own level",
            record("allergy", {
              allergenName: "peanut",
              reactionSeverity: "mild",
            }),
            /reactionSeverity is a key of a nested value, not of allergy[^]*keys of allergy are[^]*\ballergenName\b/,
          ],
          [
            "a quantity's unit at the medication's own level",
            record("medication", {
              drugName: "Albuterol inhaler",
              prescribedOrReported: "reportedUse",
              unitText: "tablet",
            }),
            /unitText is a key of a nested value, not of medication[^]*keys of medication are[^]*\bdrugName\b/,
          ],
          [
            "an empty list of nodes",
            record("allergy", { allergenName: "Codeine", reaction: [] }),
            /reaction holds an empty list/,
          ],
        ] as [string, object, RegExp][]
      ).map((each): [string, Session, object, object, RegExp] => [
        each[0],
        session,
        { records: [each[1]] },
        {},
        each[2],
      ]),
      [
        "a version where a record is named",
        session,
        {
          records: [
            record("medication", {
              drugName: "Albuterol inhaler",
              prescribedOrReported: "reportedUse",
              reasonCondition: asthma.version,
            }),
          ],
        },
        {},
        /names a version/,
      ],
      [
        "a revision where a record is named",
        session,
        medicine({
          reasonCondition: pod.store.record(asthma.ref)?.current?.revisionRef,
        }),
        {},
        /names a revision/,
      ],
      [
        "a profile where a record is named",
        session,
        medicine({ reasonCondition: profileRef }),
        {},
        /names a profile/,
      ],
      [
        "the id of another body",
        session,
        { id: firstId, records: [record("condition", asthmaFields)] },
        {},
        /names what another call wrote/,
      ],
      [
        "a session for no one, though the body says who said it",
        noOne,
        {
          saidBy: pod.refs.of(pod.subject),
          records: [record("condition", asthmaFields)],
        },
        {},
        /has no recorder/,
      ],
      [
        "a record with no fields: the key's first sentence says what it takes",
        session,
        { records: [{ kind: "condition" }] },
        {},
        /^records\[0\] takes fields: The version's content: .*the system's URI\. It got none\.$/,
      ],
      [
        "a key it does not take",
        session,
        { records: [record("condition", asthmaFields)], pod: "mine" },
        {},
        /enter takes no pod/,
      ],
      [
        "a reference that names nothing",
        session,
        {
          records: [
            record("medication", {
              drugName: "Albuterol inhaler",
              prescribedOrReported: "reportedUse",
              reasonCondition: "condition@r:000000000000",
            }),
          ],
        },
        {
          invalid: [
            { key: "reasonCondition", ref: "condition@r:000000000000" },
          ],
        },
        /^reasonCondition condition@r:000000000000 is no valid reference$/,
      ],
      [
        "a reference that names nothing inside a reaction, as at a record's own level",
        session,
        {
          records: [
            record("allergy", {
              allergenName: "Codeine",
              reaction: { reactionSeverityCode: "condition@r:000000000000" },
            }),
          ],
        },
        {
          invalid: [
            {
              key: "reactionSeverityCode",
              ref: "condition@r:000000000000",
            },
          ],
        },
        /^reactionSeverityCode condition@r:000000000000 is no valid reference$/,
      ],
      [
        "a patient who is not the pod's subject",
        session,
        {
          records: [
            record("condition", {
              ...asthmaFields,
              patient: "https://example.org/someone",
            }),
          ],
        },
        {},
        /patient/,
      ],
      [
        "a version's full name where a record is named",
        session,
        medicine({ reasonCondition: pod.refs.resolve(asthma.version)!.iri }),
        {},
        /version/,
      ],
      [
        "an entry's full name where a record is named",
        session,
        medicine({ reasonCondition: pod.refs.resolve(asthma.entry)!.iri }),
        {},
        /entry/,
      ],
      [
        "the full name of a thing the pod holds that has no reference",
        session,
        medicine({ reasonCondition: firstId }),
        {},
        /held by the pod/,
      ],
      [
        "an integer a number cannot hold exactly",
        session,
        medicine({ dispenseRequest: { numberOfRepeatsAllowed: 1e21 } }),
        {},
        /exactly/,
      ],
      [
        "year 0000",
        session,
        {
          records: [
            record("condition", { ...asthmaFields, onsetDate: "0000" }),
          ],
        },
        {},
        /a date is written as/,
      ],
      [
        "a related person whose relationship is in a system the vocabulary does not hold",
        session,
        {
          records: [
            record("related-person", {
              name: "Dan",
              relationshipToSubject: {
                system: "http://snomed.info/sct",
                code: "66839005",
              },
            }),
          ],
        },
        {},
        /conform to the vocabulary's shapes.*relationship to the subject/s,
      ],
      [
        "a related person's relationship that is a code of no character",
        session,
        {
          records: [
            record("related-person", {
              relationshipToSubject: { system: V3_ROLE, code: "" },
            }),
          ],
        },
        {},
        /a code is \{ system, code \}/,
      ],
      [
        "a related person's givenName, which only name stands for",
        session,
        { records: [record("related-person", { givenName: "Dan" })] },
        {},
        /givenName.*related-person|related-person.*givenName/s,
      ],
      [
        "a condition's givenName",
        session,
        {
          records: [record("condition", { ...asthmaFields, givenName: "Foo" })],
        },
        {},
        /givenName.*condition/s,
      ],
      [
        "a condition's name, which only a related person has",
        session,
        { records: [record("condition", { ...asthmaFields, name: "Foo" })] },
        {},
        /name.*related person.*condition|name.*condition.*related person/s,
      ],
      [
        "a session for no one, with no saidBy, entering",
        noOne,
        { records: [record("condition", asthmaFields)] },
        {},
        /entry names who said it/,
      ],
    ];
    const problems: string[] = [];
    for (const [why, on, body, invalid, reason] of table) {
      const call = { id: id(), ...body };
      const before = held();
      const calls = audits().length;
      try {
        const answered = (await on.write.enter(call as never)) as Record<
          string,
          unknown
        >;
        assert.equal(answered["written"], false, why);
        assert.equal(
          "invalid" in invalid
            ? answered["invalid"] !== undefined
            : answered["refused"] !== undefined,
          true,
          `${why}: ${JSON.stringify(answered)}`,
        );
        if ("invalid" in invalid)
          assert.deepEqual(answered["invalid"], invalid.invalid, why);
        assert.match(
          String(answered["refused"] ?? audits()[0]?.refusedBecause),
          reason,
          why,
        );
        assert.equal(held(), before, why);
        assert.equal(audits().length, calls + 1, why);
        assert.equal(audits()[0]?.outcome, "refused", why);
      } catch (error) {
        problems.push(`${why}: ${(error as Error).message.split("\n")[0]}`);
      }
    }
    assert.deepEqual(problems, []);
  });

  it("writes a decimal exactly, in no exponent form, however small or large", async () => {
    const periods = [1e-21, 1.5e-7, 2e21, 0.1];
    const answered = (await session.write.enter({
      id: id(),
      records: periods.map((dosageRepeatPeriod) => ({
        kind: "medication",
        fields: {
          drugName: "Albuterol inhaler",
          prescribedOrReported: "reportedUse",
          structuredDosage: { dosageRepeatPeriod },
        },
      })),
    })) as Entered;
    assert.deepEqual(
      answered.records.map(
        ({ entry: ref }) =>
          entry(ref).fields.find(({ field }) =>
            field.endsWith("#dosageRepeatPeriod"),
          )?.value,
      ),
      [
        "0.000000000000000000001",
        "0.00000015",
        "2000000000000000000000",
        "0.1",
      ],
    );
  });

  it("enters a medication as a supplement, which its row says and notSupplement leaves out; one that says nothing, or says it is not, stays, and a supplement that is no boolean is refused", async () => {
    const drug = (drugName: string, more: object) => ({
      kind: "medication" as const,
      fields: { drugName, prescribedOrReported: "reportedUse", ...more },
    });
    await session.write.enter({
      id: id(),
      records: [
        drug("Supplement test melatonin", { supplement: true }),
        drug("Supplement test lisinopril", {}),
        drug("Supplement test vitamin", { supplement: false }),
      ],
    });
    const listed = (more: object) =>
      pod.store
        .entries({ kind: "medication", q: "Supplement test", ...more })
        .items.map((row) => [
          row.name,
          (row as { supplement?: true }).supplement,
        ]);
    assert.deepEqual(listed({ sort: "name" }), [
      ["Supplement test lisinopril", undefined],
      ["Supplement test melatonin", true],
      ["Supplement test vitamin", undefined],
    ]);
    assert.deepEqual(
      listed({ notSupplement: true }).map(([name]) => name),
      ["Supplement test lisinopril", "Supplement test vitamin"],
    );
    assert.deepEqual(
      listed({ notSupplement: false }).map(([name]) => name),
      ["Supplement test melatonin"],
    );
    const before = audits().length;
    const refused = (await session.write.enter({
      id: id(),
      records: [drug("Supplement test bad", { supplement: "yes" })],
    })) as { written?: false; refused?: string };
    assert.equal(refused.written, false);
    assert.match(refused.refused ?? "", /supplement/);
    assert.equal(audits().length, before + 1, "the refusal is audited");
  });

  it("takes the keys a kind's shape names on its versions (sh:inversePath prov:specializationOf), a lab result's workflowStatus, a medication's prescribedOrReported and a variant's hgvsCodingDnaExpression, and still refuses a key of no kind's", async () => {
    const answered = (await session.write.enter({
      id: id(),
      records: [
        {
          kind: "lab-result",
          fields: {
            testName: "Potassium",
            resultValueKind: `${CASCADE}TextResultValue`,
            resultValueText: "5.9",
            workflowStatus: "final",
          },
        },
        {
          kind: "medication",
          fields: {
            drugName: "Albuterol inhaler",
            prescribedOrReported: "reportedUse",
          },
        },
        {
          kind: "variant",
          fields: { hgvsCodingDnaExpression: "NM_000546.6:c.743G>A" },
        },
      ],
    })) as Entered & { written?: false; refused?: string };
    assert.equal(answered.refused, undefined, answered.refused);
    const keys = answered.records.map(({ entry: ref }) =>
      entry(ref)
        .fields.map(({ field }) => field.slice(CASCADE.length))
        .filter((key) =>
          [
            "workflowStatus",
            "prescribedOrReported",
            "hgvsCodingDnaExpression",
          ].includes(key),
        ),
    );
    assert.deepEqual(keys, [
      ["workflowStatus"],
      ["prescribedOrReported"],
      ["hgvsCodingDnaExpression"],
    ]);
    const refused = (await session.write.enter({
      id: id(),
      records: [
        { kind: "lab-result", fields: { testName: "Potassium", notAKey: "x" } },
      ],
    })) as { written?: false; refused?: string };
    assert.equal(refused.written, false);
    assert.match(refused.refused ?? "", /notAKey/);
  });

  describe("nested values", () => {
    const VERSION = iri("urn:cascade:this-version");
    const hives = {
      reactionManifestationText: "Hives",
      reactionSeverity: "mild",
    };
    const wheezing = {
      reactionManifestationText: "Wheezing",
      reactionSeverity: "severe",
    };
    const allergy = (allergenName: string, reaction: EnterNodes) => ({
      kind: "allergy",
      fields: { allergenName, reaction },
    });
    const member = (record: Entered["records"][number]) =>
      (
        pod.store.entry(pod.refs.resolve(record.entry)!.iri, {
          include: ["members"],
        })!.members as unknown as (Included & { ref: string })[]
      ).find(({ ref }) => ref === record.ref)!;
    const stepsOf = (record: Entered["records"][number], nodes: string[]) => {
      const version = pod.refs.resolve(record.version)!.iri;
      return nodes.map((node) => {
        assert.ok(node.startsWith(`${version}#`), `${node} is in ${version}`);
        return node.slice(version.length + 1);
      });
    };
    /** The names an adapter's import of the same facts gives each reaction: the converter's rule, run by the runtime's own. */
    const named = async (reactions: Record<string, string>[]) => {
      const rows = reactions.flatMap((each, at): Triple[] => [
        [VERSION, iri(`${CASCADE}reaction`), blank(`r${at}`)],
        ...Object.entries(each).map(([key, text]): Triple => [
          blank(`r${at}`),
          iri(`${CASCADE}${key}`),
          literal(text),
        ]),
      ]);
      return (await namedNodes(rows))
        .filter(([, p]) => p.value === `${CASCADE}reaction`)
        .map(([, , o]) => o.value.slice(`${VERSION.value}#`.length));
    };

    it("enters an allergy with two reactions as two reaction nodes named as an adapter's import names them, in whichever order they are given", async () => {
      const answered = (await session.write.enter({
        id: id(),
        records: [
          allergy("Nested test peanut", [hives, wheezing]),
          allergy("Nested test shellfish", [wheezing, hives]),
        ],
      })) as Entered;
      const [first, second] = answered.records as [
        Entered["records"][number],
        Entered["records"][number],
      ];
      const expected = (await named([hives, wheezing])).sort();
      for (const record of [first, second]) {
        const reactions = member(record).reactions ?? [];
        assert.deepEqual(
          stepsOf(
            record,
            reactions.map(({ node }) => node),
          ).sort(),
          expected,
        );
        assert.deepEqual(
          reactions
            .map(({ manifestationTexts, severity }) => [
              manifestationTexts?.[0],
              severity,
            ])
            .sort(),
          [
            ["Hives", "mild"],
            ["Wheezing", "severe"],
          ],
        );
      }
      assert.equal("dosagesMerged" in first, false);
    });

    it("enters a medication with a dosage, its dose a quantity node under it", async () => {
      const answered = (await session.write.enter({
        id: id(),
        records: [
          {
            kind: "medication",
            fields: {
              drugName: "Nested test ibuprofen",
              prescribedOrReported: "reportedUse",
              structuredDosage: {
                dosageText: "2 tablets daily",
                dosageRepeatFrequency: 1,
                dosageRepeatPeriod: 1,
                dosageRepeatPeriodUnit: "d",
                dosageDoseQuantity: {
                  writtenValue: "2",
                  decimalValue: 2,
                  unitText: "tablets",
                },
              },
            },
          },
        ],
      })) as Entered;
      const [only] = answered.records;
      const [dosage] = member(only!).dosages ?? [];
      assert.deepEqual(
        {
          dose: dosage?.dose,
          unit: dosage?.doseUnitText,
          every: dosage?.frequency,
        },
        { dose: "2", unit: "tablets", every: "1" },
      );
      const nodes = entry(only!.entry)
        .fields.map((fact) => (fact as { node?: string }).node)
        .filter((node): node is string => node !== undefined);
      const steps = stepsOf(only!, nodes);
      assert.ok(
        steps.some((step) =>
          /^structured-dosage-[\w-]{16}-dosage-dose-quantity-[\w-]{16}$/.test(
            step,
          ),
        ),
        steps.join(", "),
      );
    });

    it("enters a medication's dispense request as a node of its version, whose values facts() and an entry's members give under its part", async () => {
      const answered = (await session.write.enter({
        id: id(),
        records: [
          {
            kind: "medication",
            fields: {
              drugName: "Nested test metformin",
              prescribedOrReported: "prescribed",
              dispenseRequest: {
                dispenseRequestValidityPeriodStart: "2026-01-01",
                dispenseRequestValidityPeriodEnd: "2026-12-31",
                numberOfRepeatsAllowed: 2,
                expectedSupplyDuration: {
                  writtenValue: "30",
                  decimalValue: 30,
                  ucumUnit: "d",
                },
                dispenseRequestQuantity: {
                  writtenValue: "60",
                  decimalValue: 60,
                  unitText: "tablets",
                },
              },
            },
          },
        ],
      })) as Entered;
      const [only] = answered.records;
      const given = (facts: unknown) =>
        (facts as { field: string; value: string; part?: string }[])
          .filter(({ part }) => part?.startsWith("dispenseRequest"))
          .map(
            ({ field, value, part }) =>
              `${part} ${field.slice(field.indexOf("#") + 1)} ${value}`,
          )
          .sort();
      const stated = [
        "dispenseRequest dispenseRequestValidityPeriodEnd 2026-12-31",
        "dispenseRequest dispenseRequestValidityPeriodStart 2026-01-01",
        "dispenseRequest numberOfRepeatsAllowed 2",
        "dispenseRequest/dispenseRequestQuantity decimalValue 60",
        "dispenseRequest/dispenseRequestQuantity unitText tablets",
        "dispenseRequest/dispenseRequestQuantity writtenValue 60",
        "dispenseRequest/expectedSupplyDuration decimalValue 30",
        "dispenseRequest/expectedSupplyDuration ucumUnit d",
        "dispenseRequest/expectedSupplyDuration writtenValue 30",
      ];
      assert.deepEqual(given(entry(only!.entry).fields), stated);
      const held = member(only!) as unknown as { fields: unknown };
      assert.deepEqual(given(held.fields), stated);
    });

    /** The vocabulary's folder, as the runtime under test finds it. */
    const vocabularyFolder = async () => {
      const root = findRoot(dirname(fileURLToPath(import.meta.url)));
      return (await resolveVocabulary(root, await readConfig(root))).folder;
    };
    /** The node names a vocabulary vector's canonical content holds, after the version's `#`. */
    const vectorNames = async (file: string) =>
      [
        ...new Set(
          [
            ...(
              await readFile(
                join(
                  await vocabularyFolder(),
                  "tests",
                  "vectors",
                  "naming",
                  "content",
                  file,
                ),
                "utf8",
              )
            ).matchAll(/<urn:cascade:this-version#([^>]+)>/g),
          ].map(([, step]) => step!),
        ),
      ].sort();
    const enteredNames = (record: Entered["records"][number]) => {
      const version = pod.refs.resolve(record.version)!.iri;
      const names = new Set<string>();
      const seen = member(record) as unknown as Record<string, unknown>;
      const walk = (value: unknown): void => {
        if (Array.isArray(value)) value.forEach(walk);
        else if (typeof value === "object" && value !== null)
          for (const [key, inner] of Object.entries(value))
            if (key === "node" && typeof inner === "string")
              names.add(inner.slice(version.length + 1));
            else walk(inner);
      };
      walk(seen);
      walk(entry(record.entry).fields);
      return [...names].sort();
    };

    it("names the nodes of a dosage and of a result quantity as the vocabulary's naming vectors name them", async () => {
      const answered = (await session.write.enter({
        id: id(),
        records: [
          {
            kind: "medication",
            fields: {
              drugName: "Vector test dosage",
              prescribedOrReported: "reportedUse",
              structuredDosage: {
                dosageRepeatFrequency: 1,
                dosageRepeatPeriod: 1,
                dosageRepeatPeriodUnit: "d",
                dosageBoundsPeriodStart: "2026-03-01",
                dosageDoseQuantity: {
                  writtenValue: "2",
                  decimalValue: 2,
                  unitText: "tablet",
                },
              },
            },
          },
          {
            kind: "lab-result",
            fields: {
              testName: "Vector test result",
              resultValueKind: `${CASCADE}QuantityResultValue`,
              resultQuantity: {
                writtenValue: "5.4",
                decimalValue: 5.4,
                ucumUnit: "mmol/L",
              },
            },
          },
          {
            kind: "observation",
            fields: {
              testName: "Vector test blood pressure",
              testCode: "http://loinc.org/rdf/85354-9",
              component: [8480, 8462].map((code, at) => ({
                testCode: `http://loinc.org/rdf/${code}-${at === 0 ? 6 : 4}`,
                resultValueKind: `${CASCADE}QuantityResultValue`,
                resultQuantity: {
                  writtenValue: at === 0 ? "120" : "80",
                  decimalValue: at === 0 ? 120 : 80,
                  ucumUnit: "mm[Hg]",
                },
              })),
            },
          },
        ],
      })) as Entered;
      assert.ok(answered.records, JSON.stringify(answered));
      const [dosage, result, pressure] = answered.records as [
        Entered["records"][number],
        Entered["records"][number],
        Entered["records"][number],
      ];
      assert.deepEqual(
        enteredNames(dosage),
        await vectorNames("node-one-dosage.nq"),
      );
      assert.deepEqual(
        enteredNames(result),
        await vectorNames("node-result-quantity.nq"),
      );
      assert.deepEqual(
        enteredNames(pressure),
        await vectorNames("node-components-of-a-blood-pressure.nq"),
      );
    });

    it("enters two identical components as one node, and says nothing of it", async () => {
      const component = {
        testCode: "http://loinc.org/rdf/8480-6",
        resultValueKind: `${CASCADE}QuantityResultValue`,
        resultQuantity: {
          writtenValue: "120",
          decimalValue: 120,
          ucumUnit: "mm[Hg]",
        },
      };
      const answered = (await session.write.enter({
        id: id(),
        records: [
          {
            kind: "observation",
            fields: {
              testName: "Nested test identical components",
              component: [component, { ...component }],
            },
          },
        ],
      })) as Entered & { records: { componentsMerged?: unknown }[] };
      assert.ok(answered.records, JSON.stringify(answered));
      const [record] = answered.records as [Entered["records"][number]];
      assert.equal(
        (
          (member(record) as unknown as { components?: unknown[] })
            .components ?? []
        ).length,
        1,
      );
      assert.equal(answered.records[0]?.componentsMerged, undefined);
    });

    it("enters a condition's stage, evidence and age, a vaccination's protocol and reaction and a procedure's device, each as its member gives it back", async () => {
      const answered = (await session.write.enter({
        id: id(),
        records: [
          {
            kind: "condition",
            fields: {
              conditionName: "Nodes, entered",
              stage: { stageSummaryText: "Stage IIA" },
              evidence: { evidenceText: "Lump" },
              ageAtOnset: {
                writtenValue: "42",
                decimalValue: 42,
                ucumUnit: "a",
              },
            },
          },
          {
            kind: "immunization",
            fields: {
              vaccineName: "Nodes, entered",
              protocolApplied: { doseNumber: "booster" },
              vaccinationReaction: { reactionManifestationText: "Fever" },
            },
          },
          {
            kind: "procedure",
            fields: {
              procedureName: "Nodes, entered",
              focalDevice: { focalDeviceText: "Knee prosthesis" },
              procedureCategory: { system: SNOMED, code: "387713003" },
            },
          },
        ],
      })) as Entered;
      assert.ok(answered.records, JSON.stringify(answered));
      const memberOf = (kind: string) =>
        (
          pod.store.entries({
            kind,
            q: "Nodes, entered",
            include: ["members"],
          }).items as unknown as { members: Record<string, unknown>[] }[]
        )[0]?.members[0] ?? {};
      const condition = memberOf("condition");
      const [stage] = condition["stages"] as { summary: unknown }[];
      const [evidence] = condition["evidence"] as { code: unknown }[];
      assert.deepEqual(
        [stage?.summary, evidence?.code, condition["statedOnset"]],
        [
          { text: "Stage IIA" },
          { texts: ["Lump"] },
          { age: { value: "42", unit: "a" } },
        ],
      );
      const vaccination = memberOf("immunization");
      const [protocol] = vaccination["protocolsApplied"] as {
        doseNumber: unknown;
      }[];
      const [reaction] = vaccination["vaccinationReactions"] as {
        manifestationTexts: unknown;
      }[];
      assert.deepEqual(
        [protocol?.doseNumber, reaction?.manifestationTexts],
        ["booster", ["Fever"]],
      );
      const procedure = memberOf("procedure");
      const [device] = procedure["focalDevices"] as { text: unknown }[];
      assert.deepEqual(
        [device?.text, procedure["procedureCategories"]],
        ["Knee prosthesis", [{ system: SNOMED, code: "387713003" }]],
      );
    });

    it("enters a medication's ingredient, batch, first fill and substitution and a relative's condition as nodes, the condition never one of the person's", async () => {
      const code = { system: SNOMED, code: "254837009" };
      const answered = (await session.write.enter({
        id: id(),
        records: [
          {
            kind: "condition",
            fields: {
              conditionName: "Shared with a relative",
              conditionCode: code,
            },
          },
          {
            kind: "family-history",
            fields: {
              relationshipToSubjectText: "Mother",
              familyMemberCondition: {
                familyConditionText: "Shared with a relative",
                familyConditionCode: code,
              },
            },
          },
          {
            kind: "medication",
            fields: {
              drugName: "Parts, entered",
              prescribedOrReported: "prescribed",
              ingredient: { ingredientText: "Amlodipine" },
              batch: { batchLotNumber: "A1" },
              requestedSubstitution: { substitutionAllowed: true },
              dispenseRequest: {
                initialFill: {
                  initialFillQuantity: {
                    writtenValue: "60",
                    decimalValue: 60,
                    ucumUnit: "a",
                  },
                },
              },
            },
          },
          {
            kind: `${CASCADE}MedicationDispense`,
            fields: {
              drugName: "Parts, entered",
              dispensedSubstitution: { wasSubstituted: false },
            },
          },
        ],
      })) as Entered;
      assert.ok(answered.records, JSON.stringify(answered));
      const [condition, mother, medication, dispense] = answered.records.map(
        (record) => member(record) as unknown as Record<string, unknown>,
      );
      assert.deepEqual(
        [mother?.["conditions"], condition?.["conditions"]].map((each) =>
          (each as { condition: unknown }[] | undefined)?.map(
            (one) => one.condition,
          ),
        ),
        [
          [
            {
              text: "Shared with a relative",
              codes: ["http://snomed.info/id/254837009"],
            },
          ],
          undefined,
        ],
      );
      assert.equal(
        pod.store.entry(pod.refs.resolve(answered.records[0]!.entry)!.iri, {
          include: ["members"],
        })!.members!.length,
        1,
        "a relative's condition is matched to none of the person's",
      );
      assert.deepEqual(
        [
          (medication?.["ingredients"] as { item: unknown }[])[0]?.item,
          (medication?.["batch"] as { lotNumber: unknown }).lotNumber,
          (medication?.["initialFill"] as { quantity: unknown }).quantity,
          (medication?.["requestedSubstitution"] as { allowed: unknown })
            .allowed,
          medication?.["dispensedSubstitution"],
          (dispense?.["dispensedSubstitution"] as { wasSubstituted: unknown })
            .wasSubstituted,
        ],
        [
          { text: "Amlodipine" },
          "A1",
          { value: "60", unit: "a" },
          true,
          undefined,
          false,
        ],
      );
    });

    it("enters a time of day, a true or false and a sampled series with its origin under it, and a report's image, each as its list gives it back", async () => {
      const answered = (await session.write.enter({
        id: id(),
        records: [
          {
            kind: "observation",
            fields: {
              testName: "Value kinds, entered",
              resultValueKind: `${CASCADE}SampledDataResultValue`,
              component: [
                {
                  testName: "Fasting",
                  resultValueKind: `${CASCADE}BooleanResultValue`,
                  resultValueBoolean: true,
                },
                {
                  testName: "Woke at",
                  resultValueKind: `${CASCADE}TimeResultValue`,
                  resultValueTimeOfDay: "07:30:00",
                },
              ],
              sampledData: {
                sampleIntervalMilliseconds: 10,
                sampledDataDimensions: 1,
                sampledDataOrigin: {
                  writtenValue: "0",
                  decimalValue: 0,
                  ucumUnit: "mV",
                },
              },
            },
          },
          {
            kind: "report",
            fields: {
              reportName: "Image, entered",
              media: { mediaComment: "Slide 1" },
            },
          },
        ],
      })) as Entered;
      assert.ok(answered.records, JSON.stringify(answered));
      const memberOf = (kind: string, q: string) =>
        (
          pod.store.entries({ kind, q, include: ["members"] })
            .items as unknown as { members: Record<string, unknown>[] }[]
        )[0]?.members[0];
      const shown = memberOf("observation", "Value kinds, entered");
      const parts = shown?.["components"] as Record<string, unknown>[];
      assert.deepEqual(
        Object.fromEntries(parts.map((part) => [part["name"], part["value"]])),
        { Fasting: "true", "Woke at": "07:30:00" },
      );
      const series = shown?.["sampledData"] as Record<string, unknown>;
      assert.deepEqual(
        [series["origin"], series["originUnit"], series["traceNotSent"]],
        ["0", "mV", true],
      );
      const [image] = memberOf("report", "Image, entered")?.["media"] as Record<
        string,
        unknown
      >[];
      assert.equal(image?.["comment"], "Slide 1");
    });

    it("writes a decimal as an adapter's import writes it: 1.5 for the number, the text 1.50 beside it", async () => {
      const XSD_DECIMAL = "http://www.w3.org/2001/XMLSchema#decimal";
      const answered = (await session.write.enter({
        id: id(),
        records: [
          {
            kind: "lab-result",
            fields: {
              testName: "Vector test fraction",
              resultValueKind: `${CASCADE}QuantityResultValue`,
              resultQuantity: {
                writtenValue: "1.50",
                decimalValue: 1.5,
                ucumUnit: "mmol/L",
              },
            },
          },
        ],
      })) as Entered;
      assert.ok(answered.records, JSON.stringify(answered));
      const imported = await namedNodes([
        [VERSION, iri(`${CASCADE}resultQuantity`), blank("q")],
        [blank("q"), iri(`${CASCADE}writtenValue`), literal("1.50")],
        [
          blank("q"),
          iri(`${CASCADE}decimalValue`),
          literal("1.5", XSD_DECIMAL),
        ],
        [blank("q"), iri(`${CASCADE}ucumUnit`), literal("mmol/L")],
      ]);
      assert.deepEqual(
        enteredNames(answered.records[0]!),
        imported
          .filter(([, p]) => p.value === `${CASCADE}resultQuantity`)
          .map(([, , o]) => o.value.slice(`${VERSION.value}#`.length)),
      );
    });

    it("enters who took part as a participant node under the link that says its part, at the visit named by reference, and refuses a practitioner on its own", async () => {
      const visits = (await session.write.enter({
        id: id(),
        records: [
          {
            kind: "encounter",
            fields: {
              encounterTypeName: "Entered visit",
              encounterPeriodStart: "2026-04-01",
              encounterParticipant: { name: "Dr. Entered" },
            },
          },
        ],
      })) as Entered;
      const visit = visits.records[0]!;
      const procedures = (await session.write.enter({
        id: id(),
        records: [
          {
            kind: "procedure",
            fields: {
              procedureName: "Entered biopsy",
              encounter: visit.ref,
              performer: {
                name: "Dr. Entered",
                participantOrganizationName: "Lakeside",
              },
            },
          },
        ],
      })) as Entered;
      const procedure = member(procedures.records[0]!) as unknown as {
        performers: { name: string; organizationName: string }[];
        encounters: { ref: string }[];
      };
      assert.deepEqual(
        procedure.performers.map(({ name, organizationName }) => [
          name,
          organizationName,
        ]),
        [["Dr. Entered", "Lakeside"]],
      );
      assert.deepEqual(
        procedure.encounters.map(({ ref }) => ref),
        [visit.ref],
      );
      const written = held();
      const refused = (await session.write.enter({
        id: id(),
        records: [{ kind: "practitioner", fields: { name: "Dr. Alone" } }],
      })) as { written?: false; refused?: string };
      assert.equal(refused.written, false);
      assert.match(refused.refused ?? "", /not entered on its own/);
      assert.equal(JSON.parse(held())[1].length, JSON.parse(written)[1].length);
    });

    it("lists as nested keys exactly what the schema lists, and every class the ontology names as a node a person states", async () => {
      const folder = await vocabularyFolder();
      const shapes = await Shapes.read(
        new FolderFiles(folder),
        () => new OxigraphStore(),
      );
      const vocabulary = vocabularyOf(shapes);
      const keys = [...vocabulary.properties]
        .filter(
          ([, { node, domains, iri: name }]) =>
            node !== undefined &&
            domains.length > 0 &&
            !domains.every((each) => NODE_CLASSES.includes(each)) &&
            !vocabulary.derived.has(name),
        )
        .map(([key]) => key)
        .sort();
      const schema = JSON.parse(
        await readFile(join(folder, "api", "enter.schema.json"), "utf8"),
      ) as {
        $defs: {
          record: { properties: { fields: { properties: object } } };
        };
      };
      assert.deepEqual(
        keys,
        Object.keys(schema.$defs.record.properties.fields.properties).sort(),
      );
      // The vocabulary marks no node class a person states (cascade-vocabulary#846): a class whose comment says
      // NestedNodeNamingRule is one, but for these three, which `enter` does not take.
      const OTHER = ["Attachment", "PaddedDateTime", "ValueAbsentForReason"];
      const commented = shapes.terms
        .filter(
          ([s, p, o]) =>
            p.value === "http://www.w3.org/2000/01/rdf-schema#comment" &&
            s.value.startsWith(CASCADE) &&
            o.value.includes("NestedNodeNamingRule") &&
            shapes.terms.some(
              ([a, b, c]) =>
                a.value === s.value &&
                b.value === "http://www.w3.org/1999/02/22-rdf-syntax-ns#type" &&
                c.value === "http://www.w3.org/2002/07/owl#Class",
            ),
        )
        .map(([s]) => s.value.slice(CASCADE.length))
        .filter((name) => !OTHER.includes(name))
        .sort();
      assert.deepEqual(
        commented,
        NODE_CLASSES.map((each) => each.slice(CASCADE.length)).sort(),
      );
    });

    it("says of two dosages that merge, never of reactions or quantities that do", async () => {
      const dose = {
        dosageText: "1 tablet at night",
        dosageDoseQuantity: {
          writtenValue: "1",
          decimalValue: 1,
          unitText: "tablet",
        },
      };
      const medicine = (name: string, dosages: EnterNode[]) => ({
        kind: "medication",
        fields: {
          drugName: name,
          prescribedOrReported: "reportedUse",
          structuredDosage: dosages,
        },
      });
      const body = {
        id: id(),
        records: [
          medicine("Nested test twice", [dose, { ...dose }]),
          medicine("Nested test thrice", [dose, { ...dose }, { ...dose }]),
          medicine("Nested test apart", [
            dose,
            { ...dose, dosageText: "2 tablets" },
          ]),
          allergy("Nested test twice hives", [hives, { ...hives }]),
        ],
      };
      const answered = (await session.write.enter(body)) as unknown as {
        records: Merged[];
      };
      const [twice, thrice, apart, hived] = answered.records as [
        Merged,
        Merged,
        Merged,
        Merged,
      ];
      for (const [record, count] of [
        [twice, 2],
        [thrice, 3],
      ] as const) {
        const [only] = member(record).dosages ?? [];
        assert.equal(member(record).dosages?.length, 1);
        assert.equal(only?.dose, "1");
        const merged = record.dosagesMerged ?? [];
        assert.equal(merged.length, 1);
        assert.equal(merged[0]?.count, count);
        const [step] = stepsOf(record, [merged[0]!.node]);
        assert.match(step!, /^structured-dosage-[\w-]{16}$/);
      }
      assert.equal(member(apart).dosages?.length, 2);
      assert.equal("dosagesMerged" in apart, false);
      assert.equal(member(hived).reactions?.length, 1);
      assert.equal("dosagesMerged" in hived, false);
      const again = await session.write.enter(body);
      assert.deepEqual(again, answered, "a retry says what the first call did");
    });
  });
});
