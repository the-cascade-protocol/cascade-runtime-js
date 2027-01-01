import type { AdaptersOf } from "./adapter.js";
import { folderBody, turtleCallId, type WriteCall } from "./audit.js";
import { CorePod, type CorePodOptions, type Performed } from "./core-pod.js";
import { StoryTime } from "./ids.js";
import type { Files } from "./files.js";
import type { Importer } from "./importer.js";
import type { Layout } from "./layout.js";
import { References } from "./references.js";
import { savedOutputAdapter, stemsOf } from "./saved-output-adapter.js";
import { judgmentsIn } from "./shown.js";
import { CASCADE, type StepFile } from "./step.js";
import { type Rows, type StoreFactory, Union } from "./store.js";
import { podFiles } from "./dataset.js";
import type { ProposalAnswer, Step, StepKind, Story } from "./story.js";
import { PROV } from "./words.js";

const FOAF = "http://xmlns.com/foaf/0.1/";

/** What the replay holds of the story when it performs one of its steps. */
interface StorySide {
  /** The story's own files, which its steps name relative to `folder`. */
  readonly source: Files;
  readonly folder: string;
  readonly vocabulary: Files;
  /** The import or entry session each step before this one made, by the step's name. */
  readonly activities: ReadonlyMap<string, string>;
  /** The time the pod's steps are performed at, which a performer begins at its step's. */
  readonly time: StoryTime;
  readonly newStore: StoreFactory;
  readonly layout: Layout;
  /** The pod of the writer so numbered, the first's 0. */
  readonly writer: (index: number) => CorePod;
  /** Who runs the pod at this step, by IRI: the subject, until a step says another does. */
  readonly runner: string;
  /** The app the replay's write calls are made through, by its package URL. */
  readonly app: string;
}

/** What a runtime performs of a model's proposal: the proposal as the story gives it, and what the person answers. */
export interface Proposal {
  readonly pod: CorePod;
  /** `proposals/<name>.ttl`: what the model proposes, saying nothing of who or when. */
  readonly file: StepFile;
  readonly answer: ProposalAnswer;
  /** The person who says yes, by the IRI that names them in the pod: whoever runs it. */
  readonly person: string;
  /** The pod's subject, by IRI. */
  readonly subject: string;
  /** The pod's address and layout. */
  readonly address: string;
  readonly layout: Layout;
  /** The step's time, and the names it mints. */
  readonly time: StoryTime;
  readonly newStore: StoreFactory;
  /** The app the write is made through, by its package URL, on a session for `person`. */
  readonly app: string;
}

/**
 * Has the runtime's tool at ask propose the write the story gives, through a door that asks the person once and is
 * answered as the story says, and performs what comes of it: on a yes, the write at the step's time; else nothing.
 * @throws Error when the door asks other than once for the proposal, or writes without a yes.
 */
export type Proposer = (proposal: Proposal) => Promise<Performed>;

/** What a runtime performs of a JSON write the story gives: the call, its body, and whose session it is made on. */
export interface Writing {
  readonly pod: CorePod;
  /** `writes/<name>.json`: the body, one JSON object. */
  readonly file: StepFile;
  /** The call, `enter`, `judge`, `annotate` or `retract`. */
  readonly call: string;
  /** The requesting person of the session, by IRI, or null for a session for no one. */
  readonly person: string | null;
  readonly subject: string;
  readonly address: string;
  readonly layout: Layout;
  readonly time: StoryTime;
  readonly newStore: StoreFactory;
  /** The app the call is made through, by its package URL. */
  readonly app: string;
}

/**
 * Makes the JSON call the story gives, on a session for the person, at the step's time, over the pod's files as they
 * stand, and answers what the call answered.
 */
export type Writer = (writing: Writing) => Promise<Performed>;

/** What a runtime looks at of a download or a pull the story gives, asked for its patients (`look`, M2b). */
export interface Looking {
  readonly pod: CorePod;
  /** The story's files, and the path of the download or the pull's folder among them. */
  readonly files: Files;
  readonly path: string;
  readonly importers: readonly Importer[];
  readonly address: string;
  readonly layout: Layout;
}

/**
 * Makes the `look` call with `patients` true on the download or the pull, over the pod as it stands, and answers what
 * the call answered as `answered.answer.sources`. It writes nothing.
 */
export type Looker = (looking: Looking) => Promise<Performed>;

