// `cascade-runtime/tools/node`: the reads `cascade-runtime/tools` runs over, for the pods of a folder on disk.
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { randomId, Refusal, Unopened } from "@cascade-runtime/runtime";
import { changeTools, findChanges } from "../changes.js";
import { checkInput } from "../check.js";
import { type AppPackage, openPod, tablesBeside } from "../index.js";
import type { KeepStore, Pod } from "../pod.js";
import type { Tables } from "../tables.js";
import { storeRows } from "../pod-tools.js";
import {
  CHANGE_TOOLS,
  citedLabChange,
  type PodReads,
  type TableLookups,
  unknownChangeTool,
} from "../pod-tools.js";
import { checkIri } from "../proposals.js";
import { proposedTurtle } from "../propose-tools.js";
import { enterTurtle, judgeTurtle } from "../turtle-writes.js";
import { checkProposal } from "./proposal-check.js";
import { acceptOptions } from "../options.js";

export { proposer } from "./proposer.js";
export { writer } from "./writer.js";
export { looker } from "./looker.js";

/** Where the pods are: their names, each opened by name, and the reference tables they are opened with. */
interface PodsHost {
  names(): Promise<string[]>;
  open(name: string): Promise<Pod>;
  tables?(): Promise<Pick<Tables, "about" | "variantClassification" | "held">>;
}

/**
 * The pods of a folder: each folder in it that holds something and is not hidden, as `.answers/` and `.tables/` are.
 * Each pod is opened keeping a store beside it (#1124), which the tools read; `options.store` says how it is kept. With
 * `options.app`, the package.json's name and version of the app the tools serve, each pod opens with it, and a write
 * the door files is made through it; with none, the tools write nothing.
 */
export function podsIn(
  folder: string,
  options: { store?: KeepStore; app?: AppPackage } = {},
): PodsHost {
  return {
    async names() {
      let entries;
      try {
        entries = await readdir(folder, { withFileTypes: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
      }
      const names: string[] = [];
      for (const entry of entries)
        if (
          entry.isDirectory() &&
          !entry.name.startsWith(".") &&
          (await readdir(join(folder, entry.name))).length > 0
        )
          names.push(entry.name);
      return names.sort();
    },
    open: (name) =>
      openPod(join(folder, name), {
        ...(options.store === undefined ? {} : { store: options.store }),
        ...(options.app === undefined ? {} : { app: options.app }),
      }),
    tables: () => tablesBeside(folder),
  };
}

/** Why a write cannot be made for `runner` on `pod`: it names no one, or no person the pod holds. */
function unrunnable(pod: Pod, runner: string | undefined): string | undefined {
  if (runner === undefined)
    return "no one is named as running this pod, and a write needs an author: give the `runner` option of podReads (`--runner` of cascade-mcp), the IRI of a person the pod holds";
  return pod.store.people().includes(runner)
    ? undefined
    : `the runner ${runner} is no person this pod holds: give the IRI of its subject or of a related person it holds`;
}

/**
 * The reads over the pods `host` gives, each pod opened once however many calls arrive together; `close()` closes
 * them. An encrypted pod is refused. The reference tables are read only with `options.tables`. A write the door files
 * is made by `options.runner`, the IRI the pod knows the person who runs it by, a person the pod holds: with none, or
 * one it does not hold, the write is refused before the door asks.
 * It is made on a session for that person, through the app the pod was opened with, and refused on a pod opened with
 * none.
 */
export function podReads(
  host: PodsHost,
  options: { tables?: boolean; runner?: string } = {},
): PodReads & { close(): Promise<void> } {
  acceptOptions("podReads", options, { tables: true, runner: true });
  if (options.runner !== undefined) checkIri(options.runner, "options.runner");
  const opened = new Map<string, Promise<Pod>>();

  /** The pod named, which must be one there is, opened once; a failed opening is forgotten. */
  async function podNamed(name: string): Promise<Pod> {
    let opening = opened.get(name);
    if (opening === undefined) {
      opening = (async () => {
        const names = await host.names();
        if (!names.includes(name))
          throw new Refusal(
            names.length === 0
              ? `there is no pod ${name}, and no pod at all`
              : `there is no pod ${name}; the pods are ${names.join(", ")}`,
          );
        return host.open(name);
      })();
      opened.set(name, opening);
      opening.catch(() => opened.delete(name));
    }
    try {
      return await opening;
    } catch (error) {
      if (error instanceof Unopened)
        throw new Refusal(
          `${name} is encrypted: these tools never open an encrypted pod, as its six words are the person's alone`,
        );
      throw error;
    }
  }

  return {
    async pods() {
      return { pods: (await host.names()).map((name) => ({ name })) };
    },
    async store({ pod }) {
      return (await podNamed(pod)).store;
    },
    async tool({ pod: name, tool: called, input = {} }) {
      unknownChangeTool(called);
      const pod = await podNamed(name);
      if (called !== "find_changes")
        return {
          value: await changeTools(pod)
            .find((each) => each.name === called)!
            .execute(input),
        };
      checkInput(
        CHANGE_TOOLS.find((each) => each.name === called)!.inputSchema,
        input,
      );
      const found = await findChanges(pod, input);
      return { value: found.map(citedLabChange), found };
    },
    async check({ pod: name, proposal }) {
      const pod = await podNamed(name);
      const unheld = unrunnable(pod, options.runner);
      if (unheld !== undefined) return { refused: unheld };
      return {
        ...(await checkProposal(pod, proposal)),
        ...(options.runner === undefined ? {} : { runner: options.runner }),
      };
    },
    async write({ pod: name, proposal, model }) {
      const pod = await podNamed(name);
      const unheld = unrunnable(pod, options.runner);
      if (unheld !== undefined) return { refused: unheld };
      const { refused } = await checkProposal(
        pod,
        proposal,
        model,
        options.runner,
      );
      if (refused !== undefined) return { refused };
      const turtle = proposedTurtle(proposal, {
        model,
        subject: pod.subject,
        ...(options.runner === undefined ? {} : { by: options.runner }),
        session: randomId(),
      });
      let session;
      try {
        session = await pod.session({
          requestingPerson: options.runner!,
        });
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        return { refused: error.message };
      }
      if (proposal.kind === "entry") {
        const entered = await enterTurtle(session, turtle);
        return {
          ...(entered.refused === undefined
            ? {}
            : { refused: entered.refused }),
          ...(entered.activity === undefined ? {} : { id: entered.activity }),
        };
      }
      const filed = await judgeTurtle(session, turtle);
      return {
        ...(filed.refused === undefined ? {} : { refused: filed.refused }),
        ...(filed.judgment === undefined ? {} : { id: filed.judgment }),
      };
    },
    ...(options.tables === true &&
      host.tables !== undefined && {
        async tables({ pod: name }): Promise<TableLookups> {
          const [pod, tables] = await Promise.all([
            podNamed(name),
            host.tables!(),
          ]);
          return {
            held: () => tables.held(),
            about: (codes) => tables.about(codes),
            variantClassification: (variant) =>
              tables.variantClassification(variant),
            agreement: () => pod.agreement(),
            ...storeRows(pod),
          };
        },
      }),
    async close() {
      const pods = await Promise.allSettled(opened.values());
      opened.clear();
      await Promise.allSettled(
        pods.flatMap((each) =>
          each.status === "fulfilled" ? [each.value.close()] : [],
        ),
      );
    },
  };
}
