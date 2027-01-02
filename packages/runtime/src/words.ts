import { type Files, readText } from "./files.js";
import { Graph } from "./graph.js";
import { scopesOf } from "@cascade-runtime/ccda-download";
import {
  documentName,
  enteredRecordName,
  fingerprint,
  recordFromCcdaName,
  recordFromCcdaWithoutIdName,
  recordFromDocumentName,
  recordFromServerName,
} from "./names.js";
import { MATCHER } from "./matcher.js";
import { codeIri, iri, RDF, written } from "./rdf.js";
import {
  reasonLabels,
  referenceIndex,
  tableTerms,
  versionsNumbered,
} from "./references.js";
import type { Replayed } from "./replay.js";
import { CASCADE } from "./step.js";
import { selected, type Dataset, type StoreFactory } from "./store.js";

export const PROV = "http://www.w3.org/ns/prov#";
export const PAV = "http://purl.org/pav/";
const RDFS = "http://www.w3.org/2000/01/rdf-schema#";
const FOAF = "http://xmlns.com/foaf/0.1/";
const PIM = "http://www.w3.org/ns/pim/space#";

export const KINDS: Readonly<Record<string, string>> = {
  allergy: `${CASCADE}AllergyOrIntolerance`,
  condition: `${CASCADE}ProblemOrDiagnosis`,
  immunization: `${CASCADE}Vaccination`,
  procedure: `${CASCADE}MedicalProcedure`,
  medication: `${CASCADE}PrescribedOrReportedMedication`,
  dispense: `${CASCADE}MedicationDispense`,
  "lab result": `${CASCADE}LaboratoryTestResult`,
  observation: `${CASCADE}Observation`,
  note: `${CASCADE}ClinicalNoteOrDocument`,
  specimen: `${CASCADE}Specimen`,
  "family history": `${CASCADE}FamilyMemberHistory`,
  encounter: `${CASCADE}HealthcareEncounter`,
  practitioner: `${CASCADE}HealthcarePractitioner`,
  variant: `${CASCADE}GeneticVariantFinding`,
  "variant interpretation": `${CASCADE}VariantInterpretation`,
};

export const JUSTIFICATIONS: Readonly<Record<string, string>> = {
  "same code": `${CASCADE}SameCode`,
  "same code and date": `${CASCADE}SameCodeAndDate`,
  "same mapped code": `${CASCADE}SameMappedCode`,
  "same mapped code and date": `${CASCADE}SameMappedCodeAndDate`,
  "same medication code": `${CASCADE}SameMedicationCode`,
  "same result": `${CASCADE}SameResult`,
  "same result on one day": `${CASCADE}SameResultOnOneDay`,
  "same converted code": `${CASCADE}SameConvertedCode`,
  "same code and period": `${CASCADE}SameCodeAndPeriod`,
  "same brand generic": `${CASCADE}SameBrandGeneric`,
  "same product code": `${CASCADE}SameProductCode`,
  "same variation": `${CASCADE}SameVariation`,
  "same variation through the table": `${CASCADE}SameVariationThroughTable`,
  "same self-asserted base URL and authorization endpoint on one host": `${CASCADE}SameSelfAssertedBaseUrlAndAuthorizationEndpointOnOneHost`,
  "same business identifier and test code within one organization": `${CASCADE}SameBusinessIdentifierAndTestCodeWithinOneOrganization`,
  "same note type and text grown within one organization": `${CASCADE}SameNoteTypeAndTextGrownWithinOneOrganization`,
  "same note type and text": `${CASCADE}SameNoteTypeAndText`,
  "same note or document master identifier": `${CASCADE}SameNoteOrDocumentMasterIdentifier`,
  "same product code and prior prescription": `${CASCADE}SameProductCodeAndPriorPrescription`,
  "same condition business identifier within one organization": `${CASCADE}SameConditionBusinessIdentifierWithinOneOrganization`,
};

/** What a code system's name in a step joins: the IRIs of a registered code system, a property's literals, or either. */
const CODES: Readonly<
  Record<string, { readonly system?: string; readonly literal?: string }>
> = {
  SNOMED: { system: `${CASCADE}SNOMEDCT` },
  RxNorm: { system: `${CASCADE}RxNorm` },
  "ICD-10-CM": { system: `${CASCADE}ICD10CM` },
  LOINC: { system: `${CASCADE}LOINC` },
  NDC: { system: `${CASCADE}NDC` },
  CVX: { system: `${CASCADE}CVX` },
  HGVS: { literal: `${CASCADE}hgvsCodingDnaExpression` },
  ClinVar: { literal: `${CASCADE}clinvarVariationId` },
};

