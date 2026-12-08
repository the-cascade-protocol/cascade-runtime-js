import { AdapterError, type Adapter } from "./adapter.js";
import type { Files } from "./files.js";
import { documentName } from "./names.js";

/** Where a story's import step keeps what it read and what its adapter made of it. */
export interface SavedOutput {
  /** The folder of the export, whose files are the documents, or the one file downloaded. */
  readonly export: string;
  /** The folder holding, under each document's file stem, `graph.ttl` for a document that is converted. */
  readonly converted: string;
}

/** A file's name, without its folders and its extension. */
export function stemOf(path: string): string {
  const file = path.slice(path.lastIndexOf("/") + 1);
  const dot = file.lastIndexOf(".");
  return dot > 0 ? file.slice(0, dot) : file;
}

/** The stem each document of an export is saved under, by the document's name: the file's name, without its extension. */
export async function stemsOf(
  files: Pick<Files, "read" | "list">,
  exported: string,
): Promise<Map<string, string>> {
  const stems = new Map<string, string>();
  const listed = await files.list(exported);
  for (const path of listed.length > 0 ? listed : [exported]) {
    const bytes = await files.read(path);
    if (bytes !== undefined) stems.set(await documentName(bytes), stemOf(path));
  }
  return stems;
}

/**
 * An adapter that answers each conversion from the output a story saved for it. It accepts every document, and fails
 * as an adapter itself would, stopping the step, to convert one it holds no output for.
 */
export async function savedOutputAdapter(
  files: Files,
  saved: SavedOutput,
): Promise<Adapter> {
  const converted = saved.converted.replace(/\/?$/, "/");
  const stems = await stemsOf(files, saved.export);
  return {
    accepts: () => Promise.resolve(true),
    free: () => Promise.resolve(),
    convert: async (document) => {
      const stem = stems.get(document.iri);
      const graph =
        stem === undefined
          ? undefined
          : await files.read(`${converted}${stem}/graph.ttl`);
      if (graph === undefined)
        throw new AdapterError(
          "fault",
          `the story saves no converted output for ${document.iri}`,
        );
      return { graph, findings: [], timings: new Map() };
    },
  };
}
