import { argv, stderr, stdout } from "node:process";
import { openPod, ownerAbout } from "cascade-runtime";
import { keptStore } from "cascade-runtime/store";

const exportFolder = argv[2];
const pod = await openPod("alex-pod", { store: keptStore });

const seen = await pod.look(exportFolder);
stderr.write(`${JSON.stringify(seen)}\n`);

const imported = await pod.import(exportFolder, { match: false });
if (imported.refused)
  throw new Error(`the import was refused: ${imported.refused}`);
for (const profile of imported.unclaimedProfiles)
  await pod.judge(ownerAbout(pod, profile));
if (imported.activity !== undefined) await pod.match(imported.activity);

const { items: entries } = await pod.store.entries({
  kind: "allergy",
  status: "active",
  fields: ["sources"],
});
for (const { ref, name, sources } of entries)
  stdout.write(
    `${JSON.stringify({ entry: ref, allergy: name, sources: String(sources) })}\n`,
  );
await pod.close();
