import assert from "node:assert/strict";
import { test } from "node:test";
import { readText, type Triple } from "@cascade-runtime/runtime";
import { long } from "../src/index.js";
import { Disagreements } from "../src/disagreements.js";
import { keepNegatives } from "../src/negatives.js";
import { EntryCalls, EntryRows, newPodStore } from "../src/node.js";
import { derived, PEOPLE, type Pick, seeded, time } from "./befores.js";
import { entryOf, PREFIXES, reads, workOutAll } from "./derived.js";
import { parsed, vocabulary } from "./fixtures.js";
import { meanings } from "./meanings.js";

// An allergy one record says is over and another says is active (the vocabulary's runtime/currency.feature, C6h), on allergies
// made at random and their files taken in a random order: what the store works out is what the vocabulary's own queries give,
// and no allergy a source says is active leaves the list of active ones but by the person's word.

const WORD = "still-active";
const OVER = ["resolved", "inactive"];

/** What one member's current version says, and whether the person entered it. */
interface Said {
  readonly name: string;
  readonly status: string;
  readonly no: string;
  readonly entered: boolean;
}

/** One allergy: a file for each of its two to four members, the person's Same of them, their Befores and their answers. */
function allergyOf(
  pick: Pick,
  name: string,
  putIn: boolean,
): {
  files: Map<string, string>;
  members: Said[];
  befores: boolean;
  again: boolean;
} {
  const files = new Map<string, string>();
  const names = ["a", "b", "c", "d"]
    .slice(0, pick(2, 2, 2, 3, 3, 4))
    .map((each) => `${name}-${each}`);
  // A time with a change time beside it is the document's, or else that change's: an import never gives another.
  const document = (of: string, made: string) => {
    const changed = pick("", "", "", "2026-05-01", "2026-05-02", "2026-03-10");
    const basis = pick("DocumentCreated", "DocumentCreated", "other");
    const other = pick("Received", "Answered");
    return `prov:wasDerivedFrom <urn:x:${of}-document> ; ${
      changed && `pav:lastUpdateOn ${time(changed)} ; `
    }cascade:observedAsOf ${time(basis === "other" && changed ? changed : made)} ;
       cascade:observedAsOfBasis cascade:ObservedFrom${basis === "other" ? (changed ? "SourceChanged" : other) : basis}`;
  };
  const custody = (of: string, keeper: string): string =>
    keeper === ""
      ? ""
      : keeper === "server"
        ? `<urn:x:${of}-document> cascade:serverBaseUrl "https://example.invalid/R4" .`
        : `<urn:x:${of}-document> prov:wasGeneratedBy [ prov:qualifiedAssociation [
             prov:hadRole cascade:CustodianRole ; prov:agent <urn:x:hospital-${keeper}> ] ] .`;
  const revisions: string[] = [];
  let again = false;
  let last:
    | { status: string; no: string; high: string; reaction: string; by: string }
    | undefined;
  const members = names.map((each): Said => {
    // A hospital's next document may say the same again under a new name, or the same record again.
    const like =
      last !== undefined && pick(true, false, false) ? last : undefined;
    const entered =
      like === undefined &&
      pick(true, ...Array.from({ length: 9 }, () => false));
    const said = like ?? {
      status: pick(
        "active",
        "active",
        "active",
        "resolved",
        "resolved",
        "inactive",
        "",
      ),
      no: pick(
        ...Array.from({ length: 12 }, () => ""),
        `cascade:verificationStatus "refuted"`,
        "cascade:statedAbsent true",
        "cascade:noneKnownCode <http://snomed.info/id/716186003>",
      ),
      high: pick("", "", "", `cascade:allergyCriticality "high"`),
      reaction: pick("", "", "", "mild", "severe"),
      by: pick("", "one", "one", "two", "server"),
    };
    last = entered ? undefined : said;
    const { status, no, high, reaction } = said;
    const repeated = !entered && pick(true, false, false);
    again ||= repeated || like !== undefined;
    const says = [
      `cascade:allergenName "${name}"`,
      status && `cascade:clinicalStatus "${status}"`,
      no,
      high,
      reaction && `cascade:reaction <urn:x:${each}-version#reaction-0>`,
    ].filter((one) => one !== "");
    // A record may have been given before, in an older document, as active.
    const older = !entered && pick(true, false, false);
    revisions.push(
      `<urn:x:${each}-revision>`,
      ...(older ? [`<urn:x:${each}-older-revision>`] : []),
    );
    files.set(
      `records/${each}.ttl`,
      `<urn:x:${each}> a cascade:AllergyOrIntolerance .
       <urn:x:${each}-version> prov:specializationOf <urn:x:${each}> ; cascade:patient :subject ; ${says.join(" ; ")} .
       ${reaction && `<urn:x:${each}-version#reaction-0> a cascade:AllergyReaction ; cascade:reactionSeverity "${reaction}" .`}
       <urn:x:${each}-revision> a cascade:Revision ; cascade:revisionOf <urn:x:${each}> ; cascade:version <urn:x:${each}-version> ;
         ${
           entered
             ? `cascade:observedAsOf ${time("2026-04-01")} ; cascade:observedAsOfBasis cascade:ObservedFromEntrySessionStarted`
             : document(
                 each,
                 `2026-05-0${String(like ? pick(4, 5) : pick(1, 1, 2, 3))}`,
               )
         } .
       ${entered ? "" : custody(each, said.by)}
       ${
         repeated
           ? `<urn:x:${each}-again> a prov:Entity ; dct:created ${time(`2026-05-0${String(pick(4, 5, 6))}`)} ;
                cascade:repeatsState [ a cascade:RepeatedState ; cascade:version <urn:x:${each}-version> ] .
              <urn:x:${each}-again-import> a cascade:Import ; prov:startedAtTime ${time("2026-05-30")} ;
                prov:used <urn:x:${each}-again> .`
           : ""
       }
       ${
         older
           ? `<urn:x:${each}-older-version> prov:specializationOf <urn:x:${each}> ; cascade:patient :subject ;
                cascade:allergenName "${name}, once" ; cascade:clinicalStatus "active" .
              <urn:x:${each}-older-revision> a cascade:Revision ; cascade:revisionOf <urn:x:${each}> ;
                cascade:version <urn:x:${each}-older-version> ; ${document(`${each}-older`, "2026-03-01")} .`
           : ""
       }`,
    );
    return { name: each, status, no, entered };
  });
  const judged = (
    verdict: string,
    says: string,
    of: string,
    at: string | undefined,
    andPutIn = false,
  ) =>
    files.set(
      `judgments/${of}.ttl`,
      `<urn:x:${of}> a cascade:Judgment ; cascade:verdict cascade:${verdict} ; ${says} ; prov:wasAttributedTo :person ;
         prov:wasGeneratedBy [ prov:qualifiedAssociation [ prov:agent :person ; prov:hadRole cascade:PatientRole ] ] ;
         ${
           at === undefined
             ? `cascade:valueAbsentForReason <urn:x:${of}#absent-generatedAtTime> .
                <urn:x:${of}#absent-generatedAtTime> a cascade:ValueAbsentForReason ; cascade:absentValueProperty prov:generatedAtTime ;
                  cascade:absentReasonCode <https://ns.cascadeprotocol.org/codes/data-absent-reason/unknown>`
             : `prov:generatedAtTime ${time(at)}${andPutIn ? ` ; pav:createdOn ${time("2026-06-05")}` : ""}`
         } .`,
    );
  const held = (of: readonly string[]) =>
    `prov:hadMember ${of.map((each) => `<urn:x:${each}>`).join(" , ")}`;
  judged("Same", held(names), `${name}-same`, "2026-06-01");
  const befores = pick(0, 0, 0, 0, 1, 2);
  for (let at = befores; at > 0; at--) {
    const earlier = pick(...revisions);
    const later = pick(...revisions.filter((each) => each !== earlier));
    judged(
      "Before",
      `cascade:earlierMember ${earlier} ; prov:hadMember ${earlier} , ${later}`,
      `${name}-before-${String(at)}`,
      "2026-06-01",
    );
  }
  // What the person answered of some of the records, or all, each shown from its document or from an older one.
  for (let at = pick(0, 1, 1, 2); at > 0; at--) {
    const of = pick(
      names,
      names,
      names,
      names.slice(0, Math.max(2, names.length - 1)),
      names.slice(1),
    );
    // One put in after it was said may be older than what the sources say, or of a day no one knows.
    const old = putIn && pick(true, true, false);
    const oldDay = old
      ? pick(
          "2026-04-15",
          "2026-05-02",
          "2026-05-04",
          "2026-05-04",
          "2026-06-02",
          undefined,
        )
      : undefined;
    judged(
      pick(
        "NoLongerPresent",
        "NoLongerPresent",
        "StillPresent",
        "NotSureIfPresent",
      ),
      `${held(of)} ; prov:wasDerivedFrom ${of
        .map(
          (each) =>
            `<urn:x:${each}${pick("", "", "", "", "", "", "", "-older")}-document>`,
        )
        .join(" , ")}`,
      `${name}-answer-${String(at)}`,
      old ? oldDay : pick("2026-06-02", "2026-06-02", "2026-06-03"),
      old,
    );
  }
  return { files, members, befores: befores > 0, again };
}

const CASES = [
  "marked, its status over",
  "marked, its status active",
  "active later, so not marked",
  "asked about",
  "answered, and off the list",
  "answered, said active again, and off the list",
  "answered, and on the list",
  "answered, and asked again",
  "a record that says no beside an active one",
  "a record the person entered",
  "a Before",
] as const;

/** What is met too where some answers were put in after they were said. */
const PUT_IN = [
  "an answer put in, and off the list",
  "an answer put in, and asked again",
  "an answer of an unknown day",
] as const;

const same = (seed: number, pods: number, each: number, putIn = false) =>
  test(`${String(pods * each)} allergies made at random (${String(seed)}${putIn ? ", with answers put in after they were said" : ""}): the store shows what the vocabulary's queries give, and none a source says is active leaves the list but by the person's word`, async (t) => {
    type Case = (typeof CASES)[number] | (typeof PUT_IN)[number];
    const seen = new Map<Case, number>(
      [...CASES, ...(putIn ? PUT_IN : [])].map((one) => [one, 0]),
    );
    const met = (one: Case, is: boolean) =>
      seen.set(one, (seen.get(one) ?? 0) + (is ? 1 : 0));
    for (let pod = 0; pod < pods; pod++) {
      const random = seeded(seed * 1000 + pod);
      const pick: Pick = (...of) =>
        of[Math.floor(random() * of.length)] as (typeof of)[number];
      const made = Array.from({ length: each }, (_, at) => {
        const name = `g${String(seed)}p${String(pod)}n${String(at)}`;
        return { name, ...allergyOf(pick, name, putIn) };
      });
      const files: (readonly [string, readonly Triple[]])[] = [];
      for (const [path, turtle] of [
        PEOPLE,
        ...made.flatMap((one) => [...one.files]),
      ])
        files.push([path, await parsed(PREFIXES + turtle, path)]);
      const store = newPodStore();
      keepNegatives(store.db, meanings.negatives);
      for (const [path, triples] of files
        .map((file) => [random(), file] as const)
        .sort(([a], [b]) => a - b)
        .map(([, file]) => file))
        store.load(path, triples);
      workOutAll(store);
      new EntryRows(store.db).workOutAll();

      const union = await derived(store);
      const asked = async (path: string, wanted?: string) => {
        const query = await readText(vocabulary.files, path);
        const { rows } = await union.select(
          wanted === undefined
            ? query
            : query.replace("(UNDEF UNDEF)", `(UNDEF "${wanted}")`),
        );
        return rows.map((row) => (name: string) => row.get(name)?.value ?? "");
      };
      const all = await asked("queries/reads/entries.rq");
      const calls = new EntryCalls(store.db, meanings);
      const listing = (status?: string) =>
        calls.entries({
          kind: "allergy",
          fields: ["id", "status", "negative"],
          limit: 500,
          ...(status === undefined ? {} : { status }),
        }).items;
      const rows = listing();
      // The store lists none whose every record says no, which the query leaves to its reader.
      const saysNo = new Set(
        rows.flatMap(({ id, negative }) => (negative ? [id] : [])),
      );
      const expected = {
        status: all
          .map((cell) => `${cell("entry")} ${cell("status")}`.trim())
          .sort(),
        listed: (await asked("queries/reads/entries.rq", "active"))
          .map((cell) => cell("entry"))
          .filter((entry) => !saysNo.has(entry))
          .sort(),
        pairs: (await asked("queries/reads/disagreements.rq"))
          .map((cell) =>
            ["entry", "disagreement", "record", "other"].map(cell).join(" "),
          )
          .sort(),
        review: (await asked("queries/reads/review.rq"))
          .filter((cell) => cell("kind") === WORD)
          .map((cell) => `${cell("about")} ${cell("named")}`)
          .sort(),
      };
      const stored = {
        status: rows
          .map(({ id, status }) => `${id} ${status ?? ""}`.trim())
          .sort(),
        listed: listing("active")
          .flatMap(({ id }) => id ?? [])
          .sort(),
        pairs: new Disagreements(store.db)
          .all()
          .map(({ entry, word, record, other }) =>
            [long(entry), word, long(record), long(other)].join(" "),
          )
          .sort(),
        review: reads(store)
          .review()
          .filter(({ kind }) => kind === WORD)
          .flatMap(({ about, names }) =>
            names.map(({ iri }) => `${about} ${iri}`),
          )
          .sort(),
      };
      // Of each, what only the one has: the whole lists are long, and a difference between them slow to write out.
      for (const each of ["status", "listed", "pairs", "review"] as const)
        assert.deepEqual(
          {
            stored: stored[each].filter((one) => !expected[each].includes(one)),
            queries: expected[each].filter(
              (one) => !stored[each].includes(one),
            ),
          },
          { stored: [], queries: [] },
          `${each} of pod ${String(seed * 1000 + pod)}`,
        );

      for (const { name, members, files: of, befores, again } of made) {
        const entry = long(entryOf(store, `urn:x:${name}-a`) ?? "");
        const row = rows.find(({ id }) => id === entry);
        assert.ok(row, name);
        const listed = stored.listed.includes(entry);
        const marked = row.disagreements?.includes(WORD as never) ?? false;
        const waiting = stored.review.some((one) => one.startsWith(entry));
        const answers = [...of]
          .filter(([path]) => path.includes("-answer-"))
          .map(([, turtle]) => turtle);
        const over = answers.some((one) => one.includes("NoLongerPresent"));
        const says = (status: readonly string[]) =>
          members.some(
            (one) =>
              !one.entered && one.no === "" && status.includes(one.status),
          );
        if (says(["active"]) && !listed)
          assert.ok(
            befores || (marked && over),
            `${name} left the list with no word of the person's`,
          );
        // The status is the one it had before there was a word: what it listed, it lists, until the person says that it is over.
        if (row.status === "active" && row.negative !== true && !listed)
          assert.ok(marked && over, name);
        met("marked, its status over", marked && OVER.includes(row.status!));
        met("marked, its status active", marked && row.status === "active");
        met(
          "active later, so not marked",
          !marked && !befores && says(["active"]) && says(OVER),
        );
        met("asked about", waiting);
        met("answered, and off the list", marked && !listed);
        met(
          "answered, said active again, and off the list",
          again && row.status === "active" && marked && !listed,
        );
        met(
          "answered, and on the list",
          marked && listed && !waiting && answers.length > 0,
        );
        met("answered, and asked again", waiting && answers.length > 0);
        met(
          "a record that says no beside an active one",
          says(["active"]) && members.some(({ no }) => no !== ""),
        );
        met(
          "a record the person entered",
          members.some(({ entered }) => entered),
        );
        met("a Before", befores);
        if (!putIn) continue;
        const old = answers.some((one) => one.includes("pav:createdOn"));
        const all = answers.every((one) => /createdOn|absent-/.test(one));
        met(
          "an answer put in, and off the list",
          old && all && marked && !listed,
        );
        met("an answer put in, and asked again", old && all && waiting);
        met(
          "an answer of an unknown day",
          answers.some((one) => one.includes("#absent-")),
        );
      }
    }
    for (const [one, times] of seen) {
      t.diagnostic(`${one}: ${String(times)}`);
      assert.ok(times > 2, `${one}: ${String(times)}`);
    }
  });

