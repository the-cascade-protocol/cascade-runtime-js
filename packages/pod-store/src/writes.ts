import {
  type BlankNode,
  clock,
  type IdsAndTime,
  type Layout,
  type NamedNode,
  ntriples,
  type Term,
  type Triple,
} from "@cascade-runtime/runtime";
import { CurrentRevisions } from "./current.js";
import { Entries } from "./entries.js";
import { Medications } from "./medications.js";
import type { PodStore } from "./index.js";
import { long, short } from "./terms.js";

/** What a person says of things in the pod: the vocabulary's verdicts a person gives. */
export type Verdict =
  | "Same"
  | "Different"
  | "Before"
  | "ClockDiscounted"
  | "Erroneous"
  | "NotAbout"
  | "About";

/** Who says it, in what role, and who wrote it down when that is someone else (N10). */
export interface Speaker {
  readonly agent: string;
  /** A role of the vocabulary's, without its prefix: `PatientRole`, `RelatedPersonRole`, `AuthorRole`. */
  readonly role: string;
  /** Who typed it in, when not the speaker: an association in `cascade:EntererRole`. */
  readonly recorder?: string;
}

/** A file a write made: its path in the pod, its bytes, and the records whose derived state it may change. */
export interface Written {
  readonly iri: string;
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly triples: readonly Triple[];
  /** Records, by IRI, whose current revision and entry the write worked out again. */
  readonly touched: readonly string[];
}

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const PROV = "http://www.w3.org/ns/prov#";
const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const OA = "http://www.w3.org/ns/oa#";
const DCT = "http://purl.org/dc/terms/";
const XSD_DATE_TIME = "http://www.w3.org/2001/XMLSchema#dateTime";

/** Refused: the write names what the pod does not hold, or says what cannot be. Nothing is written. */
export class WriteRefused extends Error {}

const node = (value: string): NamedNode => ({ termType: "NamedNode", value });
const text = (value: string, datatype?: string): Term => ({
  termType: "Literal",
  value,
  language: "",
  datatype: node(datatype ?? "http://www.w3.org/2001/XMLSchema#string"),
});

/**
 * The write calls: a person's judgment, its withdrawal and a note. Each is checked with point queries against the
 * store, written as one file of the pod (the folder is the record), loaded into the store at once, and returns the
 * records whose current revision and entry it worked out again. The caller puts `bytes` at `path` in the pod.
 */
export class PodWrites {
  readonly #known;
  readonly #recordOf;
  readonly #judgment;
  readonly #withdrawn;
  readonly #membersOf;
  readonly #isNote;
  readonly #current;
  readonly #entries;
  readonly #medications;
  #blank = 0;