/** Performs a story's step by turning it into its inputs and calling the pod's step of its kind. */
type Perform = (
  pod: CorePod,
  step: Step,
  story: StorySide,
) => Promise<Performed>;

export type Performers = Partial<Record<StepKind, Perform>>;

/** The path of a file a step names, within the story's own files. */
function inStory(folder: string, path: string): string {
  return folder === "" ? path : `${folder}/${path}`;
}

/**
 * Whether the story saves converted output in `converted`, an import step's own folder under `bridge/`. A step whose
 * folder holds any reads it; a step whose folder holds none has its download converted.
 */
async function savesConvertedOutput(
  source: Pick<Files, "list">,
  converted: string,
): Promise<boolean> {
  return (await source.list(`${converted}/`)).length > 0;
}

/** The pod's step given a file the step names, named in messages by its path in the story; refused when the story has no such file. */
async function withStoryFile(
  pod: CorePod,
  story: StorySide,
  path: string,
  perform: (file: StepFile) => Promise<Performed>,
  writes?: "enter" | "judge",
): Promise<Performed> {
  const at = inStory(story.folder, path);
  const bytes = await story.source.read(at);
  if (bytes !== undefined)
    return perform({ bytes, base: story.source.iri + at, name: path });
  const why = `${story.source.iri}${at} does not exist`;
  return writes === undefined
    ? pod.refuse(why)
    : pod.refuseCall(
        why,
        await storyCall(story, writes, {
          bytes: new Uint8Array(),
          base: story.source.iri + at,
          name: path,
        }),
      );
}

/** The import or the connect of the story's folder or file at `at`, made by whoever runs the pod through the replay's app with no id (U1). */
async function bringingCall(
  story: StorySide,
  action: "import" | "connect",
  at: string,
): Promise<WriteCall> {
  return {
    requestingPerson: story.runner,
    app: story.app,
    action,
    callId: undefined,
    body: await folderBody(story.source, at),
  };
}

/** The write call a story's file is, made by whoever runs the pod through the replay's app (U1). */
async function storyCall(
  story: StorySide,
  action: "enter" | "judge",
  file: StepFile,
): Promise<WriteCall> {
  return {
    requestingPerson: story.runner,
    app: story.app,
    action,
    callId: await turtleCallId(action, file.bytes, file.base, story.newStore),
    body: file.bytes,
  };
}

