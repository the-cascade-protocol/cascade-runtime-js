import { readText } from "@cascade-runtime/runtime";
import { Meanings } from "../src/index.js";
import { parsed, vocabulary } from "./fixtures.js";

/** What the vocabulary the runtime is built against says of flags and statuses. */
export const meanings = new Meanings(
  await parsed(
    await readText(vocabulary.files, "ontologies/cascade.ttl"),
    "ontologies/cascade.ttl",
  ),
);
