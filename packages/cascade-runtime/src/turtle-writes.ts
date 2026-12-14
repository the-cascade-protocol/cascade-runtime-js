// Inside the runtime, and likely to change: the Turtle writes. An app writes with a session's JSON calls; these take a
// file of Turtle instead, for the runtime's own two callers whose input is Turtle by design, the conformance kits'
// replay and the model's propose tools. They are no part of the package's exports, and both callers are expected to
// move off them. A write here is made on a session as any write is, and leaves the same audit record (U1).
import type { Done } from "./pod.js";
import type { Session } from "./session.js";

/** What a pod does with a session's Turtle writes. */
export interface TurtleWrites {
  enter(turtle: string, options: { match?: boolean }): Promise<Done>;
  judge(turtle: string): Promise<Done>;
}

const WRITES = new WeakMap<Session, TurtleWrites>();

/** `session`, whose Turtle writes `writes` makes: what a pod's `session` gives. */
export function withTurtleWrites(
  session: Session,
  writes: TurtleWrites,
): Session {
  WRITES.set(session, writes);
  return session;
}

/** `copy`, a copy of `session` (one a test holds its answers through), making the same Turtle writes, where it makes any. */
export function sameTurtleWrites(copy: Session, session: Session): Session {
  const writes = WRITES.get(session);
  if (writes !== undefined) WRITES.set(copy, writes);
  return copy;
}

function writesOf(session: Session): TurtleWrites {
  const writes = WRITES.get(session);
  if (writes === undefined)
    throw new TypeError("a write is made on a session a pod's session() gave");
  return writes;
}

/**
 * The entry `turtle` holds, made for the session's person, who records it unless it names a recorder, as
 * `CorePod.enter` files one, and matched as a connect is unless `options.match` is false.
 */
export function enterTurtle(
  session: Session,
  turtle: string,
  options: { match?: boolean } = {},
): Promise<Done> {
  return writesOf(session).enter(turtle, options);
}

/** The judgment, note or retraction `turtle` holds, filed for the session's person as `judged` files it. */
export function judgeTurtle(session: Session, turtle: string): Promise<Done> {
  return writesOf(session).judge(turtle);
}
