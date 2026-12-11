#!/usr/bin/env node
// `cascade-mcp --pods <folder>`: an MCP server on stdio over the pods in the folder, for Claude Desktop, VS Code or any
// MCP client to start. stdout is the protocol; what it says of itself goes to stderr.
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { argv, execPath, exit, stderr, stdin, stdout } from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { configureTables } from "cascade-runtime";
import { podReads, podsIn } from "cascade-runtime/tools/node";
import { podServer } from "./server.js";

const USAGE = `usage: cascade-mcp --pods <folder> [--check-tables] [--runner <iri>] [--settings]

  --pods <folder>   the folder whose folders are the pods, as an app keeps them
  --runner <iri>    the person who runs the pods, by the IRI the pods know them by, one the pods hold: a write a
                    model proposes is theirs, and they are the one asked to say yes; without it, or with a
                    person the pods do not hold, a write is refused
  --settings        print the block for Claude Desktop's claude_desktop_config.json, with absolute paths, and
                    start no server
  --check-tables    check the reference tables' feeds for newer tables when the first pod opens (a network call),
                    and offer reference_table_checks' rows; without it, the tables the folder holds are used as
                    they are, and reference_table_checks says the tables are off
`;

function refuse(message: string): never {
  stderr.write(`${message}\n\n${USAGE}`);
  exit(2);
}

let values;
try {
  ({ values } = parseArgs({
    args: argv.slice(2),
    options: {
      pods: { type: "string" },
      "check-tables": { type: "boolean", default: false },
      settings: { type: "boolean", default: false },
      runner: { type: "string" },
      help: { type: "boolean", default: false },
    },
  }));
} catch (error) {
  refuse((error as Error).message);
}
if (values.help) {
  stderr.write(USAGE);
  exit(0);
}
if (values.pods === undefined) refuse("give the pods' folder with --pods");
const folder = resolve(values.pods);
if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory())
  refuse(`${folder} is no folder`);
const runner = values.runner;
if (runner !== undefined) {
  try {
    void podReads(podsIn(folder), { runner }).close();
  } catch {
    refuse(`--runner is no IRI: ${runner}`);
  }
}

if (values.settings) {
  stderr.write(
    "warning: a hosted model is sent what the tools return, so give it only pods you are content to share with it\n",
  );
  const args = [fileURLToPath(import.meta.url), "--pods", folder];
  if (values["check-tables"]) args.push("--check-tables");
  if (runner !== undefined) args.push("--runner", runner);
  const block = { mcpServers: { cascade: { command: execPath, args } } };
  stdout.write(`${JSON.stringify(block, null, 2)}\n`, () => exit(0));
} else {
  serve(folder, values["check-tables"], runner);
}

function serve(pods: string, checkTables: boolean, runner?: string): void {
  configureTables({ checkOnOpen: checkTables });
  // A write a model proposes is made through this server, as its package.json names it (#1279).
  const app = JSON.parse(
    readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
  ) as { name: string; version: string };
  const reads = podReads(podsIn(pods, { app }), {
    tables: checkTables,
    ...(runner === undefined ? {} : { runner }),
  });
  const serving = serveStdio(() => podServer(reads));

  stdin.on("close", async () => {
    await serving.close();
    await reads.close();
    exit(0);
  });
}
