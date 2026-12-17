import "./offline-git.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configureTables } from "cascade-runtime";

configureTables({ checkOnOpen: false });

/**
 * The tables' version files are shared by every pods folder of the user, so a test process keeps them in a folder of its
 * own, removed when it ends, and never in the user's: `CASCADE_TABLES_STORE`, which a process the test starts inherits.
 */
if (process.env.CASCADE_TABLES_STORE === undefined) {
  const store = mkdtempSync(join(tmpdir(), "cascade-tables-store-"));
  process.env.CASCADE_TABLES_STORE = store;
  process.once("exit", () => {
    rmSync(store, { recursive: true, force: true });
  });
}

/**
 * With `CASCADE_TEST_OFFLINE=1`, which `scripts/test.mjs` sets, no test reaches the network: a git call
 * that names a URL, and a request to any host but this machine, fail at once saying so (a test that stubs `fetch` itself
 * still can). An adapter is the built module of its checkout beside this one, or the build of it already in the cache. A
 * job that installs the package fetches the components it has no checkout of, so it leaves the variable unset and
 * nothing here applies.
 */
const offline = process.env.CASCADE_TEST_OFFLINE === "1";

if (offline) process.env.GIT_TERMINAL_PROMPT = "0";

const real = globalThis.fetch;
if (offline)
  globalThis.fetch = (input, init) => {
    const address = new URL(
      typeof input === "string" || input instanceof URL ? input : input.url,
    );
    if (!["localhost", "127.0.0.1", "[::1]"].includes(address.hostname))
      throw new Error(
        `a test asked ${address.href}: tests run offline (packages/cascade-runtime/test/offline-main.ts). Stub fetch, or use a local file`,
      );
    return real(input, init);
  };
