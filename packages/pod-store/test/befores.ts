import assert from "node:assert/strict";
import { OxigraphStore, type Triple, Union } from "@cascade-runtime/runtime";
import { long, type PodStore } from "../src/index.js";
import { newPodStore, PodIndex } from "../src/node.js";
import { derivationsOf } from "./derive.js";
import { entryOf, PREFIXES, reads } from "./derived.js";
import { ADDRESS, parsed, vocabulary } from "./fixtures.js";

// A store written one file at a time, and what a person's Befores make of it: what it holds is what a store built whole
// holds, and what the vocabulary's own queries give.

/** The same numbers in [0, 1) for the same seed (mulberry32). */
export function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One of `of`, each written as often as it should come. */
export type Pick = <T>(...of: readonly T[]) => T;

export const time = (day: string) => `"${day}T09:00:00Z"^^xsd:dateTime`;

export const PEOPLE: readonly [string, string] = [
  "people.ttl",
  ":subject a cascade:Subject . :person a prov:Person .",
];

/** What the store writes back out, with the vocabulary's derivations run over it. */
export async function derived(store: PodStore): Promise<Union> {
  const files = new Map<string, Triple[]>();
  for (const [path, triple] of store.statements())
    files.set(path, [...(files.get(path) ?? []), triple]);
  const union = new Union(new OxigraphStore());
  for (const [path, triples] of files)
    await union.add(triples, ADDRESS + encodeURI(path));
  await (await derivationsOf(vocabulary.files)).derive(union, "everyday");
  return union;
}

const unread = { read: () => Promise.resolve(undefined) };

/** What a store shows of every entry: its rows, with the lead, the status, the date and the flag, and the review. */
const shownBy = ({ store }: PodIndex) => ({
  entries: ["entry_member", "entry"].flatMap((table) =>
    store.db
      .prepare(`SELECT * FROM ${table}`)
      .all()
      .map((row) => `${table} ${JSON.stringify(row)}`)
      .sort(),
  ),
  review: reads(store)
    .review()
    .map((row) => JSON.stringify(row))
    .sort(),
});

/** What a state says: when a prescription was written and its dose, when its source changed it, and what class it is of. */
type Says = Readonly<
  Partial<
    Record<
      "kind" | "version" | "written" | "changed" | "made" | "dose" | "status",
      string
    >
  >
>;

/** A store kept as files arrive one at a time, and one of the same files that works everything out again. */
export class Kept {
  readonly index = new PodIndex(newPodStore(), unread, ADDRESS);
  readonly #whole = new PodIndex(newPodStore(), unread, ADDRESS);
  readonly #said = new Set<string>();
  #count = 0;

  /** When what is written now is written: a minute after what was written before it. */
  get #now(): string {
    const at = new Date(Date.UTC(2026, 11, 10, 9, this.#count));
    return `"${at.toISOString().replace(".000Z", "Z")}"^^xsd:dateTime`;
  }

  async file(turtle: string): Promise<void> {
    const path = `files/${String(this.#count++)}.ttl`;
    const triples = await parsed(PREFIXES + turtle, path);
    this.#whole.store.load(path, triples);
    await this.index.take([{ path, triples }]);
  }

  judge(name: string, verdict: string, says: string): Promise<void> {
    return this.file(
      `:${name} a cascade:Judgment ; cascade:verdict cascade:${verdict} ; ${says} ;
         prov:wasAttributedTo :person ; prov:generatedAtTime ${this.#now} .`,
    );
  }

  same(name: string, ...records: readonly string[]): Promise<void> {
    return this.judge(
      name,
      "Same",
      `prov:hadMember ${records.map((each) => `:${each}`).join(" , ")}`,
    );
  }

  /** A Before of two revisions, in place of another where one is named. */
  before(name: string, earlier: string, later: string, instead?: string) {
    return this.judge(
      name,
      "Before",
      `cascade:earlierMember :${earlier} ; prov:hadMember :${earlier} , :${later}${
        instead === undefined ? "" : ` ; dct:replaces :${instead}`
      }`,
    );
  }

  retract(name: string): Promise<void> {
    return this.file(
      `:${name}-retraction a prov:Activity ; prov:invalidated :${name} .`,
    );
  }

  /** An import of a document made on a day, which says `more`. */
  #import(name: string, made: string, more = ""): string {
    return `:${name}-import a cascade:Import ; prov:startedAtTime ${this.#now} ; prov:used :${name}-document .
      :${name}-document a prov:Entity ; dct:created ${time(made)} ${more} .\n`;
  }

