import type { UnlockRefusal, UnopenedOutcome } from "./encryption.js";

type Hyphenated<Words extends string> =
  Words extends `${infer One} ${infer Rest}`
    ? `${One}-${Hyphenated<Rest>}`
    : Words;

/** Every `code` a refusal can have: why a pod did not open, or why a change to its unlock methods was not made or not confirmed. */
export type RefusalCode =
  Hyphenated<UnopenedOutcome> | UnlockRefusal | "unconfirmed";

/**
 * What a failure says of itself that a person can share, so that the case can be made again without their data. It never
 * holds a path, a secret, a header's bytes, its salts or wrapped keys, or a word a person chose, such as a label or a
 * computer's name.
 */
export interface Diagnostics {
  /** Random, for this one failure. */
  readonly id: string;
  /** The error's own `code`. */
  readonly code: RefusalCode;
  /** The call that failed, and the step it stopped at. */
  readonly call: string;
  readonly step: string;
  /** The runtime, as every act it performs names it. */
  readonly runtime: string;
  /** The operating system, its release and processor, and Node's version. */
  readonly system: string;
  /** The kind of file system the pod is on: its name, or the number the system gives it; null when it gives none. */
  readonly fileSystem: string | null;
  /** The sync service whose folder the pod looks to be in, by its path; null for none seen. */
  readonly synced: string | null;
  /** What the system called the failure, such as `EACCES`. */
  readonly systemCode?: string;
  /** What more the call knows: of the header, a lock. Short hashes, counts and kinds alone. */
  readonly [more: string]: unknown;
}

interface RefusalOptions extends ErrorOptions {
  readonly code?: RefusalCode;
}

/** A step the rules refuse: it writes no file of the person's, and the replay goes on. */
export class Refusal extends Error {
  override readonly name = "Refusal";
  /** What an app tells the refusal by, where it has one: it stays as it is whatever the message says. */
  declare readonly code?: RefusalCode;
  /** Set where the failure leaves the package, by the calls that give it. */
  declare readonly diagnostics?: Diagnostics;

  constructor(message?: string, options: RefusalOptions = {}) {
    const { code, ...rest } = options;
    super(message, rest);
    if (code !== undefined) this.code = code;
  }
}

/**
 * A path the pod keeps a file at holds something that is no file, such as a folder, or a file that is listed and reads as
 * none. An app tells it by `code`, which stays as it is whatever the message says.
 */
export class UnreadablePath extends Refusal {
  constructor(message: string) {
    super(message, { code: "unreadable-path" });
  }
}
