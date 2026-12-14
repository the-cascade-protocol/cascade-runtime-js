import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { compiledTests, suiteOptions } from "./test-files.mjs";

/**
 * Runs the compiled tests of every package, `node scripts/test.mjs [node:test options]`. The options go to
 * `node --test`, after the ones `suiteOptions()` adds: a cap on the files run at once, a timeout, and no run of the
 * conformance command unless `CASCADE_CONFORMANCE_REPORT` names a report.
 */
const forwarded = process.argv.slice(2);
const compiled = compiledTests();

// With no file named, `node --test` runs every test file it finds, not none.
if (compiled.length === 0) {
  process.stdout.write("No test file to run.\n");
  process.exit(0);
}

const missing = compiled.filter((path) => !existsSync(path));
if (missing.length > 0) {
  process.stderr.write(
    `No compiled test for ${missing.length} listed source(s):\n${missing.join("\n")}\n`,
  );
  process.exit(1);
}

// A plain `npm install` puts the committed builds of the tables and the sandbox back over the picked ones without a
// word, so every run says which it is on.
try {
  const { testedLine } = await import(
    pathToFileURL(
      join("packages", "cascade-runtime", "dist", "pack", "tested.js"),
    ).href
  );
  process.stdout.write(`${await testedLine(process.cwd())}\n`);
} catch (error) {
  process.stdout.write(`Builds under test: not read: ${error.message}\n`);
}

// The suite reaches no network, so each adapter's built module is found now: in its checkout, or downloaded into the
// cache. One that cannot be found is said here, and the tests that read it say so again.
try {
  const { checkouts } = await import(
    pathToFileURL(
      join("packages", "runtime", "dist", "src", "node", "components.js"),
    ).href
  );
  const components = await checkouts(process.cwd(), (line) =>
    process.stdout.write(`${line}\n`),
  );
  for (const adapter of components.config.adapters)
    await components.adapter(adapter);
} catch (error) {
  process.stdout.write(`Adapters: not found: ${error.message}\n`);
}

const run = spawnSync(
  process.execPath,
  [
    "--import",
    pathToFileURL(
      join("packages", "cascade-runtime", "dist", "test", "offline.js"),
    ).href,
    "--test",
    ...suiteOptions(forwarded),
    ...forwarded,
    ...compiled,
  ],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      CASCADE_TEST_OFFLINE: process.env.CASCADE_TEST_OFFLINE ?? "1",
      // The build the suite runs on: the WebAssembly build, which runs everywhere, unless one is named.
      CASCADE_OXIGRAPH: process.env.CASCADE_OXIGRAPH ?? "wasm",
    },
  },
);
if (run.error) throw run.error;
process.exitCode = run.status ?? 1;
