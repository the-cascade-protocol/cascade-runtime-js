import { closeSync, fsyncSync, openSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { openDatabase } from "@cascade-runtime/runtime/node";
import {
  type BuildInputs,
  buildVersion,
  rowsHeld,
} from "../tables/version-database.js";

/** What `version-databases.ts` asks of this worker: the file to write, from a version's N-Triples. */
export interface BuildRequest {
  readonly path: string;
  readonly text: Uint8Array;
  readonly inputs: BuildInputs;
}

export type BuildAnswer =
  { readonly rows: number } | { readonly error: string };

/**
 * Writes a version's database at `path`, a new file, then checks it, the rows it holds against those it read and
 * `PRAGMA quick_check`, and flushes it to storage. One build a worker: the worker ends with it, and the memory of the
 * rows with the worker.
 */
function build({ path, text, inputs }: BuildRequest): number {
  const db = openDatabase(path, { writeAhead: false });
  let read: number;
  try {
    db.exec("PRAGMA journal_mode=OFF");
    db.exec("PRAGMA synchronous=OFF");
    read = buildVersion(db, new TextDecoder().decode(text), inputs);
    const { held } = rowsHeld(db);
    if (held !== read)
      throw new Error(`the database holds ${held} rows of the ${read} read`);
    const checked = db.prepare("PRAGMA quick_check").all();
    if (checked.length !== 1 || Object.values(checked[0]!)[0] !== "ok")
      throw new Error("the database fails its quick_check");
  } finally {
    db.close();
  }
  const handle = openSync(path, "r+");
  try {
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
  return read;
}

const request = workerData as BuildRequest;
let answer: BuildAnswer;
try {
  answer = { rows: build(request) };
} catch (error) {
  answer = { error: error instanceof Error ? error.message : String(error) };
}
parentPort?.postMessage(answer);
