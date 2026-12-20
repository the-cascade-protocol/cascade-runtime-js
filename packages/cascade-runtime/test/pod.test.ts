import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { crc32, deflateRawSync } from "node:zlib";
import { openPod, ownerAbout } from "cascade-runtime";
import {
  judgeAsSubject,
  openWithSession,
  refusal,
  written,
} from "./writing.js";
import type { Pod } from "cascade-runtime";
import { kitDownload } from "cascade-runtime/fixtures";
import { assertAnswer } from "./answers.js";

// A pod as an app opens it, looks into an export with, and imports into. The exports are the conformance kits':
// Alex Rivera's Apple Health export x-e12, from two Larkspur servers and one Meridian server, and Priya Natarajan's
// C-CDA summary from Kestrel Harbor Hospital.

const UUID4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

let pods: string;
before(async () => {
  pods = await mkdtemp(join(tmpdir(), "pod-"));
});
after(() => rm(pods, { recursive: true, force: true }));

const kestrel = () =>
  kitDownload("priya-natarajan", "kestrel-harbor-health-summary.xml");

/** The owner's retraction of a judgment they filed. */
function retraction(by: Pod, filed: string): string {
  return `@prefix prov: <http://www.w3.org/ns/prov#> .
@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> .
<urn:cascade:this-judgment> a prov:Activity ;
    prov:invalidated <${filed}> ;
    prov:wasAssociatedWith <${by.owner}> ;
    prov:qualifiedAssociation [ prov:agent <${by.owner}> ; prov:hadRole cascade:PatientRole ] .
<${by.owner}> a prov:Person .`;
}

describe("Opening a pod · openPod()", () => {
  it("gives a new pod the address `pod://`, a version-4 UUID and a slash", async () => {
    const pod = await openPod(join(pods, "new"));
    const [, base] = /^pod:\/\/([^/]+)\/$/.exec(pod.address) ?? [];
    await pod.close();
    assert.match(base ?? "", UUID4);
  });

  it("gives each new pod an address of its own", async () => {
    const [one, two] = [await openPod(), await openPod()];
    assert.notEqual(one.address, two.address);
    await Promise.all([one.close(), two.close()]);
  });

  it("refuses a folder that holds files but no pod, and leaves the folder as it was", async () => {
    const folder = join(pods, "not-a-pod");
    await mkdir(folder);
    await writeFile(join(folder, "notes.txt"), "mine");
    await assert.rejects(openPod(folder));
    assert.deepEqual(await readdir(folder), ["notes.txt"]);
    assert.equal(await readFile(join(folder, "notes.txt"), "utf8"), "mine");
  });
});

/**
 * `look` lists an export's sources and saves nothing, so an app can say whose records an export holds before it imports
 * them. An Apple Health export holds the records of every hospital server the phone connects to; a C-CDA document is
 * one portal's summary.
 */