  constructor(
    readonly store: PodStore,
    readonly layout: Layout,
    readonly ids: IdsAndTime = clock,
  ) {
    const { db } = store;
    this.#current = new CurrentRevisions(db);
    this.#entries = new Entries(db);
    this.#medications = new Medications(db);
    this.#known = db.prepare(
      `WITH asked(i) AS (SELECT ?) SELECT 1 FROM is_a WHERE subject = (SELECT i FROM asked) UNION ALL SELECT 1 FROM record WHERE iri = (SELECT i FROM asked)
       UNION ALL SELECT 1 FROM revision WHERE iri = (SELECT i FROM asked) UNION ALL SELECT 1 FROM version WHERE iri = (SELECT i FROM asked)
       UNION ALL SELECT 1 FROM agent WHERE iri = (SELECT i FROM asked) UNION ALL SELECT 1 FROM document WHERE iri = (SELECT i FROM asked)
       UNION ALL SELECT 1 FROM judgment WHERE iri = (SELECT i FROM asked) LIMIT 1`,
    );
    this.#recordOf = db.prepare(
      `WITH asked(i) AS (SELECT ?) SELECT iri AS record FROM record WHERE iri = (SELECT i FROM asked)
       UNION SELECT record FROM revision WHERE iri = (SELECT i FROM asked) AND record IS NOT NULL
       UNION SELECT record FROM version WHERE iri = (SELECT i FROM asked) AND record IS NOT NULL`,
    );
    this.#judgment = db.prepare("SELECT verdict FROM judgment WHERE iri = ?");
    this.#withdrawn = db.prepare(
      "SELECT 1 FROM activity_invalidated WHERE thing = ? LIMIT 1",
    );
    this.#membersOf = db.prepare(
      "SELECT member FROM judgment_member WHERE judgment = ?",
    );
    this.#isNote = db.prepare(
      "SELECT 1 FROM other WHERE subject = ? AND predicate = 'oa:motivatedBy' LIMIT 1",
    );
  }

  /**
   * A judgment: `members` are what it is about. A change is a new judgment that `replaces` the one it changes. Same and
   * Different take two or more members; Before names the earlier of its two as `earlier`.
   */
  judge(judgment: {
    readonly verdict: Verdict;
    readonly members: readonly string[];
    readonly by: Speaker;
    readonly earlier?: string;
    readonly replaces?: readonly string[];
    readonly description?: string;
    readonly iri?: string;
  }): Written {
    const { verdict, members, by, earlier, replaces = [] } = judgment;
    if (members.length === 0)
      throw new WriteRefused("a judgment names no member");
    if ((verdict === "Same" || verdict === "Different") && members.length < 2)
      throw new WriteRefused(`${verdict} names two members or more`);
    if (
      verdict === "Before" &&
      (members.length !== 2 ||
        earlier === undefined ||
        !members.includes(earlier))
    )
      throw new WriteRefused(
        "Before names two members and which of them is earlier",
      );
    for (const member of members) this.#mustKnow(member);
    for (const replaced of replaces) {
      if (this.#judgment.get(short(replaced)) === undefined)
        throw new WriteRefused(`${replaced} is no judgment the pod holds`);
      if (this.#withdrawn.get(short(replaced)) !== undefined)
        throw new WriteRefused(
          `${replaced} was withdrawn: a withdrawn judgment is not changed`,
        );
    }
    const iri = judgment.iri ?? this.ids.newId();
    const subject = node(iri);
    const act = this.#newBlank();
    const triples: Triple[] = [
      [subject, node(`${RDF}type`), node(`${CASCADE}Judgment`)],
      [subject, node(`${CASCADE}verdict`), node(`${CASCADE}${verdict}`)],
      ...members.map((member): Triple => [
        subject,
        node(`${PROV}hadMember`),
        node(member),
      ]),
      ...(earlier === undefined
        ? []
        : [
            [subject, node(`${CASCADE}earlierMember`), node(earlier)] as Triple,
          ]),
      ...replaces.map((replaced): Triple => [
        subject,
        node(`${DCT}replaces`),
        node(replaced),
      ]),
      ...(judgment.description === undefined
        ? []
        : [
            [
              subject,
              node(`${DCT}description`),
              text(judgment.description),
            ] as Triple,
          ]),
      [subject, node(`${PROV}wasAttributedTo`), node(by.agent)],
      [subject, node(`${PROV}wasGeneratedBy`), act],
      ...this.#associations(act, by),
      [
        subject,
        node(`${PROV}generatedAtTime`),
        text(this.ids.now(), XSD_DATE_TIME),
      ],
    ];
    const touched = new Set([
      ...members.flatMap((member) => this.#records(member)),
      ...replaces.flatMap((replaced) => this.#membersOfJudgment(replaced)),
    ]);
    return this.#write(iri, `${CASCADE}Judgment`, [], triples, touched);
  }

  /** Takes back a judgment or a note: an activity that invalidates it. */
  withdraw(withdrawal: {
    readonly thing: string;
    readonly by: Speaker;
    readonly description?: string;
    readonly iri?: string;
  }): Written {
    const { thing, by } = withdrawal;
    const isJudgment = this.#judgment.get(short(thing)) !== undefined;
    if (!isJudgment && this.#isNote.get(short(thing)) === undefined)
      throw new WriteRefused(`${thing} is no judgment or note the pod holds`);
    const iri = withdrawal.iri ?? this.ids.newId();
    const subject = node(iri);
    const triples: Triple[] = [
      [subject, node(`${RDF}type`), node(`${PROV}Activity`)],
      [subject, node(`${PROV}invalidated`), node(thing)],
      ...(withdrawal.description === undefined
        ? []
        : [
            [
              subject,
              node(`${DCT}description`),
              text(withdrawal.description),
            ] as Triple,
          ]),
      [subject, node(`${PROV}wasAssociatedWith`), node(by.agent)],
      ...this.#associations(subject, by),
      [
        subject,
        node(`${PROV}startedAtTime`),
        text(this.ids.now(), XSD_DATE_TIME),
      ],
    ];
    const touched = new Set(isJudgment ? this.#membersOfJudgment(thing) : []);
    return this.#write(
      iri,
      `${PROV}Activity`,
      [`${PROV}invalidated`],
      triples,
      touched,
    );
  }

  /** A note on something the pod holds: a comment, or a question for the next visit. */
  note(note: {
    readonly target: string;
    readonly text: string;
    readonly by: Speaker;
    readonly motivation?: "commenting" | "questioning";
    readonly iri?: string;
  }): Written {
    this.#mustKnow(note.target);
    const iri = note.iri ?? this.ids.newId();
    const subject = node(iri);
    const body = this.#newBlank();
    const act = this.#newBlank();
    const triples: Triple[] = [
      [subject, node(`${RDF}type`), node(`${OA}Annotation`)],
      [
        subject,
        node(`${OA}motivatedBy`),
        node(`${OA}${note.motivation ?? "commenting"}`),
      ],
      [subject, node(`${OA}hasTarget`), node(note.target)],
      [subject, node(`${OA}hasBody`), body],
      [body, node(`${RDF}type`), node(`${OA}TextualBody`)],
      [body, node(`${RDF}value`), text(note.text)],
      [subject, node(`${PROV}wasAttributedTo`), node(note.by.agent)],
      [subject, node(`${PROV}wasGeneratedBy`), act],
      ...this.#associations(act, note.by),
      [
        subject,
        node(`${PROV}generatedAtTime`),
        text(this.ids.now(), XSD_DATE_TIME),
      ],
    ];
    return this.#write(
      iri,
      `${OA}Annotation`,
      [`${OA}motivatedBy`],
      triples,
      new Set(),
    );
  }

  #write(
    iri: string,
    kind: string,
    stating: readonly string[],
    triples: Triple[],
    touched: ReadonlySet<string>,
  ): Written {
    const path = this.layout.place(kind, stating).path(iri);
    this.store.load(path, triples);
    const records = [...touched].map(short);
    this.#current.workOut(records);
    this.#entries.workOut(records);
    this.#medications.workOut(records);
    return {
      iri,
      path,
      bytes: ntriples(triples),
      triples,
      touched: [...touched].sort(),
    };
  }

  #associations(act: NamedNode | BlankNode, by: Speaker): Triple[] {
    const said = this.#newBlank();
    const triples: Triple[] = [
      [act, node(`${PROV}qualifiedAssociation`), said],
      [said, node(`${PROV}agent`), node(by.agent)],
      [said, node(`${PROV}hadRole`), node(`${CASCADE}${by.role}`)],
    ];
    if (by.recorder !== undefined) {
      const typed = this.#newBlank();
      triples.push(
        [act, node(`${PROV}qualifiedAssociation`), typed],
        [typed, node(`${PROV}agent`), node(by.recorder)],
        [typed, node(`${PROV}hadRole`), node(`${CASCADE}EntererRole`)],
      );
    }
    return triples;
  }

  #mustKnow(iri: string): void {
    if (this.#known.get(short(iri)) === undefined)
      throw new WriteRefused(`${iri} is nothing the pod holds`);
  }

  /** The record a record, revision or version is of: none for anything else. */
  #records(iri: string): string[] {
    return this.#recordOf
      .all(short(iri))
      .map((row) => long(String(row["record"])));
  }

  #membersOfJudgment(judgment: string): string[] {
    return this.#membersOf
      .all(short(judgment))
      .flatMap((row) => this.#records(long(String(row["member"]))));
  }

  #newBlank(): BlankNode {
    this.#blank += 1;
    return { termType: "BlankNode", value: `w${this.#blank}` };
  }
}
