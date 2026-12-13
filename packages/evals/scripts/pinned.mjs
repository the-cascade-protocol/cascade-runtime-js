// node pinned.mjs <cascade-runtime's dist/src/index.js> build <pod folder> <title> <download>...
// node pinned.mjs <cascade-runtime's dist/src/index.js> facts <pod folder>
// node pinned.mjs <cascade-runtime's dist/src/index.js> components

// The harness's pod work done by another build of the runtime (a run pinned to earlier commits): build a pod from a
// case's downloads, or read its store's facts. Prints JSON: each download's import, or `{ facts, person }`.
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import process, { argv, stdout } from "node:process";
import { pathToFileURL, URL } from "node:url";

const [, , index, command, pod, ...rest] = argv;

if (command === "components") {
  // What this build of the runtime resolves: each component's folder and commit.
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
  stdout.write(JSON.stringify(resolved));
  process.exit(0);
}

const { configureTables, openPod } = await import(pathToFileURL(index).href);
configureTables({ checkOnOpen: false });

if (command === "build") {
  const [title, ...downloads] = rest;
  // A build whose pod has a `session` brings in through it, audited, and is opened with an app, as a session needs.
  // An earlier build takes no `app` and brings in on the pod's own `import`.
  const app = { name: "cascade-evals", version: "0.0.0" };
  const opened = await openPod(pod, { title, app }).catch(() =>
    openPod(pod, { title }),
  );
  const importer =
    typeof opened.session === "function"
      ? await opened.session({ requestingPerson: opened.subject })
      : opened;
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
      // The person said yes to every patient the download names. A build whose import takes `claimProfiles` claims
      // them all through it. A build that refuses the key (its answer says so, and it wrote nothing) brings in as the
      // guide's bring-in does: the import with match false, an About through `judge` for each profile whose review
      // item carries `answers`, then the matcher. A build with no session files each About itself: a pinned earlier
      // build of cascade-runtime does not export `ownerAbout`.
      const claimingOnImport = typeof opened.session === "function";
      let done = await importer.import(path, {
        match: false,
        ...(claimingOnImport ? { claimProfiles: (named) => named } : {}),
      });
      const keyRefused =
        claimingOnImport &&
        done.written === false &&
        /^import takes no claimProfiles/.test(done.refused ?? "");
      if (keyRefused) {
        done = await importer.import(path, { match: false });
        if (done.written !== false)
          for (const item of await opened.store.review())
            if (
              item.kind === "profile-unanswered" &&
              done.unclaimedProfiles.includes(item.about) &&
              item.answers !== undefined
            ) {
              const said = await importer.write.judge({
                id: `urn:uuid:${randomUUID()}`,
                ...item.answers.isMe,
              });
              if (said.written === false)
                done = {
                  ...done,
                  refused: `not claimed: ${said.refused ?? said.invalid.map((e) => (typeof e === "string" ? e : `${e.key} ${e.ref}`)).join(", ")}`,
                };
            }
      } else if (!claimingOnImport)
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
        ...((done.refused ?? done.invalid)
          ? {
              refused: String(
                done.refused ??
                  done.invalid
                    .map((e) =>
                      typeof e === "string" ? e : `${e.key} ${e.ref}`,
                    )
                    .join(", "),
              ),
            }
          : {}),
      });
    }
  } finally {
    await opened.close();
  }
  stdout.write(JSON.stringify(imports));
} else if (command === "facts") {
  const { keptStore } = await import(
    new URL("./node/store.js", pathToFileURL(index)).href
  );
  const opened = await openPod(pod, { store: keptStore });
  try {
    stdout.write(
      JSON.stringify({
        facts: opened.store.allFacts(),
        person: opened.store.personFacts(),
      }),
    );
  } finally {
    await opened.close();
  }
} else throw new Error(`no command ${command}`);
