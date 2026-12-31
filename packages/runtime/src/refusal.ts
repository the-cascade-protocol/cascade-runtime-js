/** A step the rules refuse: it writes no file of the person's, and the replay goes on. */
export class Refusal extends Error {
  override readonly name = "Refusal";
}

/**
 * A path the pod keeps a file at holds something that is no file, such as a folder, or a file that is listed and reads as
 * none. An app tells it by `code`, which stays as it is whatever the message says.
 */
export class UnreadablePath extends Refusal {
  readonly code = "unreadable-path";
}
