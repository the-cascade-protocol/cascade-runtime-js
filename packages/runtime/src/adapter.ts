/**
 * An adapter as the runtime uses one: ask it whether it reads a document, and convert one. The caller names every IRI
 * (runtime/rules.md, N8). Every call is asynchronous.
 */

export type AdapterErrorKind = "document" | "facts" | "adapter" | "fault";

/**
 * What a failing call throws: `document` where the adapter does not read the document, `facts` where what was said of
 * it cannot be read, `adapter` where the adapter's own files are wrong, and `fault` where its module faulted, after
 * which the module is started again. Findings are data, never failures.
 */
export class AdapterError extends Error {
  override readonly name = "AdapterError";

  constructor(
    readonly kind: AdapterErrorKind,
    message: string,
  ) {
    super(message);
  }
}

/** The name an adapter's module gives the failures it throws. */
const MODULE_ERROR = "BridgeError";

/** Whether a thrown value is an adapter's failure, whether this class made it or the adapter's module threw it. */
export function isAdapterError(
  error: unknown,
): error is Error & { readonly kind: AdapterErrorKind } {
  return (
    error instanceof Error &&
    (error.name === "AdapterError" || error.name === MODULE_ERROR) &&
    typeof (error as { kind?: unknown }).kind === "string"
  );
}

export interface Facts {
  readonly iri: string;
  readonly bytes: Uint8Array;
}

export interface AdapterDocument {
  readonly iri: string;
  readonly bytes: Uint8Array;
  readonly facts?: Facts;
}

export interface ConvertOptions {
  /** Asks for the places of the document that nothing carries, into `Conversion.notCarried`. */
  readonly notCarried?: boolean;
  /**
   * Asks for the document to be checked against the schema its format publishes: what it breaks is among
   * `Conversion.findings`. Not asked for, the check is not made and the schema is not read.
   */
  readonly sourceSchema?: boolean;
}

/** A place of a document that its adapter does not carry: how many nodes stand there, and the address of the first. */
export interface NotCarriedRow {
  readonly place: string;
  readonly count: number;
  /** The first node's JSON Pointer in its URI fragment form, or its XPath for an XML document. */
  readonly first: string;
}

/** Something the adapter says of a document beside its records. */
export interface ConversionFinding {
  /** The kind of thing found, an IRI. */
  readonly gap: string;
  /** The record it is about, by its place in the document. */
  readonly record: string;
  /** The place within the record. */
  readonly at: string;
  /** The value found there, as an N-Triples term, where the finding holds one. */
  readonly value?: string;
}

export interface Conversion {
  /** The document's graph, as N-Triples. */
  readonly graph: Uint8Array;
  readonly findings: readonly ConversionFinding[];
  /** The places the convert asked for, where the document holds some. */
  readonly notCarried?: readonly NotCarriedRow[];
  /** The seconds each stage of the conversion took, by the adapter's own names for them: for measuring only. */
  readonly timings: ReadonlyMap<string, number>;
}

/** An adapter, loaded: what the runtime asks of one. */
export interface Adapter {
  accepts(document: AdapterDocument): Promise<boolean>;
  convert(
    document: AdapterDocument,
    options?: ConvertOptions,
  ): Promise<Conversion>;
  /** Releases the loaded adapter; no call is made on it after. */
  free(): Promise<void>;
}

/** The loaded adapters a document of a media type is offered to, in the order `cascade-runtime.json` names them. */
export type AdaptersOf = (mediaType: string) => readonly Adapter[];