describe("Looking into an export before importing · pod.look()", () => {
  it("returns one source for each server of an Apple Health export, with the server's name and address", async () => {
    const pod = await openPod();
    const sources = await pod.look(
      join(await kitDownload("alex-rivera", "x-e12"), "apple_health_export"),
    );
    await pod.close();
    assert.deepEqual(
      sources.map(({ name, server }) => [name, server]),
      [
        ["Larkspur Valley Health", "https://ehr.larkspur.example/fhir/R4"],
        ["Larkspur Valley Health", "https://fhir.larkspur.example/r4"],
        ["Meridian Health System", "https://fhir.meridian.example/api/FHIR/R4"],
      ],
    );
  });

  it("counts an Apple Health server's records, one for each clinical record the export names it on", async () => {
    const pod = await openPod();
    const sources = await pod.look(
      join(await kitDownload("alex-rivera", "x-e12"), "apple_health_export"),
    );
    await pod.close();
    const total = (records: Record<string, number>) =>
      Object.values(records).reduce((sum, count) => sum + count, 0);
    assert.deepEqual(
      sources.map(({ records }) => total(records)),
      [6, 6, 14],
    );
  });

  it("writes nothing to the pod's folder", async () => {
    const folder = join(pods, "looked");
    const pod = await openPod(folder);
    const before = await readdir(folder, { recursive: true });
    await pod.look(await kestrel());
    const after = await readdir(folder, { recursive: true });
    await pod.close();
    assert.deepEqual(after.sort(), before.sort());
  });

  it("returns one source for a C-CDA document, named for its custodian and the software its header names, with no server and its records by kind", async () => {
    const pod = await openPod();
    const sources = await pod.look(await kestrel());
    await pod.close();
    assert.deepEqual(
      sources.map(({ name, server, system, records }) => ({
        name,
        server,
        system,
        records,
      })),
      [
        {
          name: "Kestrel Harbor Hospital",
          server: undefined,
          system: "Kestrel Harbor Patient Portal",
          // An allergy, two medications, a problem, and a result organizer of one result; the vital signs and the
          // smoking status are statements no table of the C-CDA adapter makes a record of.
          records: {
            Allergy: 1,
            Condition: 1,
            "Lab result": 1,
            Medication: 2,
            Report: 1,
          },
        },
      ],
    );
  });

  it("gives a C-CDA source its sections by title and the document's time as when it was received", async () => {
    const pod = await openPod();
    const [source] = await pod.look(await kestrel());
    await pod.close();
    assert.deepEqual(Object.keys(source?.sections ?? {}).sort(), [
      "Allergies",
      "Medications",
      "Problems",
      "Results",
      "Social History",
      "Vital Signs",
    ]);
    assert.deepEqual(source?.received, ["2025-04-03T09:15:22Z"]);
  });

  it("returns the same sources for a C-CDA document held in memory as for its path", async () => {
    const pod = await openPod();
    const path = await kestrel();
    const byPath = await pod.look(path);
    const held = await pod.look(
      new Map([["summary.xml", new Uint8Array(await readFile(path))]]),
    );
    await pod.close();
    assert.deepEqual(held, byPath);
  });

  it("throws, naming the reader that failed, for a document that is not well-formed XML", async () => {
    const notXml = join(pods, "broken.xml");
    await writeFile(notXml, '<ClinicalDocument xmlns="urn:hl7-org:v3"><id>');
    const pod = await openPod();
    await assert.rejects(
      pod.look(notXml),
      /^Error: ccda-download cannot read /,
    );
    await pod.close();
  });

  it("counts a C-CDA document's records by kind as the import makes them, as the adapter does", async () => {
    const pod = await openPod();
    const [source] = await pod.look(await kestrel());
    await pod.close();
    const { pod: imported, session } = await openWithSession();
    written(await session.import(await kestrel(), { match: false }));
    // The pod's kinds in the words look uses. Its profile and organization are no statement, and its two notes are the
    // narratives of the vital signs and social history sections, which the document states no `4.202` note for.
    const words: Record<string, string> = {
      allergy: "Allergy",
      condition: "Condition",
      immunization: "Immunization",
      "lab-result": "Lab result",
      medication: "Medication",
      procedure: "Procedure",
      report: "Report",
    };
    const made = Object.fromEntries(
      imported.store
        .counts()
        .filter(({ kind }) => kind in words)
        .map(({ kind, records }) => [words[kind], records]),
    );
    await imported.close();
    assert.deepEqual(
      (source as { records: Record<string, number> }).records,
      made,
    );
  });

  it("looks at a zip's good C-CDA document, asked for unread, though an empty .xml and a cut manifest.json lie beside it", async () => {
    const summary = new Uint8Array(await readFile(await kestrel()));
    const pod = await openPod();
    const answer = await pod.look(
      new Map([
        [
          "download.zip",
          zipOf([
            ["DOC0001.XML", summary],
            ["EMPTY.XML", ""],
            ["manifest.json", '{"files": ["DOC0001.XML"'],
          ]),
        ],
      ]),
      { unread: true },
    );
    await pod.close();
    assert.deepEqual(
      answer.map((each) => ("unread" in each ? each.unread : each.name)),
      ["Kestrel Harbor Hospital"],
    );
  });

  it("answers, asked for unread, the file it would not read and why, in place of throwing, and nothing else", async () => {
    const summary = new Uint8Array(await readFile(await kestrel()));
    const bundle = JSON.stringify({
      resourceType: "Bundle",
      type: "collection",
      entry: [{ resource: { resourceType: "Condition", id: "c1" } }],
    });
    const pod = await openPod();
    const answers = [];
    for (const [name, bytes] of [
      ["cut.xml", summary.subarray(0, summary.length / 2)],
      ["cut.json", bundle.slice(0, bundle.length - 3)],
      ["torn.zip", zipOf([["summary.xml", summary]]).subarray(0, 100)],
      [
        "download.zip",
        zipOf([
          ["DOC0001.XML", summary],
          ["DOC0002.XML", summary.subarray(0, 900)],
        ]),
      ],
      ["notes.zip", zipOf([["notes.txt", "mine"]])],
      ["notes.txt", "mine"],
    ] as const)
      answers.push(
        await pod.look(
          new Map([
            [
              name,
              typeof bytes === "string"
                ? new TextEncoder().encode(bytes)
                : bytes,
            ],
          ]),
          { unread: true },
        ),
      );
    await assert.rejects(
      pod.look(new Map([["notes.zip", zipOf([["notes.txt", "mine"]])]])),
      /no importer of .* reads notes.zip/,
    );
    await pod.close();
    for (const answer of answers) await assertAnswer("look", answer);
    assert.deepEqual(answers, [
      [{ file: "cut.xml", unread: "ends-partway" }],
      [{ file: "cut.json", unread: "ends-partway" }],
      [{ file: "torn.zip", unread: "ends-partway" }],
      [{ file: "download.zip/DOC0002.XML", unread: "ends-partway" }],
      [{ file: "notes.zip", unread: "read-by-no-importer" }],
      [{ file: "notes.txt", unread: "read-by-no-importer" }],
    ]);
  });
});