const either = (words: readonly string[]): string =>
  words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");

/** An interpretation has neither a code nor a name, so no step names one: a step names the variant it interprets. */
const NAMED_KINDS = Object.keys(KINDS).filter(
  (kind) => kind !== "variant interpretation",
);

const SAID = new RegExp(
  `^(${either(NAMED_KINDS)})(?: (${either(Object.keys(CODES))}) (\\S+))?(?: "([^"]*)")?(?: from (\\S+))?$`,
);

const NAMES = [
  `${CASCADE}allergenName`,
  `${CASCADE}conditionName`,
  `${CASCADE}vaccineName`,
  `${CASCADE}procedureName`,
  `${CASCADE}drugName`,
  `${CASCADE}testName`,
  `${CASCADE}noteOrDocumentTitle`,
  // A description is a note's own field, never a title: an example names a FHIR note, which states no title, by it.
  `${CASCADE}noteOrDocumentDescription`,
  `${CASCADE}hgvsCodingDnaExpression`,
  `${CASCADE}encounterTypeName`,
  `${FOAF}name`,
];

/** A person `people.ttl` names: the pod's subject, its address, and the folder of their scripted input. */
export interface Person {
  readonly name: string;
  readonly subject: string;
  readonly address: string;
  /** The folder of the person's scripted input in the vocabulary, without a trailing slash. */
  readonly folder: string;
}

/** The people of the scripted input beside a feature file, by name. */
export async function peopleOf(
  vocabulary: Files,
  folder: string,
  parse: (turtle: string, base: string) => Promise<Graph>,
): Promise<Map<string, Person>> {
  const path = `${folder}/scripted-input/people.ttl`;
  const bytes = await vocabulary.read(path);
  const people = new Map<string, Person>();
  if (bytes === undefined) return people;
  const graph = await parse(
    new TextDecoder().decode(bytes),
    vocabulary.iri + path,
  );
  for (const subject of graph.subjects(`${FOAF}name`)) {
    const [name] = graph.objects(subject, `${FOAF}name`);
    const [address] = graph.objects(subject, `${PIM}storage`);
    if (name === undefined || address === undefined) continue;
    if (!address.value.endsWith("/"))
      throw new Error(
        `${path} gives ${name.value} the pod ${address.value}, which does not end in a slash`,
      );
    people.set(name.value, {
      name: name.value,
      subject: subject.value,
      address: address.value,
      folder: `${folder}/scripted-input/${name.value.toLowerCase()}`,
    });
  }
  return people;
}

interface Handles {
  readonly records?: Record<string, Record<string, unknown>>;
  readonly profiles?: Record<string, Record<string, unknown>>;
  readonly judgments?: Record<string, string>;
}

/**
 * The record name a handle's inputs give where the kit's files alone decide it: a server's resource, a document's
 * selector, or a C-CDA document's entry by its id or its class and key or members. Undefined for the inputs that need a
 * replay (an entry's position, a download).
 */
export async function recordNamedByInputs(
  vocabulary: Files,
  kit: string,
  handle: string,
  inputs: Readonly<Record<string, unknown>>,
): Promise<string | undefined> {
  const { server, type, id, document, selector } = inputs;
  if (
    typeof server === "string" &&
    typeof type === "string" &&
    typeof id === "string"
  )
    return recordFromServerName(server, type, id);
  if (typeof document !== "string") return undefined;
  const path = `${kit}/${document}`;
  const bytes = await vocabulary.read(path);
  if (typeof selector === "string") {
    if (bytes === undefined)
      throw new Error(`${vocabulary.iri}${path} does not exist`);
    return recordFromDocumentName(await documentName(bytes), selector);
  }
  const scopes = bytes === undefined ? undefined : scopesOf(bytes);
  if (scopes === undefined)
    throw new Error(`${handle} names ${path}, which is no C-CDA document`);
  if (scopes === null)
    throw new Error(
      `${handle} names ${path}, whose custodian has no id that names an organization, or which states not exactly one patient with an id: handles.json gives its selector`,
    );
  const { identifier, class: entryClass, key, members } = inputs;
  const strings = (value: unknown): value is string[] =>
    Array.isArray(value) && value.every((part) => typeof part === "string");
  if (typeof identifier === "string") {
    const colon = identifier.indexOf(":");
    return recordFromCcdaName({
      ...scopes,
      entry:
        colon === -1
          ? { root: identifier }
          : {
              root: identifier.slice(0, colon),
              extension: identifier.slice(colon + 1),
            },
    });
  }
  if (typeof entryClass === "string" && (strings(key) || strings(members)))
    return recordFromCcdaWithoutIdName({
      ...scopes,
      entryClass: `${CASCADE}${entryClass}`,
      ...(strings(key)
        ? { keyFingerprint: await fingerprint(key) }
        : { membersFingerprint: await fingerprint(members as string[]) }),
    });
  throw new Error(`handles.json gives ${handle} no name inputs`);
}

