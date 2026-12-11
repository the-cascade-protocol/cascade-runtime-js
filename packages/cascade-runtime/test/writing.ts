import type { Done, Pod, Session } from "cascade-runtime";
import { enterTurtle, judgeTurtle } from "../src/turtle-writes.js";

/** The app the tests' writes are made through, as a package.json names it. */
export const APP = { name: "cascade-runtime-tests", version: "0.0.0" };

/** A session for the pod's subject, which a test's writes are made on: the pod must be opened with `APP`. */
export function subjectSession(pod: Pod): Promise<Session> {
  return pod.session({ requestingPerson: pod.subject });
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
