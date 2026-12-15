import assert from "node:assert/strict";
import { test } from "node:test";
import type { Triple } from "@cascade-runtime/runtime";
import { PodIndex } from "../src/node.js";
import { PREFIXES } from "./derived.js";
import { ADDRESS, parsed } from "./fixtures.js";
import { medicationsStore } from "./medications-store.js";

// The budget of a write's `take` on a store of 2,197 entries' size: the files a `judge` writes, taken into a store
// that holds a few thousand records. What the take works out is the records the files touch, so it must not grow with
// what the store holds; the fastest of several takes is kept, as a loaded machine only slows one.

const unread = { read: () => Promise.resolve(undefined) };

test("the files of a judgment taken into a store of 2,000 medications take under 7 ms", async () => {
  const store = await medicationsStore(2000);
  const index = new PodIndex(store, unread, ADDRESS);
  const verdicts = ["Taking", "StoppedTaking", "NotSureIfTaking"];
  const files = async (n: number) => {
    const act = `urn:uuid:00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const judgment: Triple[] = await parsed(
      `${PREFIXES}<${act}-j> a cascade:Judgment ; cascade:verdict cascade:${verdicts[n % 3]} ; prov:hadMember :m${3 * n + 1} ;
         prov:wasAttributedTo :person ; prov:generatedAtTime "2026-12-01T00:00:00Z"^^xsd:dateTime ; prov:wasGeneratedBy <${act}> .`,
      `judgments/${n}.ttl`,
    );
    const activity: Triple[] = await parsed(
      `${PREFIXES}<${act}> a prov:Activity ; prov:startedAtTime "2026-12-01T00:00:00Z"^^xsd:dateTime .`,
      `activities/${n}.ttl`,
    );
    return [
      { path: `judgments/${n}.ttl`, triples: judgment },
      { path: `activities/${n}.ttl`, triples: activity },
    ];
  };
  const times: number[] = [];
  for (let n = 0; n < 8; n++) {
    const written = await files(n);
    const started = performance.now();
    await index.take(written);
    times.push(performance.now() - started);
  }
  // The first two warm the statements and the compiler.
  const took = Math.min(...times.slice(2));
  assert.ok(took < 7, `${took.toFixed(1)} ms`);
});