/** Splits a list of things in words, joined by `,`, `and` or `or`, outside quotes. */
export function listed(words: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < words.length; i++) {
    const rest = words.slice(i);
    if (words[i] === '"') quoted = !quoted;
    if (!quoted) {
      const joint = /^(, and |, or |, | and | or )/.exec(rest);
      if (joint !== null) {
        parts.push(current.trim());
        current = "";
        i += joint[0].length - 1;
        continue;
      }
    }
    current += words[i];
  }
  parts.push(current.trim());
  return parts.filter((part) => part !== "");
}

/** Things named in words, resolved over one pod as an example reads it. */
export class Words {
  readonly #store: Dataset;
  readonly #newStore: StoreFactory;
  readonly #replayed: Replayed;
  readonly #vocabulary: Files;
  readonly #person: Person;
  readonly #people: ReadonlyMap<string, Person>;
  readonly #handles: Handles | undefined;
  readonly #kit: string;
  #references: Promise<Graph> | undefined;
  readonly #names = new Map<string, string>();
  readonly #entryOf:
    ((record: string) => Promise<string | undefined>) | undefined;

  constructor(options: {
    readonly store: Dataset;
    readonly newStore: StoreFactory;
    readonly replayed: Replayed;
    readonly vocabulary: Files;
    readonly person: Person;
    readonly people: ReadonlyMap<string, Person>;
    /** The folder of the feature file, which a kit's `expected/handles.json` is under. */
    readonly folder: string;
    readonly handles?: Handles;
    /** The entry holding a record, as the pod's store names it (#1124). */
    readonly entryOf?: (record: string) => Promise<string | undefined>;
  }) {
    this.#entryOf = options.entryOf;
    this.#store = options.store;
    this.#newStore = options.newStore;
    this.#replayed = options.replayed;
    this.#vocabulary = options.vocabulary;
    this.#person = options.person;
    this.#people = options.people;
    this.#handles = options.handles;
    this.#kit = options.folder;
  }

  static async handlesOf(
    vocabulary: Files,
    folder: string,
  ): Promise<Handles | undefined> {
    const bytes = await vocabulary.read(`${folder}/expected/handles.json`);
    return bytes === undefined
      ? undefined
      : (JSON.parse(new TextDecoder().decode(bytes)) as Handles);
  }

  /** The words an IRI was named by in this example, or the IRI. */
  shown(name: string): string {
    return this.#names.get(name) ?? `<${name}>`;
  }