/** The files as a ZIP, each entry deflated, as a portal's download is. */
function zipOf(
  files: readonly (readonly [string, string | Uint8Array])[],
): Uint8Array {
  const encoder = new TextEncoder();
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [path, content] of files) {
    const bytes =
      typeof content === "string" ? encoder.encode(content) : content;
    const name = Buffer.from(path, "utf8");
    const data = deflateRawSync(bytes);
    const crc = crc32(bytes);
    const fields = (header: Buffer, at: number) => {
      header.writeUInt16LE(20, at);
      header.writeUInt16LE(0x0800, at + 2);
      header.writeUInt16LE(8, at + 4);
      header.writeUInt32LE(crc, at + 10);
      header.writeUInt32LE(data.length, at + 14);
      header.writeUInt32LE(bytes.length, at + 18);
      header.writeUInt16LE(name.length, at + 22);
    };
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    fields(local, 4);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    fields(central, 6);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, data);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, directory, end]));
}

/**
 * A portal's "download my record" is often a zip: in the IHE XDM layout, `IHE_XDM/<submission set>/` holding each C-CDA
 * document, a `METADATA.XML`, an `INDEX.HTM`, a `README.TXT` and a stylesheet. Each C-CDA document is brought in as
 * when it is downloaded alone; the rest is passed over.
 */