  /** The record and the version of a state, said once. */
  #version(record: string, says: Says): string {
    const { version, kind = "PrescribedOrReportedMedication" } = says;
    if (this.#said.has(String(version))) return "";
    this.#said.add(String(version));
    const { written = "2026-06-01", dose = "1", status = "active" } = says;
    return `:${record} a cascade:${kind} .
       :${String(version)} prov:specializationOf :${record} ; cascade:patient :subject ; ${
         kind === "ProblemOrDiagnosis"
           ? `cascade:conditionName "${record}" ; cascade:clinicalStatus "${status}" ;
              cascade:onsetDate "${written}"^^xsd:date .`
           : `cascade:drugName "${record}" ; cascade:prescribedOrReported "prescribed" ;
              cascade:workflowStatus "${status}" ; cascade:prescriptionWrittenDate "${written}"^^xsd:date ;
              cascade:structuredDosage :${String(version)}-dosage .
              :${String(version)}-dosage a cascade:StructuredDosage ; cascade:dosageText "${dose} a day" .`
       }\n`;
  }

  /** A revision a document gave: a prescription, or a record of another class, changed at its source on a day. */
  state(record: string, name: string, says: Says = {}): Promise<void> {
    const { changed, made = changed ?? "2026-06-01" } = says;
    const version = says.version ?? `${name}-version`;
    return this.file(
      `${this.#version(record, { ...says, version })}${this.#import(name, made)}
       :${name} a cascade:Revision ; cascade:revisionOf :${record} ; cascade:version :${version} ;
         prov:wasDerivedFrom :${name}-document ; prov:wasGeneratedBy :${name}-import ; prov:generatedAtTime ${this.#now} ;
         ${changed === undefined ? "" : `pav:lastUpdateOn ${time(changed)} ;`}
         cascade:observedAsOf ${time(made)} ; cascade:observedAsOfBasis cascade:ObservedFromDocumentCreated .`,
    );
  }

  /** A revision of a document with no date, resting on when its import started, though its source's change time is given. */
  broughtIn(record: string, name: string, says: Says): Promise<void> {
    const version = says.version ?? `${name}-version`;
    return this.file(
      `${this.#version(record, { ...says, version })}:${name}-import a cascade:Import ; prov:startedAtTime ${this.#now} ;
         prov:used :${name}-document . :${name}-document a prov:Entity .
       :${name} a cascade:Revision ; cascade:revisionOf :${record} ; cascade:version :${version} ;
         prov:wasDerivedFrom :${name}-document ; prov:wasGeneratedBy :${name}-import ; prov:generatedAtTime ${this.#now} ;
         pav:lastUpdateOn ${time(String(says.changed))} ;
         cascade:observedAsOf ${this.#now} ; cascade:observedAsOfBasis cascade:ObservedFromImportStarted .`,
    );
  }

  /** A document that gives a state again and writes no revision. */
  again(
    name: string,
    version: string,
    { changed, made = changed ?? "2026-06-01" }: Says,
  ): Promise<void> {
    return this.file(
      this.#import(name, made, `; cascade:repeatsState :${name}-state`) +
        `:${name}-state a cascade:RepeatedState ; cascade:version :${version} ${
          changed === undefined ? "" : `; pav:lastUpdateOn ${time(changed)}`
        } .`,
    );
  }

  /** The person's own entry of a state of the record. */
  enter(record: string, name: string, says: Says = {}): Promise<void> {
    const version = says.version ?? `${name}-version`;
    return this.file(
      `${this.#version(record, { ...says, version })}
       :${name}-session a cascade:HandEntrySession ; prov:startedAtTime ${this.#now} ;
         prov:qualifiedAssociation :${name}-by . :${name}-by prov:agent :person ; prov:hadRole cascade:AuthorRole .
       :${name} a cascade:Revision ; cascade:revisionOf :${record} ; cascade:version :${version} ;
         prov:wasGeneratedBy :${name}-session ; prov:generatedAtTime ${this.#now} ;
         cascade:observedAsOf ${this.#now} ; cascade:observedAsOfBasis cascade:ObservedFromEntrySessionStarted .`,
    );
  }

