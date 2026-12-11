// Who a pod's writes are made for, given once and carried by every write (#1279): nothing defaults, and nothing is
// authenticated.
import { Refusal } from "@cascade-runtime/runtime";
import type { SessionWrites } from "./writes.js";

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