describe("Importing a zip a portal handed out · pod.look(), session.import()", () => {
  let documents: [string, Uint8Array][];
  let xdm: Uint8Array;
  before(async () => {
    documents = await Promise.all(
      [
        "kestrel-harbor-health-summary.xml",
        "kestrel-harbor-health-summary-2.xml",
      ].map(async (name): Promise<[string, Uint8Array]> => [
        name,
        new Uint8Array(
          await readFile(await kitDownload("priya-natarajan", name)),
        ),
      ]),
    );
    xdm = zipOf([
      ["IHE_XDM/SUBSET01/DOC0001.XML", documents[0]![1]],
      ["IHE_XDM/SUBSET01/DOC0002.XML", documents[1]![1]],
      [
        "IHE_XDM/SUBSET01/METADATA.XML",
        '<SubmitObjectsRequest xmlns="urn:oasis:names:tc:ebxml-regrep:xsd:lcm:3.0"/>',
      ],
      [
        "IHE_XDM/SUBSET01/CDA.XSL",
        '<xsl:stylesheet xmlns:xsl="http://www.w3.org/1999/XSL/Transform" version="1.0"/>',
      ],
      ["INDEX.HTM", "<html><body>Your record</body></html>"],
      ["README.TXT", "Open INDEX.HTM to read your record."],
    ]);
  });

  /** Each record an import of the files brought, in a new pod. */
  const recordsOf = async (files: Map<string, Uint8Array>) => {
    const { pod, session } = await openWithSession();
    const { activity } = written(await session.import(files, { match: false }));
    const records = (pod.store.import(activity ?? "")?.records ?? []).map(
      ({ record }) => record,
    );
    await pod.close();
    return records;
  };

  it("brings in each C-CDA document of an XDM zip, the records of both as each brings alone", async () => {
    const alone = [];
    for (const [name, bytes] of documents)
      alone.push(...(await recordsOf(new Map([[name, bytes]]))));
    const zipped = await recordsOf(new Map([["download.zip", xdm]]));
    assert.ok(alone.length > 0, "the documents brought no record");
    assert.deepEqual([...new Set(zipped)].sort(), [...new Set(alone)].sort());
  });

  it("looks into an XDM zip as into its C-CDA documents together: one custodian, the entries of both", async () => {
    const pod = await openPod();
    const zipped = await pod.look(new Map([["download.zip", xdm]]));
    const alone = [];
    for (const document of documents)
      alone.push(...(await pod.look(new Map([document]))));
    await pod.close();
    const summed: Record<string, number> = {};
    for (const { sections = {} } of alone)
      for (const [title, count] of Object.entries(sections))
        summed[title] = (summed[title] ?? 0) + count;
    assert.deepEqual(
      zipped.map(({ name, sections }) => ({ name, sections })),
      [{ name: "Kestrel Harbor Hospital", sections: summed }],
    );
  });

  it("brings in the same records from a zip of a C-CDA document, or a zip of that zip, as from the document", async () => {
    const [name, bytes] = documents[0]!;
    const alone = (await recordsOf(new Map([[name, bytes]]))).sort();
    const zipped = zipOf([[name, bytes]]);
    for (const zip of [zipped, zipOf([["summary.zip", zipped]])])
      assert.deepEqual(
        (await recordsOf(new Map([["download.zip", zip]]))).sort(),
        alone,
      );
  });

  it("refuses a zip it cannot read, and one that holds no records, naming why", async () => {
    const { pod, session } = await openWithSession();
    const refused = [];
    for (const [name, bytes] of [
      ["torn.zip", xdm.subarray(0, xdm.length - 10)],
      ["notes.zip", zipOf([["notes.txt", "mine"]])],
      ["escape.zip", zipOf([["../summary.xml", documents[0]![1]]])],
      [
        "mixed.zip",
        zipOf([
          ["summary.xml", documents[0]![1]],
          ["Condition.ndjson", '{"resourceType": "Condition", "id": "c1"}\n'],
        ]),
      ],
      [
        "export.zip",
        zipOf([
          [
            "apple_health_export/export.xml",
            '<?xml version="1.0"?>\n<!DOCTYPE HealthData>\n<HealthData locale="en_US"/>',
          ],
          ["apple_health_export/export_cda.xml", documents[0]![1]],
        ]),
      ],
    ] as const)
      refused.push(refusal(await session.import(new Map([[name, bytes]]))));
    await pod.close();
    assert.deepEqual(
      refused.map((why) => why?.replace(/^(.*?:.*?):.*$/s, "$1")),
      [
        "torn.zip is no zip: it has no end of central directory record",
        "no importer of apple-health-export, ccda-download, fhir-pull, fhir-file reads notes.zip",
        `escape.zip is no zip: it holds "../summary.xml", which is no path`,
        "mixed.zip holds files that ccda-download and fhir-file each read, and an import reads one kind of export: nothing is imported",
        "export.zip: it is an Apple Health export, which is read from the folder it unzips to, never from the zip",
      ],
    );
  });
});