// The store reads an allergy whose source gives its end as resolved, whatever clinical status stands beside it.
test("an allergy one source gives an end to stays listed while another says it is active, and the person is asked", async () => {
  const store = newPodStore();
  keepNegatives(store.db, meanings.negatives);
  const record = (name: string, says: string, made: string) =>
    `<urn:x:${name}> a cascade:AllergyOrIntolerance .
     <urn:x:${name}-version> prov:specializationOf <urn:x:${name}> ; cascade:patient :subject ; cascade:allergenName "Latex" ; ${says} .
     <urn:x:${name}-revision> a cascade:Revision ; cascade:revisionOf <urn:x:${name}> ; cascade:version <urn:x:${name}-version> ;
       prov:wasDerivedFrom <urn:x:${name}-document> ; cascade:observedAsOf ${time(made)} ; cascade:observedAsOfBasis cascade:ObservedFromDocumentCreated .`;
  const ended = `cascade:abatementDate "2026-02-01"^^xsd:date`;
  for (const [path, turtle] of [
    PEOPLE,
    [
      "north.ttl",
      record("north", `cascade:clinicalStatus "active"`, "2026-05-01"),
    ],
    ["south.ttl", record("south", ended, "2026-05-02")],
    [
      "same.ttl",
      `:same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :north , :south ; prov:wasAttributedTo :person ;
         prov:generatedAtTime ${time("2026-06-01")} .`,
    ],
  ] as const)
    store.load(path, await parsed(PREFIXES + turtle, path));
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  const { items } = new EntryCalls(store.db, meanings).entries({
    kind: "allergy",
    status: "active",
  });
  assert.deepEqual(
    items.map(({ status, disagreements }) => [status, disagreements]),
    [["resolved", [WORD]]],
  );
  assert.deepEqual(
    reads(store)
      .review()
      .flatMap(({ kind, names }) => (kind === WORD ? [names.length] : [])),
    [2],
  );
});

for (const seed of [1, 2]) same(seed, 24, 15);
same(3, 24, 15, true);