  leadOf(record: string): string {
    const row = this.index.store.db
      .prepare("SELECT lead FROM entry WHERE iri = ?")
      .get(entryOf(this.index.store, `urn:x:${record}`) ?? "");
    return String(row?.["lead"]).replace("urn:x:", "");
  }

  /** The members of the record's entry, its lead first. */
  orderOf(record: string): string[] {
    return this.index.store.db
      .prepare("SELECT record FROM entry_member WHERE entry = ? ORDER BY place")
      .all(entryOf(this.index.store, `urn:x:${record}`) ?? "")
      .map((row) => String(row["record"]).replace("urn:x:", ""));
  }

  /** That the store holds what one built whole from the same files does. */
  asWhole(after: string): void {
    this.#whole.workOutAll();
    assert.deepEqual(shownBy(this.index), shownBy(this.#whole), after);
  }

  /** That the store holds the revisions, the leads, the members the statuses are from and the flags the vocabulary's queries give. */
  async asSaid(after: string): Promise<void> {
    const { store } = this.index;
    const union = await derived(store);
    const { rows } = await union.select(
      `PREFIX cascade: <https://ns.cascadeprotocol.org/cascade#>
       SELECT DISTINCT ?what ?of ?is WHERE {
         { VALUES (?what ?term) { ("current" cascade:currentRevision) ("lead" cascade:leadMember) ("status" cascade:statusFrom) }
           ?of ?term ?is } UNION
         { ?entry cascade:passedOverMember ?of BIND ("passed over" AS ?what) BIND (?of AS ?is) } UNION
         { ?of cascade:directionsDifferFrom ?other . BIND ("differs" AS ?what) BIND (?of AS ?is) } }`,
    );
    const said = rows.map((row) =>
      ["what", "of", "is"].map((name) => row.get(name)?.value).join(" "),
    );
    const held = store.db
      .prepare(
        `SELECT 'current' AS what, record AS subject, revision AS object FROM current
         UNION ALL SELECT 'lead', iri, lead FROM entry
         UNION ALL SELECT 'status', iri, status_from FROM entry WHERE status_from IS NOT NULL
         UNION ALL SELECT 'passed over', record, record FROM entry_member WHERE passed_over = 1
         UNION ALL SELECT 'differs', record, record FROM entry_member WHERE directions_differ = 1`,
      )
      .all()
      .map(({ what, subject, object }) =>
        [String(what), long(String(subject)), long(String(object))].join(" "),
      );
    assert.deepEqual(held.sort(), [...new Set(said)].sort(), after);
  }
}

/**
 * Befores filed, taken back and replaced at random over records in an entry and outside it, whose states are given again
 * by documents and by the person: after each write the store holds what one built whole does, and after every
 * `compared` writes what the vocabulary's queries give. Gives how often a write that named no record of the entry
 * moved its lead: by a judgment, and by a state given again.
 */
export async function chainsOfBefores(
  seed: number,
  { steps, compared }: { readonly steps: number; readonly compared: number },
): Promise<{ readonly judged: number; readonly given: number }> {
  const through = { judged: 0, given: 0 };
  const random = seeded(seed);
  const pick: Pick = (...of) =>
    of[Math.floor(random() * of.length)] as (typeof of)[number];
  const kept = new Kept();
  await kept.file(PEOPLE[1]);
  const medicine = "PrescribedOrReportedMedication";
  const kind = pick(medicine, medicine, medicine, "ProblemOrDiagnosis");
  // Most Befores make a chain from `a` and `b` through `x` and `y` to `c`, which was written first and changed last, so
  // that it leads where the chain reaches it; the few others put them in the entry, or make a cycle.
  const records = ["a", "b", "x", "y", "c"];
  // Not the entry's: one the person entered leads it whatever the chains say, and one judged wrong is gone from it.
  const outside = ["x", "y"];
  const states = new Map<string, { revision: string; version: string }[]>();
  const standing: string[] = [];
  /** The Befores that stand, each with the records it names. */
  const befores = new Map<string, readonly string[]>();
  const state = async (record: string, nth: number) => {
    const revision = `${record}-${String(nth)}`;
    const version = `${revision}-version`;
    states.set(record, [...(states.get(record) ?? []), { revision, version }]);
    await kept.state(record, revision, {
      kind,
      version,
      written: `2026-0${String(record === "c" ? 1 : pick(2, 3))}-01`,
      changed: `2026-0${String(record === "c" ? pick(6, 7) : pick(4, 5, 6))}-02`,
      dose: pick("1", "2"),
      status: pick(
        ...Array<string>(8).fill("active"),
        "nullified",
        "completed",
      ),
    });
  };
  /** One of the record's states, most often its last. */
  const stateOf = (record: string) => {
    const of = states.get(record)!;
    return pick(...Array<boolean>(9).fill(true), false)
      ? of.at(-1)!
      : pick(...of);
  };
  for (const record of records) await state(record, 0);
  for (const other of ["b", "c"]) {
    await kept.same(`a-${other}`, "a", other);
    standing.push(`a-${other}`);
  }
  for (let step = 1; step <= steps; step++) {
    // One taken out of the entry soon comes back, so that there is most often an entry for the chains to order.
    const apart = ["b", "c"].filter(
      (each) =>
        entryOf(kept.index.store, `urn:x:${each}`) !==
        entryOf(kept.index.store, "urn:x:a"),
    );
    const act = pick(
      ...apart.flatMap(() => Array<string>(9).fill("same")),
      ...["before", "before", "before", "before", "before", "before"],
      ...["before", "before", "retract", "retract"],
      ...["replace", "part", "same", "erroneous", "state"],
      ...["again", "again", "again", "enter"],
    );
    const name = `${act}-${String(step)}`;
    const { store } = kept.index;
    const entry = entryOf(store, "urn:x:a");
    const lead = kept.leadOf("a");
    const back =
      act === "part"
        ? standing.at(-1)
        : act === "retract" || act === "replace"
          ? pick(...befores.keys())
          : undefined;
    const named = [...(befores.get(back ?? "") ?? [])];
    if (act === "state") await state(pick(...records), step);
    else if (act === "again" || act === "enter") {
      const record = pick(...outside, ...(act === "enter" ? [] : records));
      const { version } = stateOf(record);
      const month = pick("04", "05", "06", "07", "08", "09", "");
      const says = month === "" ? {} : { changed: `2026-${month}-15` };
      if (act === "enter") await kept.enter(record, name, { version });
      else if (pick(true, false)) await kept.again(name, version, says);
      else {
        await kept.state(record, name, { ...says, version });
        states.get(record)!.push({ revision: name, version });
      }
      named.push(record);
    } else if (act === "same" || act === "erroneous") {
      if (act === "same")
        await kept.same(name, "a", pick(...apart, ...apart, "x"));
      else
        await kept.judge(
          name,
          "Erroneous",
          `prov:hadMember :${stateOf(pick(...outside)).revision}`,
        );
      standing.push(name);
    } else if (act === "before" || act === "replace") {
      const chain = ["ax", "bx", "xy", "xy", "yc", "yc"];
      const [earlier, later] = [
        ...pick(...chain, ...chain, "ab", "bc", "xc", "cy", "ya"),
      ] as [string, string];
      const ends = [earlier, later];
      await kept.before(
        name,
        stateOf(earlier).revision,
        stateOf(later).revision,
        back,
      );
      befores.set(name, ends);
      named.push(...ends);
    } else if (back !== undefined) await kept.retract(back);
    if (back !== undefined) {
      befores.delete(back);
      if (standing.includes(back)) standing.splice(standing.indexOf(back), 1);
    }
    if (
      named.length > 0 &&
      kept.leadOf("a") !== lead &&
      named.every((record) => entryOf(store, `urn:x:${record}`) !== entry)
    )
      through[act === "again" || act === "enter" ? "given" : "judged"]++;
    const after = `seed ${String(seed)}, step ${String(step)}: ${name}`;
    kept.asWhole(after);
    if (step % compared === 0) await kept.asSaid(after);
  }
  return through;
}
