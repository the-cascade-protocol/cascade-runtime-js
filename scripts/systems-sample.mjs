// What differs most between Windows, macOS and Linux, tried in seconds on the installed package: folder names, how many
// files are open at once, files another handle holds, the sealed database's binding, a process killed while it has a pod
// open, and a program started over stdio. The whole suites run on those systems weekly (.github/workflows/check.yml).
//
// Copied into the folder cascade-runtime and cascade-mcp are installed in, and run there: node systems-sample.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { createInterface } from "node:readline";
import { setInterval } from "node:timers";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { checkSecret, newPodKey, openPod } from "cascade-runtime";
import { keptStore } from "cascade-runtime/store";

const RECORDS = 400;
const SERVER = "https://fhir.example.invalid/R4";
const app = { name: "systems-sample", version: "1.0.0" };

/** An export of made-up conditions, in a file as a person downloads one, with the line ends of Windows. */
async function exportTo(file) {
  const subject = { reference: `${SERVER}/Patient/p1` };
  const entry = [
    {
      resourceType: "Patient",
      id: "p1",
      name: [{ family: "Example", given: ["Synthetic"] }],
      birthDate: "2014-01-01",
    },
    ...Array.from({ length: RECORDS }, (_, n) => ({
      resourceType: "Condition",
      id: `c${n}`,
      code: { text: `Made-up condition ${n}` },
      clinicalStatus: {
        coding: [
          {
            system: "http://terminology.hl7.org/CodeSystem/condition-clinical",
            code: "active",
          },
        ],
      },
      subject,
      recordedDate: "2020-01-02",
    })),
  ].map((resource) => ({
    fullUrl: `${SERVER}/${resource.resourceType}/${resource.id}`,
    resource,
  }));
  const bundle = { resourceType: "Bundle", type: "collection", entry };
  const text = JSON.stringify(bundle, null, 1).replaceAll("\n", "\r\n");
  await writeFile(file, text);
}

const conditions = (pod) =>
  pod.store.entries({ kind: "condition", limit: 2 * RECORDS }).items.length;

/** An export imported, claimed, matched and read. */
async function filled(path, exported, options) {
  const pod = await openPod(path, { app, store: keptStore, ...options });
  const session = await pod.session({ requestingPerson: pod.subject });
  const done = await session.import(exported, {
    match: false,
    sourceName: "Example",
  });
  assert.notEqual(done.written, false, `refused: ${done.refused}`);
  for (const profile of done.unclaimedProfiles)
    await session.write.judge({
      id: `urn:uuid:${randomUUID()}`,
      verdict: "about",
      subject: pod.refs.of(pod.subject),
      members: [pod.refs.of(profile)],
    });
  await pod.match(done.activity);
  assert.equal(conditions(pod), RECORDS);
  return pod;
}

/** A pod held open by a process that is killed, then opened here: what it saved is there, and no file is in the way. */
async function killedWhileOpen(path) {
  const child = spawn(
    process.execPath,
    [fileURLToPath(import.meta.url), "--hold", path],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const [said] = await once(child.stdout, "data");
  assert.match(String(said), /holding/);
  const ended = once(child, "exit");
  child.kill("SIGKILL");
  await ended;
  const pod = await openPod(path, { app, store: keptStore });
  assert.equal(conditions(pod), RECORDS + 1);
  await pod.close();
}

/** cascade-mcp, started as a program starts it: it lists the folder's pods, and ends when its input does. */
async function served(folder, names) {
  const at = join("node_modules", "cascade-mcp");
  const { bin } = JSON.parse(await readFile(join(at, "package.json"), "utf8"));
  const command = typeof bin === "string" ? bin : bin["cascade-mcp"];
  const child = spawn(process.execPath, [join(at, command), "--pods", folder], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const lines = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  const send = (message) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const answer = async (id) => {
    for (;;) {
      const { value, done } = await lines.next();
      assert.ok(!done, "cascade-mcp ended before it answered");
      const message = JSON.parse(value);
      if (message.id === id) return message.result;
    }
  };
  send({
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "systems-sample", version: "1.0.0" },
    },
  });
  await answer(1);
  send({ method: "notifications/initialized" });
  send({
    id: 2,
    method: "tools/call",
    params: { name: "list_pods", arguments: {} },
  });
  const { content } = await answer(2);
  assert.deepEqual(JSON.parse(content[0].text), names);
  const ended = once(child, "exit");
  child.stdin.end();
  const late = wait(10_000, "late", { ref: false });
  assert.notEqual(await Promise.race([ended, late]), "late", "still running");
}

if (process.argv[2] === "--hold") {
  const pod = await openPod(process.argv[3], { app, store: keptStore });
  const session = await pod.session({ requestingPerson: pod.subject });
  const { written, refused } = await session.write.enter({
    id: `urn:uuid:${randomUUID()}`,
    records: [
      { kind: "condition", fields: { conditionName: "Entered by hand" } },
    ],
  });
  assert.notEqual(written, false, `refused: ${refused}`);
  process.stdout.write("holding\n");
  setInterval(() => {}, 1000);
} else {
  let last = performance.now();
  const step = (name) => {
    const now = performance.now();
    process.stdout.write(
      `${((now - last) / 1000).toFixed(1).padStart(5)} s  ${name}\n`,
    );
    last = now;
  };
  const top = await mkdtemp(join(tmpdir(), "systems sample é "));
  const pods = join(top, "Pods of the family", "a".repeat(60));
  await mkdir(pods, { recursive: true });
  const exported = join(top, "My export é (1).json");
  await exportTo(exported);

  const plain = join(pods, "Zoë's pod");
  await (await filled(plain, exported)).close();
  step(
    `a pod in a long folder name with spaces and accents: ${RECORDS} records`,
  );

  // A sealed pod's files are written one by one: over a thousand here.
  const sealed = join(pods, "sealed");
  const key = newPodKey();
  await (await filled(sealed, exported, { key })).close();
  const again = await openPod(sealed, { app, store: keptStore, key });
  assert.equal(conditions(again), RECORDS);
  await again.close();
  await assert.rejects(openPod(sealed, { app, key: newPodKey() }));
  step("a sealed pod, opened again with its key and refused to another");

  const locked = join(pods, "locked");
  await (await openPod(locked, { app, secret: "six made up words" })).close();
  assert.equal(await checkSecret(locked, "six made up words"), true);
  assert.equal(await checkSecret(locked, "other words"), false);
  step("a pod sealed with words");

  await killedWhileOpen(plain);
  step("a pod opened after the process that held it was killed");

  await writeFile(join(plain, "._pod.json"), "left by macOS");
  await writeFile(join(plain, ".DS_Store"), "left by macOS");
  const littered = await openPod(plain, { app, store: keptStore });
  assert.equal(conditions(littered), RECORDS + 1);
  await littered.close();
  step("a pod with the files macOS leaves in a folder");

  await served(pods, ["Zoë's pod", "locked", "sealed"].sort());
  step("cascade-mcp over the pods, ended with its input");

  // Windows refuses to remove a file still open, so a handle left behind fails here.
  await rm(top, { recursive: true, maxRetries: 5, retryDelay: 100 });
  assert.equal(existsSync(dirname(pods)), false);
  step("every file let go, and the folders removed");
}
