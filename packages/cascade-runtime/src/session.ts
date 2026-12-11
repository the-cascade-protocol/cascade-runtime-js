// Who a pod's writes are made for, given once and carried by every write (#1279): nothing defaults, and nothing is
// authenticated.
import { Refusal } from "@cascade-runtime/runtime";

/**
 * A session on a pod, which every write is made on: the person the writes are for, the pod's subject or a related person
 * it holds, by IRI, or null for no one, given so on purpose; and the app making them, by its package URL. It never
 * changes: another person making requests is a new session.
 */
export interface Session {
  readonly requestingPerson: string | null;
  readonly app: string;
}

/** The person: reference id of a thing named by a `urn:uuid:`, its first 12 hex characters; none for any other name. */
function referenceId(name: string): string | undefined {
  const uuid =
    /^urn:uuid:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(
      name,
    )?.[1];
  return uuid?.replaceAll("-", "").toLowerCase().slice(0, 12);
}

/**
 * The person `requestingPerson` names among `people`, the pod's subject and the related persons it holds: an IRI one of
 * them is, or a `person:` reference to exactly one; or null, given so on purpose.
 *
 * @throws Refusal for a pod opened with no app, for a requesting person left out, empty or no string, and for one that
 * names no person of `people`, or more than one.
 */
export function requestingPersonOf(
  given: { readonly requestingPerson?: unknown },
  people: readonly string[],
  app: string | undefined,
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
  const reference = /^person:([0-9a-f]{12})$/.exec(person)?.[1];
  const named = person.startsWith("person:")
    ? people.filter(
        (one) => reference !== undefined && referenceId(one) === reference,
      )
    : people.filter((one) => one === person);
  const [one] = named;
  if (named.length !== 1 || one === undefined)
    throw new Refusal(
      named.length > 1
        ? `${person} names ${named.length} people the pod holds, so it names none`
        : `${person} names no person the pod holds: a session is for its subject or a related person it holds`,
    );
  return one;
}
