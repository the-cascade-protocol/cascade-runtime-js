// Who a pod's writes are made for, given once and carried by every write (#1279): nothing defaults, and nothing is
// authenticated.
import {
  type Exported,
  type ImportProgress,
  Refusal,
} from "@cascade-runtime/runtime";
import type {
  ConnectAnswer,
  ConnectBody,
  ImportAnswer,
  ImportBody,
} from "./api.generated.js";
import type { SessionWrites } from "./writes.js";

/**
 * What `session.import` takes beside the files, as `api/import.schema.json` says, and two keys JSON cannot carry: a
 * function of the profiles the import names, which returns those the person confirmed, and `onProgress`.
 */
export type SessionImportOptions = Omit<
  ImportBody,
  "files" | "claimProfiles"
> & {
  /**
   * The profiles the person confirmed are theirs: the import files an About for the owner for each one that a version
   * it wrote names, when no counting About or counting NotAbout answers it. An export the pod already holds wrote no
   * version, so a re-import claims nothing, whatever the list: claim a profile found through
   * `profile/What needs review` with a session's `judge` About. An import claims no profile by itself.
   *
   * A function takes the profiles the import's versions name, each once, in a frozen list, and returns the list: an app
   * that learns them only from the import imports and claims in this one call. It is called once, after the documents
   * are converted and filed and before the claims, and not at all for an import that is refused. What it returns that
   * the import does not name is ignored, as a list's is, and a result that is no list of IRIs throws a `TypeError`,
   * with the import filed and no claim. It is not awaited: the profiles are in hand. An About filed later, once the
   * person is asked, is a session's `judge` with `verdict: "about"`, which files the judgment `ownerAbout` writes.
   */
  readonly claimProfiles?:
    readonly string[] | ((named: readonly string[]) => readonly string[]);
  /** Told as each part of the import begins, with what is done so far; the import goes on once what it returns settles. */
  readonly onProgress?: (progress: ImportProgress) => void | Promise<void>;
};

/**
 * A session on a pod, which every write is made on: the person the writes are for, the pod's subject or a related person
 * it holds, by IRI, or null for no one, given so on purpose; and the app making them, by its package URL. It never
 * changes: another person making requests is a new session. `write` is its JSON calls, each a body as the vocabulary's
 * runtime/writes.feature gives it.
 */
export interface Session {
  readonly requestingPerson: string | null;
  readonly app: string;
  readonly write: SessionWrites;
  /**
   * Brings in an export, a download or a pull (runtime/arrivals.feature), as `api/import.schema.json` says: the files
   * the person picked or the app fetched, each by its path, the export's own name first, or in Node the path of the
   * folder or file. It leaves one audit record (U1), done or refused, naming the import and each document it kept, and
   * whose body digest is over each file's digest; its matcher run is the pod's own act. A call the pod cannot take
   * writes nothing but that record and answers why, `{ written: false, refused }`, or `invalid` for a profile's
   * reference that names none.
   */
  import(
    files: Exported | string,
    options?: SessionImportOptions,
  ): Promise<ImportAnswer>;
  /**
   * Records a sign-in to a FHIR server from the one folder the app saved it as (`connectFiles`), as
   * `api/connect.schema.json` says: its act and a version of the server's record (A16), the matcher run taking the
   * server, on unless `match` is false, and one audit record naming the connect, done or refused.
   */
  connect(
    files: Exported,
    options?: Omit<ConnectBody, "files">,
  ): Promise<ConnectAnswer>;
}

/**
 * The person `requestingPerson` names among `people`, the pod's subject and the related persons it holds: an IRI one of
 * them is, or a `person:` reference that `refer` resolves to one; or null, given so on purpose.
 *
 * @throws Refusal for a pod opened with no app, for a requesting person left out, empty or no string, and for one that
 * names no person of `people`, a reference two people share among them (R6).
 */
export function requestingPersonOf(
  given: { readonly requestingPerson?: unknown },
  people: readonly string[],
  app: string | undefined,
  refer: (reference: string) => string | undefined,
): string | null {
  if (app === undefined)
    throw new Refusal(
      "a pod opened with no app writes nothing: open it with openPod(place, { app }), the app being its package.json's name and version",
    );
  if (!("requestingPerson" in given) || given.requestingPerson === undefined)
    throw new Refusal(
      "a session names its requesting person, or null for no one, given so on purpose: none is taken by default",
    );
  const { requestingPerson: person } = given;
  if (person === null) return null;
  if (typeof person !== "string" || person === "")
    throw new Refusal(
      `a session's requesting person is a person: reference or a person's IRI, or null, not ${JSON.stringify(person) ?? String(person)}`,
    );
  const named = person.startsWith("person:") ? refer(person) : person;
  if (named === undefined || !people.includes(named))
    throw new Refusal(
      `${person} names no person the pod holds: a session is for its subject or a related person it holds`,
    );
  return named;
}
