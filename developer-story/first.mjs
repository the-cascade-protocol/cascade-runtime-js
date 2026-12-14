import { randomUUID } from "node:crypto";
import { openPod } from "cascade-runtime";
import { sampleExport } from "cascade-runtime/samples";
import { keptStore } from "cascade-runtime/store";

const pod = await openPod("pods/alex", {
  title: "Alex Rivera",
  store: keptStore,
  app: { name: "my-health-app", version: "1.0.0" },
});
const session = await pod.session({ requestingPerson: pod.subject });
const folder = await sampleExport("alex-rivera", "x-e2");
console.log(await pod.look(folder)); // what the export holds; writes nothing

// Your app asks the person here whether these records are theirs, and stops on a no.
// An import claims no profile: the yes is filed as an About for each profile it names, then the matcher runs.
const brought = await session.import(folder, { match: false });
if (brought.written === false)
  console.log(`Not brought in: ${brought.refused}`);
else {
  for (const profile of brought.unclaimedProfiles)
    await session.write.judge({
      id: `urn:uuid:${randomUUID()}`,
      verdict: "about",
      subject: pod.refs.of(pod.subject),
      members: [pod.refs.of(profile)],
    });
  if (brought.activity) await pod.match(brought.activity);
}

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
