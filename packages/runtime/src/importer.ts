import type { Files } from "./files.js";
import type { PersonNameParts } from "./person-name.js";

/** A document an importer found in an export or a download. */
export interface ExportDocument {
  /** Its path within the files the export was read from. */
  readonly path: string;
  readonly bytes: Uint8Array;
  /** What it is, offered only to the adapters that read that media type. */
  readonly mediaType: string;
  /**
   * What the export says of the document and of its import, as Turtle about `bridge:thisDocument` and
   * `bridge:thisImport`, for the adapter to state.
   */
  facts(importStarted: string): Uint8Array;
}

/** What an export's own index says of one of its documents, as far as it says it. */
export interface IndexEntry {
  /** The name of the source the document came from. */
  readonly source?: string;
  /** That source's server base URL, as the importer states `cascade:serverBaseUrl` in the document's facts. */
  readonly server?: string;
  /** The software the document says made it, as it writes it. */
  readonly system?: string;
  /** The kind of record, as the word `cascade:recordKind` gives it. */
  readonly kind?: string;
  /** The title of the section of the document it is an entry of, where the export has sections. */
  readonly section?: string;
  /** When it was received, an `xsd:dateTime` in UTC, or the `xsd:date` alone where the export gives no offset. */
  readonly received?: string;
  /** Where the export gives no time it was received: when its document says it was made, written the same way. */
  readonly created?: string;
  /** Where the entry is a patient the document is about, and no record: the patient as its import would write its profile's version. */
  readonly patient?: IndexPatient;
}

/** A patient as its import would write the version of its patient profile: each part only where the file gives it. */
export interface IndexPatient {
  /** One for each name node: which of them is the person's is `pickedName`'s to say. */
  readonly names?: readonly PersonNameParts[];
  /** `cascade:dateOfBirth`, its lexical form: a year, a year and month, a day, or a time. */
  readonly birthDate?: string;
}

/** What an import is given of a file that does not say it itself: the name its source goes by, when it was received. */
export interface ImportGiven {
  readonly sourceName?: string;
  readonly receivedAt?: string;
}

/**
 * Finds the documents in one kind of export, a folder or a downloaded file; the runtime knows each by the name
 * `cascade-runtime.json` gives it.
 */
export interface Importer {
  readonly name: string;
  /** Each document of the export at the path, in the order they are filed, or undefined when it is no export of this kind. */
  documents(
    files: Pick<Files, "read" | "list">,
    folder: string,
    given?: ImportGiven,
  ): Promise<readonly ExportDocument[] | undefined>;
  /**
   * What the export's index says of each document, reading no document where the export has an index of its own, or
   * undefined when it is no export of this kind.
   */
  index(
    files: Pick<Files, "read" | "list">,
    folder: string,
    given?: ImportGiven,
  ): Promise<readonly IndexEntry[] | undefined>;
}
