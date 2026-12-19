/**
 * What a step does. `by` and `person` name a related person by the `foaf:name` their record's current version has, and
 * are absent for the subject.
 */
export type Happened =
  | { readonly kind: "creation" }
  | {
      readonly kind: "import";
      readonly export: string;
      readonly converted: string;
    }
  | { readonly kind: "connect"; readonly folder: string }
  | { readonly kind: "entry"; readonly file: string; readonly by?: string }
  | {
      /** A person's judgment, note or retraction, the file under `judgments/` or `annotations/`. */
      readonly kind: "judgment";
      readonly file: string;
      /** The related person who files it, by the name their record's current version has; the subject when absent. */
      readonly by?: string;
      /** The name each earlier step is performed under, by the name the story gives it, where the two differ. */
      readonly steps?: Readonly<Record<string, string>>;
    }
  | {
      /** A message of a conversation, the file under `messages/`, kept under the name its input gives it (A22). */
      readonly kind: "message";
      readonly file: string;
      /** The related person who keeps it, by the name their record's current version has; the subject when absent. */
      readonly by?: string;
    }
  | {
      readonly kind: "proposal";
      readonly file: string;
      /** What the person answers the door's question: yes, no, a dismissed question, or none before the door stops waiting. */
      readonly answer: ProposalAnswer;
      /** The related person who says it, by the name their record's current version has; the subject when absent. */
      readonly by?: string;
    }
  | {
      /** A JSON call an app makes to write, the body in `writes/<name>.json`, of the call the name's first word names. */
      readonly kind: "write";
      readonly file: string;
      readonly call: string;
      /** The related person on whose session it is made, by the name their record's current version has; the subject when absent. */
      readonly by?: string;
      /** Made on a session for no one, given so on purpose. */
      readonly nobody?: true;
    }
  | {
      /** An app's look at a download or a saved pull, `downloads/<name>`, asked for its patients (M2b): it writes nothing. */
      readonly kind: "look";
      readonly export: string;
    }
  | { readonly kind: "runs"; readonly person?: string }
  | { readonly kind: "reference"; readonly name: string }
  | { readonly kind: "matcher"; readonly takes?: string }
  | { readonly kind: "open"; readonly tables: string }
  | { readonly kind: "writer" }
  | {
      readonly kind: "sync";
      readonly from: number;
      /** A story's file `judgments/<name>.ttl` the sending writer's files hold, as a writer that went around its runtime leaves it. */
      readonly file?: string;
    };

/** What a person answers to the question a door asks them about a write a model proposes. */
export type ProposalAnswer = "yes" | "no" | "dismissed" | "unanswered";

/** A door's answer to what it can do: whether it can ask the person, which decides the tools it offers a model. */
export interface ToolsDoor {
  readonly canAsk: boolean;
}

export type StepKind = Happened["kind"];

export interface Step {
  readonly name: string;
  readonly when: string;
  readonly happened: Happened;
  /** The writer that takes the step, numbered from 0, the pod's first; absent for the first. */
  readonly writer?: number;
}

/** A pod's address and subject, and what happened to it, in order; every file a step names is under the story's folder. */
export interface Story {
  readonly address: string;
  readonly subject: string;
  readonly steps: readonly Step[];
}
