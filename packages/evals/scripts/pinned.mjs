// node pinned.mjs <cascade-runtime's dist/src/index.js> build <pod folder> <title> <download>...
// node pinned.mjs <cascade-runtime's dist/src/index.js> ask <pod folder> <question>...
// node pinned.mjs <cascade-runtime's dist/src/index.js> components

// The harness's pod work done by another build of the runtime (a run pinned to earlier commits): build a pod from a
// case's downloads, or ask it questions. Prints JSON: each download's import, or each question's rows.
import { dirname, join } from "node:path";
import process, { argv, stdout } from "node:process";
import { pathToFileURL } from "node:url";

const [, , index, command, pod, ...rest] = argv;

if (command === "components") {
  // What this build of the runtime resolves: each component's folder and commit, and the Bridge's.
  const packageFolder = join(dirname(index), "..", "..");
  const { componentsOf } = await import(
    pathToFileURL(
      join(packageFolder, "..", "runtime", "dist", "src", "node", "index.js"),
    ).href
  );
  const parts = await componentsOf(packageFolder);
  const resolved = [];
  for (const component of [parts.config.vocabulary, ...parts.config.adapters]) {
    const found = await parts.resolve(component);
    resolved.push({
      name: component.repository.split("/").pop(),
      repository: component.repository,
      commit: found.version,
      source: found.source,
      ...(found.uncommitted === undefined
        ? {}
        : { uncommitted: found.uncommitted }),
    });
  }
  // A pinned runtime from before the adapters held their own converter ran them on a Bridge of its own.
  if (typeof parts.bridge === "function") {
    const bridge = await parts.bridge();
    resolved.push({
      name: "cascade-bridge-rs",
      repository: "https://github.com/the-cascade-protocol/cascade-bridge-rs",
      commit: bridge.commit,
      source: bridge.source,
    });
  }
  stdout.write(JSON.stringify(resolved));
  process.exit(0);
}

const { configureTables, openPod } = await import(pathToFileURL(index).href);
configureTables({ checkOnOpen: false });

if (command === "build") {
  const [title, ...downloads] = rest;
  const opened = await openPod(pod, { title });
  const imports = [];
  try {
    for (const path of downloads) {
      let sources;
      try {
        sources = await opened.look(path);
      } catch (error) {
        imports.push({ path, records: 0, refused: error.message });
        continue;
      }
      // The person said yes to every patient the download names. Filing, then an About for each, then the matcher
      // does that on any build of the runtime, as the lists of claimProfiles do not. The About is written here, not
      // imported: a pinned earlier build of cascade-runtime does not export `ownerAbout`.
      const done = await opened.import(path, { match: false });
      for (const profile of done.unclaimedProfiles)
        await opened.judge(`@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> .
@prefix prov: <http://www.w3.org/ns/prov#> .
<urn:cascade:this-judgment> a cascade:Judgment ;
    cascade:verdict cascade:About ; cascade:subject <${opened.subject}> ; cascade:basis cascade:OwnerStatement ;
    prov:hadMember <${profile}> ; prov:wasAttributedTo <${opened.owner}> ;
    prov:wasGeneratedBy [ prov:qualifiedAssociation [ prov:agent <${opened.owner}> ; prov:hadRole cascade:PatientRole ] ] .
<${opened.owner}> a prov:Person .
`);
      if (done.activity !== undefined) await opened.match(done.activity);
      imports.push({
        path,
        records: sources.reduce(
          (sum, it) =>
            sum + Object.values(it.records ?? {}).reduce((a, b) => a + b, 0),
          0,
        ),
        ...(done.refused ? { refused: String(done.refused) } : {}),
      });
    }
  } finally {
    await opened.close();
  }
  stdout.write(JSON.stringify(imports));
} else if (command === "ask") {
  const opened = await openPod(pod);
  const rows = {};
  try {
    for (const question of rest) rows[question] = await opened.ask(question);
  } finally {
    await opened.close();
  }
  stdout.write(JSON.stringify(rows));
} else throw new Error(`no command ${command}`);
