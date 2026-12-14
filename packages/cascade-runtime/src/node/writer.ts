// What the conformance run does for `{someone} writes {name}`: it makes the JSON call the story's file gives, on a session for the
// person, over a pod store made from the replayed pod's files as they stand.
import {
  type Performed,
  type Writer,
  parseReference,
} from "@cascade-runtime/runtime";
import { answerChecker } from "../api-check.js";
import { podRefs } from "../refs.js";
import { type JsonCall, type WriteContext, writeCall } from "../writes.js";
import { keptStore } from "./store.js";

const NOT_NAMED = new Set(["invalid", "refused", "written"]);

let checking: ReturnType<typeof answerChecker> | undefined;

/**
 * Makes the call of a story, on a session for the person. The answer is returned with the full name of each reference in
 * it that the pod, after the call, names.
 */
export const writer: Writer = async ({
  pod,
  file,
  call,
  person,
  subject,
  address,
  layout,
  time,
  newStore,
  app,
}) => {
  if (
    call !== "enter" &&
    call !== "judge" &&
    call !== "annotate" &&
    call !== "retract"
  )
    throw new Error(`this runtime cannot yet perform a ${call} write`);
  const body: unknown = JSON.parse(new TextDecoder().decode(file.bytes));
  const open = async () => {
    const kept = await keptStore(pod.files, address, undefined, { layout });
    return { kept, refs: podRefs(kept.reads) };
  };
  const { kept, refs } = await open();
  let after: Awaited<ReturnType<typeof open>> | undefined;
  const reopened = async () => (after ??= await open());
  let seen: Performed | undefined;
  const context: WriteContext = {
    core: pod,
    judging: { core: pod, newStore, address, time },
    refs,
    store: kept.reads,
    stored: async () => (await reopened()).kept.reads,
    subject,
    seen: (performed) => {
      seen = performed;
    },
  };
  let answer: Record<string, unknown>;
  try {
    answer = (await writeCall(
      context,
      { requestingPerson: person, app },
      call as JsonCall,
      body,
    )) as Record<string, unknown>;
  } catch (error) {
    await after?.kept.close?.();
    throw error;
  } finally {
    await kept.close?.();
  }
  const reread = await reopened();
  try {
    const broken = (await (checking ??= answerChecker()))(call, answer);
    if (broken !== undefined)
      throw new Error(
        `the answer of ${call} breaks api/${call}.schema.json: ${broken}`,
      );
    const named: Record<string, string> = {};
    const { id } = body as { id: string };
    const name = (key: string, value: unknown) => {
      if (NOT_NAMED.has(key) || typeof value !== "string") return;
      const found =
        key === "judgment" || key === "annotation"
          ? { iri: id }
          : parseReference(value) === undefined
            ? undefined
            : reread.refs.resolve(value);
      if (found !== undefined) named[value] = found.iri;
    };
    for (const [key, value] of Object.entries(answer))
      if (key === "records" && Array.isArray(value))
        for (const item of value as Record<string, unknown>[])
          for (const [field, each] of Object.entries(item)) name(field, each);
      else name(key, value);
    return { ...(seen ?? { wrote: [] }), answered: { answer, named } };
  } finally {
    await reread.kept.close?.();
  }
};
