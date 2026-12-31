// What differs most between Windows, macOS and Linux, tried in seconds on the installed package: folder names, how many
// files are open at once, a pod another process holds or was killed holding, the sealed database's binding, Node's permission
// model, and a program started over stdio. The whole suites run on those systems weekly (.github/workflows/check.yml).
//
// Copied into the folder cascade-runtime and cascade-mcp are installed in, and run there: node systems-sample.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { createInterface } from "node:readline";
import { setInterval } from "node:timers";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { checkSecret, newPodKey, openPod, Unopened } from "cascade-runtime";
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

/** This script started again to enter a condition in the pod; with `--hold` it then keeps the pod open. */
const entering = (path, how, flags = []) =>
  spawn(
    process.execPath,
    [...flags, fileURLToPath(import.meta.url), how, path],
    { stdio: ["ignore", "pipe", "inherit"] },
  );

/** The pod's store, kept in one file beside it once the pod is closed. */
const storeOf = (path) =>
  join(dirname(path), ".answers", basename(path), "store.db");

async function holds(path, count, options) {
  const pod = await openPod(path, { app, store: keptStore, ...options });
  try {
    assert.equal(conditions(pod), count);
  } finally {
    await pod.close();
  }
}

/** A pod another process has open is read all the same, and once that process is killed what it saved is there. */
async function killedWhileOpen(path, count) {
  const child = entering(path, "--hold");
  const [said] = await once(child.stdout, "data");
  assert.match(String(said), /holding/);
  await holds(path, count);
  const ended = once(child, "exit");
  child.kill("SIGKILL");
  await ended;
  await holds(path, count);
}

/** Under Node's permission model, which refuses some of what flushes a file to disk. */
async function writtenUnderPermission(path, count) {
  const child = entering(path, "--enter", [
    "--no-warnings",
    "--permission",
    "--allow-fs-read=*",
    "--allow-fs-write=*",
    "--allow-addons",
    "--allow-worker",
  ]);
  const [code] = await once(child, "exit");
  assert.equal(code, 0);
  await holds(path, count);
}

/** Removes the folder, waiting a moment for a virus scanner but not for a database still open. */
async function removed(folder) {
  for (let tries = 1; ; tries++)
    try {
      return await rm(folder, { recursive: true, maxRetries: 0 });
    } catch (error) {
      if (tries === 10) throw error;
      await wait(200);
    }
}

/** cascade-mcp, started as a program starts it: it lists the folder's pods, and ends when its input does. */
async function served(folder, names, count) {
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
  const call = async (id, name, input) => {
    send({ id, method: "tools/call", params: { name, arguments: input } });
    const { content, isError } = await answer(id);
    assert.notEqual(isError, true, content[0].text);
    return JSON.parse(content[0].text);
  };
  assert.deepEqual(await call(2, "list_pods", {}), names);
  const { kinds } = await call(3, "counts", { pod: names[0] });
  assert.equal(
    kinds.find(({ kind }) => kind === "condition")?.records,
    count,
    JSON.stringify(kinds),
  );
  const ended = once(child, "exit");
  child.stdin.end();
  const late = wait(10_000, "late", { ref: false });
  assert.notEqual(await Promise.race([ended, late]), "late", "still running");
}

if (process.argv[2] === "--hold" || process.argv[2] === "--enter") {
  const pod = await openPod(process.argv[3], { app, store: keptStore });
  const session = await pod.session({ requestingPerson: pod.subject });
  const { written, refused } = await session.write.enter({
    id: `urn:uuid:${randomUUID()}`,
    records: [
      { kind: "condition", fields: { conditionName: "Entered by hand" } },
    ],
  });
  assert.notEqual(written, false, `refused: ${refused}`);
  if (process.argv[2] === "--enter") await pod.close();
  else {
    process.stdout.write("holding\n");
    setInterval(() => {}, 1000);
  }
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
  // Not past the 260 characters of a Windows path until #1591 is fixed.
  const pods = join(top, "Pods of the family", "a".repeat(60));
  await mkdir(pods, { recursive: true });
  const exported = join(top, "My export é (1).json");
  await exportTo(exported);

  const plain = join(pods, "Zoë's pod");
  await (await filled(plain, exported)).close();
  assert.ok(existsSync(storeOf(plain)), "the pod's store was not kept");
  step(
    `a pod in a long folder name with spaces and accents: ${RECORDS} records`,
  );

  // A sealed pod's files are written one by one: over a thousand here.
  const sealed = join(pods, "sealed");
  const key = newPodKey();
  await (await filled(sealed, exported, { key })).close();
  assert.ok(existsSync(storeOf(sealed)), "the sealed pod's store was not kept");
  await holds(sealed, RECORDS, { key });
  await assert.rejects(openPod(sealed, { app, key: newPodKey() }), Unopened);
  step("a sealed pod, opened again with its key and refused to another");

  const locked = join(pods, "locked");
  await (await openPod(locked, { app, secret: "six made up words" })).close();
  assert.equal(await checkSecret(locked, "six made up words"), true);
  assert.equal(await checkSecret(locked, "other words"), false);
  step("a pod sealed with words");

  await killedWhileOpen(plain, RECORDS + 1);
  step("a pod read while another process has it, and after that one is killed");

  await writtenUnderPermission(plain, RECORDS + 2);
  step("a pod written under Node's permission model");

  await writeFile(join(plain, "._pod.json"), "left by macOS");
  await writeFile(join(plain, ".DS_Store"), "left by macOS");
  await holds(plain, RECORDS + 2);
  step("a pod with the files macOS leaves in a folder");

  await served(pods, ["Zoë's pod", "locked", "sealed"].sort(), RECORDS + 2);
  step("cascade-mcp over the pods, ended with its input");

  // Windows refuses to remove a database still open, so one left open fails here.
  await removed(top);
  step("every database let go, and the folders removed");
}
