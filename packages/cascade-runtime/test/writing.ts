import assert from "node:assert/strict";
import {
  type Done,
  type ImportAnswer,
  type NotWritten,
  openPod,
  type Pod,
  type Session,
} from "cascade-runtime";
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

/** What a call on a session answered, failing the test with the reason where it wrote nothing. */
export function written<T extends object>(answer: T | NotWritten): T {
  assert.ok(!("written" in answer), JSON.stringify(answer));
  return answer as T;
}

/** Why a call on a session wrote nothing, or undefined where it wrote. */
export function refusal(answer: ImportAnswer): string | undefined {
  if (!("written" in answer)) return undefined;
  const { refused, invalid } = answer as {
    refused?: string;
    invalid?: { key: string; ref: string }[];
  };
  return refused ?? invalid?.map(({ key, ref }) => `${key} ${ref}`).join(", ");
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
