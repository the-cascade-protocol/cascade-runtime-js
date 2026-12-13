import type {
  Exported,
  ImportAnswer,
  Pod,
  Session,
  SessionImportOptions,
} from "cascade-runtime";
import { subjectSession, written } from "./writing.js";

/**
 * The pod's subject's claim of each of `profiles` on `session`: one `judge` About each, as a review item's
 * `answers.isMe` says it, which a session for the subject makes.
 */
export async function claimProfiles(
  pod: Pod,
  session: Session,
  profiles: readonly string[],
): Promise<void> {
  for (const profile of profiles)
    written(
      await session.write.judge({
        id: `urn:uuid:${crypto.randomUUID()}`,
        verdict: "about",
        subject: pod.refs.of(pod.subject) ?? pod.subject,
        members: [pod.refs.of(profile) ?? profile],
      }),
    );
}

/**
 * An import on `session`, after which the person said yes to every patient it names: the import files the records and
 * matches nothing, an About for each profile it names no answer to is a `judge` of its own, and the matcher then runs once
 * over the import, as an About filed after it does not match it again; with `match: false` it does not run. An import
 * claims nothing by itself.
 */
export async function claimingImport(
  pod: Pod,
  session: Session,
  files: string | Exported,
  options: SessionImportOptions = {},
): Promise<ImportAnswer> {
  const answer = await session.import(files, { ...options, match: false });
  if ("written" in answer) return answer;
  await claimProfiles(pod, session, answer.unclaimedProfiles);
  if (options.match !== false && answer.activity !== undefined)
    await pod.match(answer.activity);
  return answer;
}

/** `claimingImport` on a new session for the pod's subject (the pod must be opened with an app). */
export async function importClaimingEveryProfile(
  pod: Pod,
  files: string | Exported,
  options?: SessionImportOptions,
): Promise<ImportAnswer> {
  return claimingImport(pod, await subjectSession(pod), files, options);
}
