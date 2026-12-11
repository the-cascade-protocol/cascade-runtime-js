import { openPod } from "cascade-runtime";
import { sampleExport } from "cascade-runtime/samples";
import { keptStore } from "cascade-runtime/store";

const pod = await openPod("pods/alex", {
  title: "Alex Rivera",
  store: keptStore,
});
const folder = await sampleExport("alex-rivera", "x-e2");
console.log(await pod.look(folder)); // what the export holds; writes nothing

// Your app asks the person here whether these records are theirs, and stops on a no.
const brought = await pod.import(folder, { claimProfiles: (named) => named });
if (brought.refused) console.log(`Not brought in: ${brought.refused}`);

const { items: entries } = await pod.store.entries({
  kind: "allergy",
  status: "active",
  fields: ["sources"],
});
for (const { name, criticality, sources } of entries)
  console.log(
    `${name}: ${criticality ?? "criticality not stated"}, ${sources} sources`,
  );
await pod.close();