const SETTING = /<urn:cascade:revision-setting:([^>]+)>/g;
const SETTING_IN_JSON = /(?<=")urn:cascade:revision-setting:([^"]+)(?=")/g;

/**
 * A judgment's Turtle with each <urn:cascade:revision-setting:{version}> made the one revision that sets the version: a
 * revision's name depends on its run, so a story cannot write it. A JSON body names one as the string
 * "urn:cascade:revision-setting:{version}", and has it made the revision's full name. A version no revision sets, or
 * several do, is the story's mistake, and throws.
 */
async function revisionsNamed(
  story: Pick<StorySide, "layout" | "newStore">,
  pod: CorePod,
  bytes: Uint8Array,
  json = false,
): Promise<Uint8Array> {
  const pattern = json ? SETTING_IN_JSON : SETTING;
  const text = new TextDecoder().decode(bytes);
  const named = new Map<string, string>();
  for (const [placeholder, version = ""] of text.matchAll(pattern)) {
    if (named.has(placeholder)) continue;
    const { rows } = await selectedOver(
      story,
      pod,
      `SELECT DISTINCT ?revision WHERE { ?revision <https://ns.cascadeprotocol.org/cascade#version> <${version}> }`,
    );
    const [only] = rows;
    const revision = only?.get("revision")?.value;
    if (rows.length !== 1 || revision === undefined)
      throw new Error(
        `the ${json ? "write body" : "judgment's Turtle"} names the revision setting ${version}, which ${rows.length} revisions set, not one`,
      );
    named.set(placeholder, json ? revision : `<${revision}>`);
  }
  return new TextEncoder().encode(
    text.replace(
      pattern,
      (placeholder) => named.get(placeholder) ?? placeholder,
    ),
  );
}

/**
 * The query's rows over every file of the writer's pod: a story names what it judges by what the pod holds, so it reads
 * the pod whole, as no app does.
 */
async function selectedOver(
  {
    layout,
    newStore,
  }: { readonly layout: Layout; readonly newStore: StoreFactory },
  pod: CorePod,
  query: string,
): Promise<Rows> {
  const union = new Union(newStore());
  try {
    await podFiles(pod.files, layout, pod.files.iri, union);
    return await union.select(query);
  } finally {
    union.store.free?.();
  }
}

const ACT_OF_STEP = /<urn:cascade:act-of-step:([^>]+)>/g;

/**
 * A judgment's Turtle with each <urn:cascade:act-of-step:{step}> made the act the step so named performed: an act's name
 * is random, so a story cannot write it. A step that performed no act, or none before this one, is the story's mistake,
 * and throws.
 */
function actsNamed(
  story: StorySide,
  bytes: Uint8Array,
  steps: Readonly<Record<string, string>> = {},
): Uint8Array {
  return new TextEncoder().encode(
    new TextDecoder()
      .decode(bytes)
      .replace(ACT_OF_STEP, (_placeholder, step: string) => {
        const act = story.activities.get(steps[step] ?? step);
        if (act === undefined)
          throw new Error(
            `the judgment names the act of the step ${step}, which performed none before it`,
          );
        return `<${act}>`;
      }),
  );
}

/** The step happened when the story says. */
function begun(story: StorySide, step: Step): void {
  story.time.begin(step.when);
}

/**
 * `adapters` as they are, the graph of each conversion of a document the adapter accepts also written to `kept` under the
 * stem of the document, in `at`.
 */
function recording(
  adapters: AdaptersOf,
  kept: Files,
  at: string,
  stems: ReadonlyMap<string, string>,
): AdaptersOf {
  return (mediaType) =>
    adapters(mediaType).map((adapter) => ({
      accepts: (document) => adapter.accepts(document),
      free: () => adapter.free(),
      convert: async (document, options) => {
        const conversion = await adapter.convert(document, options);
        const stem = stems.get(document.iri);
        if (stem === undefined)
          throw new Error(
            `the document ${document.iri} is named by no file of the export, so its conversion has no stem to be kept under`,
          );
        await kept.write(`${at}/${stem}/graph.ttl`, conversion.graph);
        return conversion;
      },
    }));
}

/**
 * An import: its export's or its download's documents, of any media type, converted by the output the story saved
 * in the step's folder, or, where it saved none, by the `adapters` given. Those conversions' graphs are also written to `kept`,
 * where the story would save them.
 */
export function importing(
  adapters?: () => Promise<AdaptersOf>,
  kept?: Files,
): Perform {
  return async (pod, step, story) => {
    const { happened } = step;
    if (happened.kind !== "import") throw new Error("the step is no import");
    const folder = inStory(story.folder, happened.export);
    const converted = inStory(story.folder, happened.converted);
    const call = await bringingCall(story, "import", folder);
    if (
      adapters !== undefined &&
      !(await savesConvertedOutput(story.source, converted))
    ) {
      const stems =
        kept === undefined ? undefined : await stemsOf(story.source, folder);
      begun(story, step);
      return pod.import(
        story.source,
        folder,
        async () => {
          const loaded = await adapters();
          return kept === undefined || stems === undefined
            ? loaded
            : recording(loaded, kept, converted, stems);
        },
        undefined,
        undefined,
        call,
      );
    }
    const adapter = await savedOutputAdapter(story.source, {
      export: folder,
      converted,
    });
    try {
      begun(story, step);
      return await pod.import(
        story.source,
        folder,
        async () => () => [adapter],
        undefined,
        undefined,
        call,
      );
    } finally {
      await adapter.free();
    }
  };
}

export const PERFORMERS: Performers = {
  creation: (pod, step, story) => {
    begun(story, step);
    return pod.create();
  },
  import: importing(),
  connect: async (pod, step, story) => {
    const { happened } = step;
    if (happened.kind !== "connect") throw new Error("the step is no connect");
    const folder = inStory(story.folder, happened.folder);
    const call = await bringingCall(story, "connect", folder);
    begun(story, step);
    return pod.connect(story.source, folder, call);
  },
  entry: async (pod, step, story) => {
    const { happened } = step;
    if (happened.kind !== "entry") throw new Error("the step is no entry");
    begun(story, step);
    return withStoryFile(
      pod,
      story,
      happened.file,
      async (entry) =>
        pod.enter(entry, story.runner, await storyCall(story, "enter", entry)),
      "enter",
    );
  },
  judgment: async (pod, step, story) => {
    const { happened } = step;
    if (happened.kind !== "judgment")
      throw new Error("the step is no judgment");
    begun(story, step);
    return withStoryFile(
      pod,
      story,
      happened.file,
      async (judgment) => {
        const named = {
          ...judgment,
          bytes: await revisionsNamed(
            story,
            pod,
            actsNamed(story, judgment.bytes, happened.steps),
          ),
        };
        // N16 is the pod's own (core.judge); a story differs from an app only in keeping the times and prov:used it states.
        return pod.judge(
          named,
          story.runner,
          await storyCall(story, "judge", judgment),
        );
      },
      "judge",
    );
  },
  message: (pod, step, story) => {
    const { happened } = step;
    if (happened.kind !== "message") throw new Error("the step is no message");
    begun(story, step);
    return withStoryFile(pod, story, happened.file, (message) =>
      pod.keep(message),
    );
  },
  reference: (pod, step, story) => {
    const { happened } = step;
    if (happened.kind !== "reference")
      throw new Error("the step is no reference");
    begun(story, step);
    return pod.reference(happened.name);
  },
  matcher: (pod, step, story) => {
    const { happened } = step;
    if (happened.kind !== "matcher")
      throw new Error("the step is no matcher run");
    begun(story, step);
    if (happened.takes === undefined) return pod.match();
    const activity = story.activities.get(happened.takes);
    // A step that made no import or entry session began no records, so there are none to take.
    return activity === undefined
      ? Promise.resolve({ wrote: [] })
      : pod.match(activity);
  },
  sync: async (pod, step, story) => {
    const { happened } = step;
    if (happened.kind !== "sync") throw new Error("the step is no sync");
    begun(story, step);
    const sender = story.writer(happened.from).files;
    if (happened.file === undefined) return pod.receive(sender);
    const at = inStory(story.folder, happened.file);
    const bytes = await story.source.read(at);
    if (bytes === undefined)
      return pod.refuse(`${story.source.iri}${at} does not exist`);
    const triples = await story.newStore().parse(bytes, story.source.iri + at);
    const retraction = triples.find(
      ([, p]) => p.value === `${PROV}invalidated`,
    );
    // A document replaces another too; only a judgment's replaces one.
    const judgments = judgmentsIn(triples);
    const judgment = triples.find(
      ([s, p]) =>
        p.value === "http://purl.org/dc/terms/replaces" &&
        judgments.has(s.value),
    );
    const subject = (retraction ?? judgment)?.[0].value;
    if (subject === undefined)
      throw new Error(`${at} replaces or retracts nothing`);
    const put = (
      retraction === undefined
        ? story.layout.place(`${CASCADE}Judgment`)
        : story.layout.place(`${PROV}Activity`, [`${PROV}invalidated`])
    ).path(subject);
    return pod.receive({
      list: async (prefix) => [...(await sender.list(prefix)), put],
      read: async (path) => (path === put ? bytes : sender.read(path)),
    });
  },
  open: async (pod, step, story) => {
    const { happened } = step;
    if (happened.kind !== "open") throw new Error("the step is no open");
    begun(story, step);
    return withStoryFile(
      pod,
      story,
      `${happened.tables}references.ttl`,
      async () =>
        pod.open(
          await References.of(
            story.source,
            inStory(story.folder, happened.tables),
            story.newStore,
            story.vocabulary,
          ),
        ),
    );
  },
};

export interface ReplayedStep extends Performed {
  readonly step: Step;
}

/** A story replayed into a pod, as far as the runtime can perform its steps. */
export interface Replayed {
  /** The runtime that performed its acts (N7). */
  readonly runtime: string;
  readonly story: Story;
  /** What a pod's manifest takes as its title: the name the source's crate gives the story's folder, or else the folder's own. */
  readonly title: string;
  readonly layout: Layout;
  readonly pod: Files;
  readonly steps: readonly ReplayedStep[];
  /** The step the replay stopped at, and why, when it could not perform it. */
  readonly stopped?: { readonly step: Step; readonly why: string };
}

/** What the replay calls around each step it performs, awaited in order: the story's steps, as the replay performs them. */
export interface StepHooks {
  /** Called before the step is performed. */
  readonly beforeStep?: (step: Step) => Promise<void>;
  /** Called after the step is performed, with what it wrote or why it was refused; not for a step the replay stopped at. */
  readonly afterStep?: (step: Step, result: ReplayedStep) => Promise<void>;
}

export interface ReplayOptions extends StepHooks {
  /** The pod's address and subject, and the steps to replay, in order. */
  readonly story: Story;
  readonly source: Files;
  /** The vocabulary, whose queries the matcher runs. */
  readonly vocabulary: Files;
  /** The folder within `source` the steps name their files under, without a trailing slash. */
  readonly folder: string;
  /** What a pod's manifest takes as its title. */
  readonly title: string;
  /** An empty pod at the story's address: a story is replayed from the pod's creation. */
  readonly pod: Files;
  readonly layout: Layout;
  readonly newStore: StoreFactory;
  readonly importers?: readonly Importer[];
  readonly performers?: Performers;
  /** What performs a model's proposal, if the runtime has a tool a model proposes a write through. */
  readonly proposer?: Proposer;
  /** What makes a JSON write, if the runtime has the calls. */
  readonly writer?: Writer;
  /** What makes a look for patients, if the runtime has the call. */
  readonly looker?: Looker;
  /** The runtime performing its acts, as N7 names it. */
  readonly runtime: string;
  /** The app the story's write calls are made through, by its package URL (U1): the runtime's own package. */
  readonly app: string;
  /** A store kept beside each writer's pod, made over its files, which the matcher runs over (`CorePodOptions.keptStore`). */
  readonly keptStore: CorePodOptions["keptStore"];
  /** The tables the pod is given, instead of the story's own `references/`. */
  readonly references?: () => Promise<References>;
  /**
   * Whether the first writer's pod then has the matcher runs its story leaves it owed (M1), as an app's open would make
   * them: no step of the story, and none of the steps returned.
   */
  readonly settled?: boolean;
}

/** The name the source's crate gives the folder, or else the folder's own. */
export async function titleOf(source: Files, folder: string): Promise<string> {
  const bytes = await source.read("ro-crate-metadata.json");
  if (bytes !== undefined) {
    const crate = JSON.parse(new TextDecoder().decode(bytes)) as {
      "@graph"?: readonly { "@id"?: unknown; name?: unknown }[];
    };
    const name = crate["@graph"]?.find(
      (entity) => entity["@id"] === `${folder}/`,
    )?.name;
    if (typeof name === "string" && name !== "") return name;
  }
  return (
    (folder || new URL(source.iri).pathname)
      .replace(/\/$/, "")
      .split("/")
      .at(-1) ?? ""
  );
}

/** Where a fork of a replay stands. */
interface Standing {
  /** The pod of each writer, the first's first. */
  readonly pods: readonly CorePod[];
  readonly time: StoryTime;
  readonly steps: readonly ReplayedStep[];
  readonly stopped: Replayed["stopped"];
}

/** A story being replayed step by step, which can be forked to replay two ways from where it stands. */
export class Replay {
  readonly #options: ReplayOptions;
  readonly #pods: CorePod[];
  readonly #time: StoryTime;
  readonly #steps: ReplayedStep[];
  readonly #activities: Map<string, string>;
  #stopped: Replayed["stopped"];

  constructor(options: ReplayOptions, standing?: Standing) {
    this.#options = options;
    this.#time = standing?.time ?? new StoryTime();
    this.#pods = standing === undefined ? [] : [...standing.pods];
    this.#pods[0] ??= new CorePod({
      pod: options.pod,
      address: options.story.address,
      subject: options.story.subject,
      title: options.title,
      vocabulary: options.vocabulary,
      layout: options.layout,
      newStore: options.newStore,
      time: this.#time,
      importers: options.importers ?? [],
      runtime: options.runtime,
      keptStore: options.keptStore,
      references:
        options.references ??
        (() =>
          References.of(
            options.source,
            inStory(options.folder, "references/"),
            options.newStore,
            options.vocabulary,
          )),
    });
    const steps = standing?.steps ?? [];
    this.#steps = [...steps];
    this.#activities = new Map(
      steps.flatMap(({ step, activity }) =>
        activity === undefined ? [] : [[step.name, activity] as const],
      ),
    );
    this.#stopped = standing?.stopped;
  }

  /** A model's proposal, performed by the runtime's `proposer`, which the story's steps are not given but the replay's options are. */
  readonly #proposal: Perform = (pod, step, story) => {
    const { happened } = step;
    if (happened.kind !== "proposal")
      throw new Error("the step is no proposal");
    const { proposer, story: told, layout } = this.#options;
    if (proposer === undefined)
      throw new Error(
        "this runtime has no tool at ask that a model proposes a write through",
      );
    story.time.begin(step.when);
    return withStoryFile(pod, story, happened.file, (file) =>
      proposer({
        pod,
        file,
        answer: happened.answer,
        person: story.runner,
        subject: told.subject,
        address: told.address,
        layout,
        time: story.time,
        newStore: story.newStore,
        app: story.app,
      }),
    );
  };

  /** A JSON write, made by the runtime's `writer` on the file the story gives. */
  readonly #write: Perform = (pod, step, story) => {
    const { happened } = step;
    if (happened.kind !== "write") throw new Error("the step is no write");
    const { writer, story: told, layout } = this.#options;
    if (writer === undefined)
      throw new Error("this runtime has no JSON write calls");
    story.time.begin(step.when);
    return withStoryFile(pod, story, happened.file, async (file) =>
      writer({
        pod,
        file: {
          ...file,
          bytes: await revisionsNamed(story, pod, file.bytes, true),
        },
        call: happened.call,
        person: happened.nobody === true ? null : story.runner,
        subject: told.subject,
        address: told.address,
        layout,
        time: story.time,
        newStore: story.newStore,
        app: story.app,
      }),
    );
  };

  /** A look for patients, made by the runtime's `looker` on the download or the pull the story gives. */
  readonly #look: Perform = (pod, step, story) => {
    const { happened } = step;
    if (happened.kind !== "look") throw new Error("the step is no look");
    const { looker, story: told, layout, importers = [] } = this.#options;
    if (looker === undefined) throw new Error("this runtime has no look call");
    return looker({
      pod,
      files: story.source,
      path: inStory(story.folder, happened.export),
      importers,
      address: told.address,
      layout,
    });
  };

  /** The step the replay stopped at, and why, once it could not perform one. */
  get stopped(): Replayed["stopped"] {
    return this.#stopped;
  }

  /** Performs the step, unless the replay stopped at one it could not perform. */
  async perform(step: Step): Promise<void> {
    if (this.#stopped !== undefined) return;
    const options = this.#options;
    const writer = step.writer ?? 0;
    if (step.happened.kind === "writer") {
      this.#pods[writer] = await (this.#pods[0] as CorePod).newWriter();
      this.#record(step, { wrote: [] });
      return;
    }
    const pod = this.#pods[writer];
    if (pod === undefined) throw new Error(`the pod has no writer ${writer}`);
    const { happened } = step;
    const perform =
      (options.performers ?? PERFORMERS)[happened.kind] ??
      (happened.kind === "proposal"
        ? this.#proposal
        : happened.kind === "write"
          ? this.#write
          : happened.kind === "look"
            ? this.#look
            : undefined);
    if (perform === undefined && happened.kind !== "runs") {
      this.#stopped = {
        step,
        why: `this runtime cannot yet perform a step of kind ${happened.kind}`,
      };
      return;
    }
    let performed: Performed;
    try {
      if (happened.kind === "runs") {
        await this.#personNamed(pod, happened.person);
        this.#record(step, { wrote: [] });
        return;
      }
      let runner = this.#options.story.subject;
      if (
        happened.kind === "entry" ||
        happened.kind === "judgment" ||
        happened.kind === "message" ||
        happened.kind === "proposal" ||
        (happened.kind === "write" && happened.nobody !== true)
      ) {
        runner = await this.#runner(pod, writer);
        const by = await this.#personNamed(pod, happened.by);
        if (by !== runner)
          throw new Error(
            `${happened.by ?? "the subject"} does not run the pod: ${runner} does`,
          );
      }
      performed = await perform!(pod, step, {
        runner,
        app: options.app,
        source: options.source,
        folder: options.folder,
        vocabulary: options.vocabulary,
        activities: this.#activities,
        time: this.#time,
        newStore: options.newStore,
        layout: options.layout,
        writer: (index) => {
          const found = this.#pods[index];
          if (found === undefined)
            throw new Error(`the pod has no writer ${index}`);
          return found;
        },
      });
    } catch (error) {
      this.#stopped = {
        step,
        why: error instanceof Error ? error.message : String(error),
      };
      return;
    }
    this.#record(step, performed);
  }

  /** Who runs the pod of the writer so numbered, by IRI: whom the last step saying so named, else the subject. */
  async #runner(pod: CorePod, writer: number): Promise<string> {
    const runs = this.#steps.findLast(
      ({ step }) =>
        (step.writer ?? 0) === writer && step.happened.kind === "runs",
    )?.step.happened;
    return this.#personNamed(
      pod,
      runs?.kind === "runs" ? runs.person : undefined,
    );
  }

  /** The subject when no name is given, else the related person whose record's current version has the name. */
  async #personNamed(pod: CorePod, name: string | undefined): Promise<string> {
    if (name === undefined) return this.#options.story.subject;
    const { rows } = await selectedOver(
      this.#options,
      pod,
      `SELECT DISTINCT ?person ?version WHERE { ?person a <${CASCADE}RelatedPerson> . ?version <${PROV}specializationOf> ?person ; <${FOAF}name> ${JSON.stringify(name)} }`,
    );
    const named = rows.map((row) => [
      row.get("person")?.value ?? "",
      row.get("version")?.value ?? "",
    ]);
    const current = await pod.currentOf(named.map(([person]) => person!));
    const people = [
      ...new Set(
        named.flatMap(([person, version]) =>
          current.get(person!) === version ? [person!] : [],
        ),
      ),
    ];
    const [person] = people;
    if (people.length !== 1 || person === undefined)
      throw new Error(
        `the pod holds ${people.length === 0 ? "no" : String(people.length)} related person${people.length === 1 ? "" : "s"} named ${name}`,
      );
    return person;
  }

  #record(step: Step, performed: Performed): void {
    if (performed.activity !== undefined)
      this.#activities.set(step.name, performed.activity);
    this.#steps.push({ step, ...performed });
  }

  /** The step as recorded, when the last step performed is this one. */
  recorded(step: Step): ReplayedStep | undefined {
    const last = this.#steps.at(-1);
    return last?.step === step ? last : undefined;
  }

  /** A replay that stands where this one does, over a copy of each writer's pod. */
  async fork(): Promise<Replay> {
    const time = new StoryTime();
    const pods: CorePod[] = [];
    for (const pod of this.#pods) pods.push(await pod.fork(time));
    return new Replay(this.#options, {
      pods,
      time,
      steps: this.#steps,
      stopped: this.#stopped,
    });
  }

  /** Makes the matcher runs the first writer's pod is owed, at the time of the last step. */
  async settle(): Promise<void> {
    if (this.#stopped === undefined && this.#steps.length > 0)
      await (this.#pods[0] as CorePod).matchTheOwed();
  }

  /** The replay as it stands. Every file a step wrote stays as it was written, so a later step never changes it. */
  replayed(): Replayed {
    return {
      story: {
        ...this.#options.story,
        steps: this.#steps.map(({ step }) => step),
      },
      title: this.#options.title,
      layout: this.#options.layout,
      runtime: this.#options.runtime,
      pod: (this.#pods[this.#steps.at(-1)?.step.writer ?? 0] as CorePod).files,
      steps: [...this.#steps],
      ...(this.#stopped === undefined ? {} : { stopped: this.#stopped }),
    };
  }
}

/** A hook's call, which throws naming the step and the hook if the hook does. */
async function hooked(
  hook: "beforeStep" | "afterStep",
  step: Step,
  call: () => Promise<void>,
): Promise<void> {
  try {
    await call();
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw new Error(`at step ${step.name}, the ${hook} hook threw: ${why}`, {
      cause: error,
    });
  }
}

/**
 * The story's steps performed in order. With `beforeStep` or `afterStep`, each is awaited around every step the replay
 * performs, and a hook that throws stops the replay with the step named, the pod as it stands.
 */
export async function replay(options: ReplayOptions): Promise<Replayed> {
  const replaying = new Replay(options);
  const { beforeStep, afterStep } = options;
  for (const step of options.story.steps) {
    if (beforeStep === undefined && afterStep === undefined) {
      await replaying.perform(step);
      continue;
    }
    if (replaying.stopped !== undefined) break;
    if (beforeStep !== undefined)
      await hooked("beforeStep", step, () => beforeStep(step));
    await replaying.perform(step);
    const result = replaying.recorded(step);
    if (afterStep !== undefined && result !== undefined)
      await hooked("afterStep", step, () => afterStep(step, result));
  }
  if (options.settled === true) await replaying.settle();
  return replaying.replayed();
}
