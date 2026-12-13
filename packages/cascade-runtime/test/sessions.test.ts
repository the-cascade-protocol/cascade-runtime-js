import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Refusal } from "@cascade-runtime/runtime";
import { openPod, type Pod } from "cascade-runtime";
import { enterTurtle, judgeTurtle } from "../src/turtle-writes.js";
import { checkedPod } from "./answers.js";

// A pod an app opens names the app by its package.json, reads only, and takes every write on a session that names the
// person it is made for. Each write leaves an audit record, a refused one too (runtime/audit.feature, U1).

const APP = { name: "example-health", version: "0.9.0" };

/** An entry of one medication, the subject's, under a session the app mints. */
function entry(subject: string): string {
  return `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> .
@prefix prov: <http://www.w3.org/ns/prov#> .
<urn:uuid:${crypto.randomUUID()}> a prov:Activity ;
    prov:qualifiedAssociation [ prov:agent <${subject}> ; prov:hadRole cascade:AuthorRole, cascade:PatientRole ] .
<urn:cascade:output-0> a cascade:PrescribedOrReportedMedication .
<urn:cascade:output-0-version> prov:specializationOf <urn:cascade:output-0> ;
    cascade:drugName "loratadine 10 MG Oral Tablet" ;
    cascade:prescribedOrReported "reportedUse" ; cascade:workflowStatus "active" ; cascade:patient <${subject}> .`;
}

describe("Writing for a person, through an app · openPod({ app }), pod.session(), pod.store.audit()", () => {
  let pod: Pod;
  let noApp: Pod;
  before(async () => {
    [pod, noApp] = await Promise.all([
      openPod(undefined, { app: APP }).then(checkedPod),
      openPod(),
    ]);
  });
  after(() => Promise.all([pod.close(), noApp.close()]));

  it("gives a pod no write of its own: every write is made on a session", () => {
    assert.deepEqual(
      ["enter", "judge"].filter((write) => write in pod),
      [],
    );
  });

  it("records each write a session makes, a refused one too: the person, the app's package, the call and how it ended", async () => {
    const session = await pod.session({ requestingPerson: pod.subject });
    const entered = await enterTurtle(session, entry(pod.subject));
    assert.equal(entered.refused, undefined, entered.refused);
    const refused = await judgeTurtle(session, "no Turtle at all");
    assert.notEqual(refused.refused, undefined);
    const [medication] = pod.store.entries({
      kind: "medication",
      fields: ["id"],
    }).items;
    const record = pod.store.entry(medication?.id ?? "")?.members[0]?.record;
    const { items } = pod.store.audit();
    assert.deepEqual(
      items
        .map(
          ({
            action,
            outcome,
            refusedBecause,
            requestedBy,
            app,
            entities,
          }) => ({
            action,
            outcome,
            saysWhy: refusedBecause !== null,
            requestedBy: requestedBy?.name,
            app,
            entities,
          }),
        )
        .sort((a, b) => (a.action < b.action ? -1 : 1)),
      [
        {
          action: "enter",
          outcome: "succeeded",
          saysWhy: false,
          requestedBy: "the patient",
          app: "pkg:npm/example-health@0.9.0",
          entities: [record],
        },
        {
          action: "judge",
          outcome: "refused",
          saysWhy: true,
          requestedBy: "the patient",
          app: "pkg:npm/example-health@0.9.0",
          entities: [],
        },
      ],
    );
  });

  it("refuses an entry and a judgment on a session for no one when the Turtle names no recorder, and records each refusal as asked by no one", async () => {
    const session = await pod.session({ requestingPerson: null });
    const [medication] = pod.store.entries({
      kind: "medication",
      fields: ["id"],
    }).items;
    const member = pod.store.entry(medication?.id ?? "")?.members[0]?.record;
    const judgment = `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> .
@prefix prov: <http://www.w3.org/ns/prov#> .
<urn:cascade:this-judgment> a cascade:Judgment ;
    cascade:verdict cascade:Erroneous ;
    prov:hadMember <${member}> ;
    prov:wasAttributedTo <${pod.subject}> ;
    prov:wasGeneratedBy [ prov:qualifiedAssociation [ prov:agent <${pod.subject}> ; prov:hadRole cascade:PatientRole ] ] .`;
    const refused = [
      await enterTurtle(session, entry(pod.subject)),
      await judgeTurtle(session, judgment),
    ].map((done) => done.refused ?? "");
    for (const why of refused) assert.match(why, /names no recorder/);
    assert.deepEqual(
      pod.store
        .audit()
        .items.filter(({ requestedBy }) => requestedBy === null)
        .map(({ action, outcome }) => ({ action, outcome }))
        .sort((x, y) => (x.action < y.action ? -1 : 1)),
      [
        { action: "enter", outcome: "refused" },
        { action: "judge", outcome: "refused" },
      ],
    );
  });

  it("takes the subject by a person: reference, and no one when null is given on purpose", async () => {
    const [byReference, forNoOne] = await Promise.all([
      pod.session({ requestingPerson: pod.refs.of(pod.subject)! }),
      pod.session({ requestingPerson: null }),
    ]);
    assert.deepEqual(
      [byReference.requestingPerson, forNoOne.requestingPerson],
      [pod.subject, null],
    );
  });

  it("refuses a session for anyone the pod does not hold, for no one not named on purpose, and on a pod opened with no app", async () => {
    const asked: [string, () => Promise<unknown>][] = [
      [
        "a person the pod does not hold",
        () =>
          pod.session({
            requestingPerson: "urn:uuid:7d1c2b3a-0f4e-4a5b-9c6d-8e7f6a5b4c3d",
          }),
      ],
      [
        "a person: reference to no one",
        () => pod.session({ requestingPerson: "person:000000000000" }),
      ],
      [
        "an empty requesting person",
        () => pod.session({ requestingPerson: "" }),
      ],
      ["no requesting person", () => pod.session({} as never)],
      [
        "a requesting person that is no string",
        () => pod.session({ requestingPerson: 7 as never }),
      ],
      [
        "a pod opened with no app",
        () => noApp.session({ requestingPerson: null }),
      ],
    ];
    const taken: string[] = [];
    for (const [what, call] of asked)
      try {
        await call();
        taken.push(what);
      } catch (error) {
        assert.ok(error instanceof Refusal, `${what}: ${String(error)}`);
      }
    assert.deepEqual(taken, []);
  });

  it("refuses an app that is no package's name and version", async () => {
    const given: [string, unknown][] = [
      ["no name", { version: "1.0.0" }],
      ["an empty version", { name: "example-health", version: "" }],
      ["a version with a slash", { name: "example-health", version: "1/0" }],
      ["a string", "example-health@1.0.0"],
    ];
    const taken: string[] = [];
    for (const [what, app] of given)
      try {
        await (await openPod(undefined, { app: app as never })).close();
        taken.push(what);
      } catch (error) {
        assert.ok(error instanceof TypeError, `${what}: ${String(error)}`);
      }
    assert.deepEqual(taken, []);
  });
});
