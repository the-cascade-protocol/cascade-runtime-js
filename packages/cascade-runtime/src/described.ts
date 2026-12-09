import type { Files } from "@cascade-runtime/runtime";

/**
 * What a pod is, as `pod.json` holds it beside the pod. A pod's file holds the subject as `filedSubject`, never
 * as `subject`: a runtime from before archives, which reads `subject` to open a pod without looking for the subject's
 * file, would otherwise open a pod whose subject's file is in an archive, seeing none of what is in them.
 */
export interface Described {
  readonly address: string;
  readonly subject: string;
  readonly title: string;
  /** Whether a title was given when the pod was made or by `retitle`; a `pod.json` that says nothing says it was. */
  readonly titled: boolean;
  /** The versions of the tables the pod was published with, sorted. */
  readonly tables?: readonly string[];
}

export const DESCRIBED = "pod.json";

/** What the JSON says a pod is, with the subject given as `filedSubject` or, as a published pod and a pod written before archives give it, `subject`. */
export function describedBy(read: unknown): Described | undefined {
  const found = read as
    (Partial<Described> & { readonly filedSubject?: unknown }) | undefined;
  const subject = found?.filedSubject ?? found?.subject;
  return typeof found?.address === "string" &&
    typeof subject === "string" &&
    typeof found.title === "string"
    ? {
        address: found.address,
        subject,
        title: found.title,
        titled: found.titled !== false,
        ...(Array.isArray(found.tables) &&
        found.tables.every((version) => typeof version === "string")
          ? { tables: found.tables as readonly string[] }
          : {}),
      }
    : undefined;
}

async function json(files: Files, path: string): Promise<unknown> {
  const bytes = await files.read(path);
  if (bytes === undefined) return undefined;
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
}

/** `pod.json` is kept only to be found again: one that cannot be written, as beside a pod on a read-only disk, is not kept. */
function written(files: Files, path: string, value: unknown): Promise<void> {
  return files
    .write(path, new TextEncoder().encode(JSON.stringify(value)))
    .catch(() => undefined);
}

/** A pod's `pod.json`, in files kept beside the pod and never in it. */
export class Description {
  readonly #files: Files;
  #described: Promise<Described | undefined> | undefined;
  /** Whether the file read gives the subject as `subject`, which `describe` writes again as `filedSubject`. */
  #legacy = false;

  constructor(files: Files) {
    this.#files = files;
  }

  /** What `pod.json` says the pod is, if it says. */
  described(): Promise<Described | undefined> {
    this.#described ??= json(this.#files, DESCRIBED).then((read) => {
      this.#legacy =
        (read as { subject?: unknown } | undefined)?.subject !== undefined;
      return describedBy(read);
    });
    return this.#described;
  }

  /** Writes `pod.json`, unless it says this already in the shape a pod's is written in now. */
  async describe(described: Described): Promise<void> {
    const found = await this.described();
    if (
      this.#legacy ||
      found?.address !== described.address ||
      found.subject !== described.subject ||
      found.title !== described.title ||
      found.titled !== described.titled
    ) {
      this.#described = Promise.resolve(described);
      this.#legacy = false;
      const { subject, ...rest } = described;
      await written(this.#files, DESCRIBED, { ...rest, filedSubject: subject });
    }
  }
}