  /** The words a left-out reason is said in: the skos:prefLabel the vocabulary gives it, or the IRI. */
  async reasonShown(reason: string): Promise<string> {
    return (
      (await reasonLabels(this.#vocabulary, this.#newStore)).get(reason) ??
      `<${reason}>`
    );
  }

  #remember(words: string, name: string): string {
    if (!this.#names.has(name)) this.#names.set(name, words);
    return name;
  }

  #select(query: string): Promise<string[][]> {
    return selected(this.#store, query);
  }

  async #one(words: string, query: string, what = "thing"): Promise<string> {
    const found = [
      ...new Set((await this.#select(query)).map(([v]) => v ?? "")),
    ];
    if (found.length !== 1)
      throw new Error(
        `"${words}" names ${found.length === 0 ? "no" : String(found.length)} ${what}${found.length > 1 ? "s" : ""} in the pod`,
      );
    return this.#remember(words, found[0] ?? "");
  }

  #references_(): Promise<Graph> {
    this.#references ??= referenceIndex(
      this.#vocabulary,
      this.#person.folder,
      (bytes, base) => this.#newStore().parse(bytes, base),
    );
    return this.#references;
  }

  /** What references.ttl states about a series or a version, less the version a series ships with, each triple written. */
  async described(name: string): Promise<string[]> {
    return (await this.#references_())
      .match(iri(name))
      .filter(
        ([, predicate]) => predicate.value !== `${CASCADE}defaultTableVersion`,
      )
      .map((triple) => triple.map(written).join(" "));
  }

  /** Whether references.ttl lists the name as a version of a series of no table kind: a version of a rule list. */
  async isRuleListVersion(name: string): Promise<boolean> {
    const index = await this.#references_();
    const [series] = index.objects(iri(name), `${PROV}specializationOf`);
    return (
      series !== undefined &&
      index.objects(series, `${CASCADE}tableKind`).length === 0
    );
  }

  /** A reference series by its label, or a version as `<label> version <version>`, as references.ttl names it. */
  async reference(words: string): Promise<string | undefined> {
    const index = await this.#references_();
    const series = index
      .subjects(`${RDFS}label`)
      .find(
        (subject) => index.objects(subject, `${RDFS}label`)[0]?.value === words,
      );
    if (series !== undefined) return this.#remember(words, series.value);
    const versioned = /^(.+) version (\S+)$/.exec(words);
    const [version] =
      versioned === null
        ? []
        : versionsNumbered(index, versioned[1] ?? "", versioned[2] ?? "");
    return version === undefined ? undefined : this.#remember(words, version);
  }

  async #handle(handle: string): Promise<string | undefined> {
    const judgment = this.#handles?.judgments?.[handle];
    if (judgment !== undefined) return judgment;
    const inputs =
      this.#handles?.records?.[handle] ?? this.#handles?.profiles?.[handle];
    if (inputs === undefined) return undefined;
    const { entry, position, download } = inputs;
    const named = await recordNamedByInputs(
      this.#vocabulary,
      this.#kit,
      handle,
      inputs,
    );
    if (named !== undefined) return named;
    if (typeof entry === "string" && typeof position === "number") {
      const file = entry.slice(entry.lastIndexOf("/entries/") + 1);
      const step = this.#replayed.steps.find(
        ({ step: done }) =>
          done.happened.kind === "entry" && done.happened.file === file,
      );
      if (step === undefined)
        throw new Error(
          `${handle} names the entry ${entry}, which no step made`,
        );
      if (step.activity === undefined)
        throw new Error(
          `${handle} names the entry ${entry}, which made nothing`,
        );
      return enteredRecordName(step.activity, position);
    }
    if (typeof download === "string") {
      const document = await this.#document(`${this.#kit}/${download}`);
      return this.#one(
        handle,
        `SELECT DISTINCT ?record WHERE { ?revision <${CASCADE}revisionOf> ?record ; <${PROV}wasDerivedFrom> <${document}> }`,
        "record",
      );
    }
    throw new Error(`handles.json gives ${handle} no name inputs`);
  }

  async #document(path: string): Promise<string> {
    const bytes = await this.#vocabulary.read(path);
    if (bytes === undefined)
      throw new Error(`${this.#vocabulary.iri}${path} does not exist`);
    return documentName(bytes);
  }

  /** The patterns a version holding the code of the named code system matches, the IRI the vocabulary registers or a literal. */
  async #coded(system: string, code: string): Promise<string> {
    const { system: registered, literal } = CODES[system]!;
    const alternatives: string[] = [];
    if (registered !== undefined) {
      const found = (
        await tableTerms(this.#vocabulary, this.#newStore)
      ).codeSystems.find(({ iri }) => iri === registered);
      if (found === undefined)
        throw new Error(
          `${system} is the code system ${registered}, which the vocabulary does not register`,
        );
      alternatives.push(`?version ?coded <${codeIri(found.uriSpace, code)}>`);
    }
    if (literal !== undefined)
      alternatives.push(`?version <${literal}> ${JSON.stringify(code)}`);
    return alternatives.map((each) => `{ ${each} }`).join(" UNION ");
  }

  /** A record in words: a handle, or its kind with its code, its name or both, and `from <source>` where needed. */
  async record(words: string): Promise<string> {
    const handled = await this.#handle(words);
    if (handled !== undefined) return this.#remember(words, handled);
    const server = /^server (\S+)$/.exec(words);
    if (server !== null)
      return this.#one(
        words,
        `SELECT DISTINCT ?record WHERE { ?record a <${CASCADE}Server> ; <${CASCADE}serverBaseUrl> ${JSON.stringify(server[1])} }`,
        "record",
      );
    const said = SAID.exec(words);
    if (said === null || (said[2] === undefined && said[4] === undefined))
      throw new Error(`"${words}" names no record`);
    const [, kind, system, code, name, source] = said;
    const type = KINDS[kind ?? ""] ?? "";
    const coded =
      system === undefined ? "" : `${await this.#coded(system, code ?? "")} .`;
    const named =
      name === undefined
        ? ""
        : `?version ?named ${JSON.stringify(name)} FILTER (?named IN (${NAMES.map((n) => `<${n}>`).join(", ")})) .`;
    const from =
      source === undefined
        ? ""
        : `?record <${CASCADE}sourceRecordId> ${JSON.stringify(source)} .`;
    return this.#one(
      words,
      `SELECT DISTINCT ?record WHERE { ?record a <${type}> . ?version <${PROV}specializationOf> ?record . ${coded} ${named} ${from} }`,
      "record",
    );
  }

  /** A judgment in words: a person's by its handle or its file's name, or `the matcher's <justification> of <records>`. */
  async judgment(words: string): Promise<string> {
    const handled = this.#handles?.judgments?.[words];
    if (handled !== undefined) return this.#remember(words, handled);
    const filed = /^"([^"]+)"$/.exec(words);
    if (filed !== null) {
      const path = `${this.#person.folder}/judgments/${filed[1] ?? ""}.ttl`;
      const graph = new Graph(
        await this.#newStore().parse(
          await readText(this.#vocabulary, path),
          this.#vocabulary.iri + path,
        ),
      );
      const [judgment] = graph.subjects(
        `${RDF}type`,
        iri(`${CASCADE}Judgment`),
      );
      if (judgment === undefined) throw new Error(`${path} holds no judgment`);
      return this.#remember(words, judgment.value);
    }
    const machine = /^the matcher's (.+?) of (.+)$/.exec(words);
    const justification = JUSTIFICATIONS[machine?.[1] ?? ""];
    if (machine === null || justification === undefined)
      throw new Error(`"${words}" names no judgment`);
    const members = await Promise.all(
      listed(machine[2] ?? "").map((record) => this.record(record)),
    );
    const found = (
      await this
        .#select(`SELECT ?judgment (GROUP_CONCAT(DISTINCT STR(?member); separator=" ") AS ?members) WHERE {
        ?judgment <${PROV}wasAttributedTo> <${MATCHER}> ; <${CASCADE}justification> <${justification}> ; <${PROV}hadMember> ?member
      } GROUP BY ?judgment`)
    ).filter(
      ([, held]) =>
        (held ?? "").split(" ").sort().join(" ") ===
        [...members].sort().join(" "),
    );
    if (found.length !== 1)
      throw new Error(
        `"${words}" names ${found.length === 0 ? "no" : String(found.length)} judgment${found.length === 1 ? "" : "s"} in the pod`,
      );
    return this.#remember(words, found[0]?.[0] ?? "");
  }

  /** What a write made, by its body's file's name: the body's `id` is the name of the judgment or the note it files. */
  async #written(name: string): Promise<string | undefined> {
    const bytes = await this.#vocabulary.read(
      `${this.#person.folder}/writes/${name}.json`,
    );
    if (bytes === undefined) return undefined;
    const { id } = JSON.parse(new TextDecoder().decode(bytes)) as {
      id?: unknown;
    };
    return typeof id === "string" ? id : undefined;
  }

  /** A note or question a person filed, by its file's name: the annotation `annotations/<name>.ttl` holds, or the one a write made. */
  async #note(words: string, name: string): Promise<string> {
    const path = `${this.#person.folder}/annotations/${name}.ttl`;
    const made = await this.#written(name);
    if (made !== undefined) return this.#remember(words, made);
    const graph = new Graph(
      await this.#newStore().parse(
        await readText(this.#vocabulary, path),
        this.#vocabulary.iri + path,
      ),
    );
    const [note] = graph.subjects(
      `${RDF}type`,
      iri("http://www.w3.org/ns/oa#Annotation"),
    );
    if (note === undefined) throw new Error(`${path} holds no annotation`);
    return this.#remember(words, note.value);
  }

  /** A version, `version N of <record>`: the record's versions are numbered in the order its revisions first name them. */
  async versions(record: string): Promise<string[]> {
    return (
      await this.#select(`SELECT ?version (MIN(?at) AS ?first) WHERE {
        ?revision <${CASCADE}revisionOf> <${record}> ; <${CASCADE}version> ?version ; <${PROV}generatedAtTime> ?at
      } GROUP BY ?version ORDER BY ?first`)
    ).map(([version]) => version ?? "");
  }

  /** Anything in words: a record, profile or person, the subject or a related person by name; a judgment; a reference series or version; a version or a revision of a record, `revision N of <record>`; the patient profile its version names; a document; a record's entry; or an IRI in angle brackets, which is itself. */
  async thing(words: string): Promise<string> {
    const bare = /^<([^<>\s]+)>$/.exec(words);
    if (bare !== null) return bare[1] ?? "";
    const person = this.#people.get(words);
    if (person !== undefined) return this.#remember(words, person.subject);
    if (/^[A-Z][a-z]+$/.test(words)) {
      const related = await this.#select(
        `SELECT DISTINCT ?person WHERE { ?person a <${CASCADE}RelatedPerson> . ?version <${PROV}specializationOf> ?person ; <${FOAF}name> ${JSON.stringify(words)} }`,
      );
      if (related.length === 1)
        return this.#remember(words, related[0]?.[0] ?? "");
    }
    if (words === "the runtime")
      return this.#remember(words, this.#replayed.runtime);
    const version = /^version (\d+) of (.+)$/.exec(words);
    if (version !== null) {
      const record = await this.record(version[2] ?? "");
      const found = (await this.versions(record))[Number(version[1]) - 1];
      if (found === undefined) throw new Error(`"${words}" names no version`);
      return this.#remember(words, found);
    }
    const revision = /^revision (\d+) of (.+)$/.exec(words);
    if (revision !== null) {
      const record = await this.record(revision[2] ?? "");
      const found = (
        await this.#select(
          `SELECT ?revision WHERE { ?revision <${CASCADE}revisionOf> <${record}> ; <${PROV}generatedAtTime> ?at } ORDER BY ?at ?revision`,
        )
      )[Number(revision[1]) - 1]?.[0];
      if (found === undefined || found === "")
        throw new Error(`"${words}" names no revision`);
      return this.#remember(words, found);
    }
    const profile = /^the patient profile of (.+)$/.exec(words);
    if (profile !== null) {
      const record = await this.record(profile[1] ?? "");
      return this.#one(
        words,
        `SELECT DISTINCT ?profile WHERE {
          ?revision <${CASCADE}revisionOf> <${record}> ; <${CASCADE}version> ?version .
          ?version <${CASCADE}patient> ?profile .
          FILTER NOT EXISTS { ?profile a <${CASCADE}Subject> }
        }`,
        "profile",
      );
    }
    const document = /^the document (?:of (.+)|"([^"]+)")$/.exec(words);
    if (document?.[2] !== undefined)
      return this.#remember(
        words,
        await this.#document(`${this.#person.folder}/downloads/${document[2]}`),
      );
    if (document?.[1] !== undefined) {
      const record = await this.record(document[1]);
      return this.#one(
        words,
        `SELECT DISTINCT ?document WHERE {
          ?revision <${CASCADE}revisionOf> <${record}> ; <${PROV}wasDerivedFrom> ?document .
          FILTER NOT EXISTS { ?revision <${PROV}wasRevisionOf> ?earlier }
        }`,
        "document",
      );
    }
    const entry = /^the entry of (.+)$/.exec(words);
    if (entry !== null) {
      const record = await this.record(entry[1] ?? "");
      const held = await this.#entryOf?.(record);
      if (held === undefined)
        throw new Error(`"${words}" names no entry in the pod`);
      return this.#remember(words, held);
    }
    const judgment = /^the judgment "([^"]+)"$/.exec(words);
    if (judgment !== null) {
      const made = await this.#written(judgment[1] ?? "");
      return made === undefined
        ? this.judgment(`"${judgment[1] ?? ""}"`)
        : this.#remember(words, made);
    }
    const note = /^the note "([^"]+)"$/.exec(words);
    if (note !== null) return this.#note(words, note[1] ?? "");
    const reference = await this.reference(words);
    if (reference !== undefined) return reference;
    if (
      /^"[^"]+"$|^the matcher's /.test(words) ||
      this.#handles?.judgments?.[words] !== undefined
    )
      return this.judgment(words);
    return this.record(words);
  }
}
