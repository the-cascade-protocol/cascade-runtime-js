import { type Done, openPod, type Pod, type Session } from "cascade-runtime";
import { enterTurtle, judgeTurtle } from "../src/turtle-writes.js";

/** The app the tests' writes are made through, as a package.json names it. */
export const APP = { name: "cascade-runtime-tests", version: "0.0.0" };

/** A session for the pod's subject, which a test's writes are made on: the pod must be opened with `APP`. */
export function subjectSession(pod: Pod): Promise<Session> {
  return pod.session({ requestingPerson: pod.subject });
}

/**
 * The pod in `folder`, or a new one in memory, opened with `APP`, and a session for its subject, which a test's imports,
 * connects and other writes are made on.
 */
export async function openWithSession(
  folder?: string,
  options: Omit<NonNullable<Parameters<typeof openPod>[1]>, "app"> = {},
): Promise<{ pod: Pod; session: Session }> {
  const pod = await openPod(folder, { ...options, app: APP });
  return { pod, session: await subjectSession(pod) };
}

/** The Turtle judgment filed for the pod's subject, on the internal path. */
export async function judgeAsSubject(pod: Pod, turtle: string): Promise<Done> {
  return judgeTurtle(await subjectSession(pod), turtle);
}

/** The Turtle entry made for the pod's subject, on the internal path. */
export async function enterAsSubject(
  pod: Pod,
  turtle: string,
  options: { match?: boolean } = {},
): Promise<Done> {
  return enterTurtle(await subjectSession(pod), turtle, options);
}
