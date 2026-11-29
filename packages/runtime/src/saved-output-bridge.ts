import {
  type Bridge,
  BridgeError,
  type BridgeDocument,
  type Conversion,
  type ConvertOptions,
  type Description,
  type LoadedAdapter,
  type Named,
  type NotCarriedRow,
} from "./bridge.js";
import type { Files } from "./files.js";
import { documentName } from "./names.js";

/** Where a story's import step keeps what it read and what the Bridge made of it. */
export interface SavedOutput {
  /** The folder of the export, whose files are the documents, or the one file downloaded. */
  readonly export: string;
  /**
   * The folder holding, under each document's file stem, `graph.ttl` for a document that is converted, or
   * `unaccepted.txt` for one no adapter accepted. A converted document's folder may also hold `not-carried.tsv`, the rows of its
   * `?place ?count ?first` as SPARQL results in TSV.
   */
  readonly converted: string;
}

/** The rows of a `not-carried.tsv`: strings quoted, the count a bare integer. */
function notCarriedIn(tsv: string): NotCarriedRow[] {
  return tsv
    .split(/\r?\n/)
    .slice(1)
    .filter((line) => line !== "")
    .map((line) => {
      const [place = "", count = "", first = ""] = line.split("\t");
      return {
        place: JSON.parse(place) as string,
        count: Number(count),
        first: JSON.parse(first) as string,
      };
    });
}

function stemOf(path: string): string {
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
 * A Bridge that answers each conversion from the output a story saved for it. It accepts every document but one the
 * story marks unaccepted, and fails as the Bridge itself would, stopping the step, to convert one it holds no output
 * for: a story saves what became of every document the Bridge was asked about.
 */
export class SavedOutputBridge implements Bridge {
  private constructor(
    readonly files: Files,
    readonly converted: string,
    readonly stems: ReadonlyMap<string, string>,
  ) {}

  static async of(
    files: Files,
    saved: SavedOutput,
  ): Promise<SavedOutputBridge> {
    return new SavedOutputBridge(
      files,
      saved.converted.replace(/\/?$/, "/"),
      await stemsOf(files, saved.export),
    );
  }

  describe(adapterIri: string): Promise<Description> {
    return Promise.resolve({
      graph: new Uint8Array(),
      iri: adapterIri,
      envelopes: [],
      loadFiles: ["ro-crate-metadata.json"],
      crateFiles: ["ro-crate-metadata.json"],
    });
  }

  load(_adapter: Named, _vocabulary?: Named): Promise<LoadedAdapter> {
    return Promise.resolve({
      accepts: async (document) => {
        const stem = this.stems.get(document.iri);
        return (
          stem === undefined ||
          (await this.files.read(`${this.converted}${stem}/unaccepted.txt`)) ===
            undefined
        );
      },
      convert: (document, options) => this.#convert(document, options),
      free: () => Promise.resolve(),
    });
  }

  async #convert(
    document: BridgeDocument,
    options?: ConvertOptions,
  ): Promise<Conversion> {
    if (options?.format === "ntriples")
      throw new BridgeError("bridge", "the saved output is Turtle only");
    const stem = this.stems.get(document.iri);
    const graph =
      stem === undefined
        ? undefined
        : await this.files.read(`${this.converted}${stem}/graph.ttl`);
    if (stem === undefined || graph === undefined) {
      throw new BridgeError(
        "bridge",
        `the story saves no Bridge output for ${document.iri}`,
      );
    }
    if (options?.findings)
      throw new BridgeError("bridge", "the saved output holds no findings");
    const rows = options?.notCarried
      ? await this.files.read(`${this.converted}${stem}/not-carried.tsv`)
      : undefined;
    return {
      graph,
      ...(rows && { notCarried: notCarriedIn(new TextDecoder().decode(rows)) }),
    };
  }
}
