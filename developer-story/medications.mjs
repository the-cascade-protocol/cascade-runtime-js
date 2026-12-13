import { randomUUID } from "node:crypto";
import { argv, stderr, stdout } from "node:process";
import { openPod } from "cascade-runtime";
import { keptStore } from "cascade-runtime/store";

const pod = await openPod("priya-pod", {
  store: keptStore,
  app: { name: "my-health-app", version: "1.0.0" },
});
const session = await pod.session({ requestingPerson: pod.subject });

for (const download of argv.slice(2)) {
  const seen = await pod.look(download);
  stderr.write(`${JSON.stringify(seen)}\n`);

  const imported = await session.import(download, { match: false });
  if (imported.written === false)
    throw new Error(`${download} was refused: ${imported.refused}`);
  for (const profile of imported.unclaimedProfiles)
    await session.write.judge({
      id: `urn:uuid:${randomUUID()}`,
      verdict: "about",
      subject: pod.refs.of(pod.subject),
      members: [pod.refs.of(profile)],
    });
  if (imported.activity) await pod.match(imported.activity);
}

const { items: entries } = await pod.store.entries({
  kind: "medication",
  status: "active",
  fields: ["sources"],
});
for (const { ref, name, sources } of entries)
  stdout.write(
    `${JSON.stringify({ entry: ref, medication: name, sources: String(sources) })}\n`,
  );
await pod.close();