/** An import's records show only once the owner has said the patient they name is them (A14). */
describe("Claiming the patient an import names · session.import(), an About on a session", () => {
  it("shows none of an import's records until the owner claims its patient, and shows them after", async () => {
    const { pod, session } = await openWithSession();
    const { unclaimedProfiles } = written(
      await session.import(await kestrel(), {
        match: false,
      }),
    );
    const before = pod.store.entries().items.length;
    for (const profile of unclaimedProfiles)
      await judgeAsSubject(pod, ownerAbout(pod, profile));
    const after = pod.store.entries().items.length;
    await pod.close();
    assert.equal(unclaimedProfiles.length, 1);
    assert.equal(before, 0);
    assert.ok(after > 0, "no entry once claimed");
  });

  it("asks again for a patient whose claim the owner retracted, at a later import naming it", async () => {
    const { pod, session } = await openWithSession();
    const {
      unclaimedProfiles: [profile],
    } = written(await session.import(await kestrel(), { match: false }));
    assert.ok(profile);
    const { judgment } = await judgeAsSubject(pod, ownerAbout(pod, profile));
    assert.ok(judgment);
    await judgeAsSubject(pod, retraction(pod, judgment));
    const later = written(
      await session.import(
        await kitDownload(
          "priya-natarajan",
          "kestrel-harbor-health-summary-2.xml",
        ),
        { match: false },
      ),
    );
    await pod.close();
    assert.deepEqual(later.unclaimedProfiles, [profile]);
  });

  it("asks for the patient of a FHIR file that names no server, as of one that does, and shows its records once claimed", async () => {
    const patient = {
      resourceType: "Patient",
      id: "p1",
      name: [{ family: "Rivera", given: ["Alex"] }],
      birthDate: "1980-01-02",
    };
    const condition = (subject: string) => ({
      resourceType: "Condition",
      id: "c1",
      subject: { reference: subject },
      code: {
        coding: [{ system: "http://snomed.info/sct", code: "38341003" }],
      },
    });
    const ndjson = (...resources: object[]) =>
      `${resources.map((resource) => JSON.stringify(resource)).join("\n")}\n`;
    const bundle = (...resources: object[]) => ({
      resourceType: "Bundle",
      type: "collection",
      entry: resources.map((resource) => ({ resource })),
    });
    const server = (base: string) => [
      `${base}.ndjson`,
      ndjson(patient, condition(`https://${base}.example/fhir/Patient/p1`)),
    ];
    const shapes = {
      "a Bundle without fullUrls": [
        ["original.json", bundle(patient, condition("Patient/p1"))],
      ],
      "a JSON list": [["original.json", [patient, condition("Patient/p1")]]],
      NDJSON: [["original.ndjson", ndjson(patient, condition("Patient/p1"))]],
      "two NDJSON files of two servers": [server("a"), server("b")],
    };
    const seen: Record<string, unknown> = {};
    for (const [shape, files] of Object.entries(shapes)) {
      const { pod, session } = await openWithSession();
      const profiles = [];
      const looked = [];
      for (const [name, content] of files) {
        const bytes = new TextEncoder().encode(
          typeof content === "string" ? content : JSON.stringify(content),
        );
        const given = new Map([[name as string, bytes]]);
        looked.push(
          ...(await pod.look(given, { patients: true })).flatMap(
            ({ patients = [] }) => patients.map(({ name }) => name),
          ),
        );
        const { unclaimedProfiles } = written(
          await session.import(given, {
            receivedAt: "2026-12-01T00:00:00Z",
            match: false,
          }),
        );
        profiles.push(...unclaimedProfiles);
      }
      for (const profile of profiles)
        await judgeAsSubject(pod, ownerAbout(pod, profile));
      seen[shape] = {
        looked,
        profiles: profiles.length,
        entries: pod.store.entries().items.length > 0,
      };
      await pod.close();
    }
    const one = { looked: ["Alex Rivera"], profiles: 1, entries: true };
    assert.deepEqual(seen, {
      "a Bundle without fullUrls": one,
      "a JSON list": one,
      NDJSON: one,
      "two NDJSON files of two servers": {
        looked: ["Alex Rivera", "Alex Rivera"],
        profiles: 2,
        entries: true,
      },
    });
  });

  it("asks for the patient of a FHIR file holding one Observation and no Patient, and names that profile on its record", async () => {
    const { pod, session } = await openWithSession();
    const observation = {
      resourceType: "Observation",
      id: "o1",
      status: "final",
      subject: { reference: "Patient/p1" },
      code: { coding: [{ system: "http://loinc.org", code: "2339-0" }] },
      valueQuantity: { value: 95, unit: "mg/dL" },
    };
    const { unclaimedProfiles } = written(
      await session.import(
        new Map([
          [
            "original.json",
            new TextEncoder().encode(JSON.stringify(observation)),
          ],
        ]),
        { receivedAt: "2026-12-01T00:00:00Z", match: false },
      ),
    );
    const waiting = pod.store
      .review()
      .filter(({ kind }) => kind === "profile-unanswered");
    for (const profile of unclaimedProfiles)
      await judgeAsSubject(pod, ownerAbout(pod, profile));
    const claimed = pod.store.entries().items.length;
    await pod.close();
    assert.equal(unclaimedProfiles.length, 1);
    assert.equal(waiting.length, 1);
    assert.equal(waiting[0]!.about, unclaimedProfiles[0]);
    assert.equal(waiting[0]!.records, 1, "the Observation names the profile");
    assert.equal(waiting[0]!.answers?.isMe.verdict, "about");
    assert.equal(claimed, 1);
  });
});
