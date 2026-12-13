// A host for PodApi's tests that is no runtime and holds no pod: the pods are a table the test writes, and every call
// the host and its pods are given is recorded. It answers what the table says and nothing it is not told, so a test
// reads what PodApi asked of the host, and what it did with the answer.
import { Unopened } from "@cascade-runtime/runtime";
import type { PodHost } from "../../src/app/pod-api.js";
import type { Pod } from "../../src/pod.js";
import type { Session } from "../../src/session.js";
import { withTurtleWrites } from "../../src/turtle-writes.js";

type Told = (...args: never[]) => unknown;

/** What the host says of one pod. A pod the table has no entry for is not there; opening its name makes it, as a folder does. */
export interface PodTable {
  /** The title the host keeps for the pod. */
  title?: string;
  /** Whether the pod says it was given a title; by default, when it has one. */
  titled?: boolean;
  /** Set when the pod is encrypted: it opens only with these words. */
  secret?: string;
  /** The table versions the pod names that the app does not hold. */
  unheld?: readonly string[];
  /** What the pod's open of newer tables settles to. */
  opened?: Promise<unknown>;
  /**
   * What the pod answers `look` and `match`, given what it was asked, `import` and `connect` too, on the pod's own call
   * for a host that gives no session and on the host's session for the pod (a `refused` answered as a write that wrote
   * nothing), and `judge`, the body of a `judge` written on the session, which answers `{ judgment }` unless it is
   * told another answer, or throws.
   */
  look?: Told;
  import?: Told;
  match?: Told;
  judge?: Told;
  connect?: Told;
  /** Any other method of the pod: what it answers. */
  other?: Record<string, Told>;
}

/** One call the host or one of its pods was given, in order: `on` is `pods.open`, `pod.look` and so on. */
export interface Call {
  on: string;
  pod?: string;
  args: unknown[];
}

export interface StandInOptions {
  /** What the host's `tables()` gives; each ask is a call. */
  tables?: unknown;
  /** The host's `tables()` throws this. */
  tablesFail?: Error;
  hospitals?: PodHost["hospitals"];
  world?: PodHost["world"];
  opensEncrypted?: boolean;
  /** The sample pods, copied to a pod of their name. */
  samples?: string[];
  /** The pods `restore` puts back. */
  restores?: string[];
  checked?: unknown;
  /** Unless false, the host gives a session for each pod, on which the pod API's writes are made. */
  writes?: boolean;
}

/** Holds each opening that is given words until `release()`; `started(n)` resolves once `n` such openings have begun. */
export interface Hold {
  release(): void;
  started(n: number): Promise<void>;
}

export function standIn(
  table: Record<string, PodTable> = {},
  options: StandInOptions = {},
) {
  const calls: Call[] = [];
  const record = (on: string, args: unknown[] = [], pod?: string) => {
    calls.push({ on, args, ...(pod !== undefined && { pod }) });
  };
  let hold: {
    gate: Promise<void>;
    begun: number;
    waiters: [number, () => void][];
  };
  let release: () => void = () => undefined;
  const sessions = new WeakMap<Pod, Session>();

  /**
   * What `nodeHost` does with words that are blank: it throws a plain `Error`, not an `Unopened`, for none at all and for
   * spaces given to a pod whose words are not spaces. A pod made with spaces for words opens with them.
   */
  const blank = (secret: string, kept: string) => {
    if (secret === "" || (secret.trim() === "" && kept.trim() !== ""))
      throw new Error("Password must be specified");
  };

  const told = (entry: PodTable, name: string, method: keyof PodTable) => {
    const answer = entry[method] as Told | undefined;
    return (...args: unknown[]) => {
      record(`pod.${method}`, args, name);
      return (answer as ((...a: unknown[]) => unknown) | undefined)?.(...args);
    };
  };

  function podOf(name: string, entry: PodTable): Pod {
    const looked = told(entry, name, "look");
    const imported = told(entry, name, "import");
    const matched = told(entry, name, "match");
    const connected = told(entry, name, "connect");
    const bringing =
      (on: "import" | "connect", none: object) =>
      async (...args: unknown[]) => {
        record(`session.${on}`, args, name);
        const answer = (
          entry[on] as ((...a: unknown[]) => unknown) | undefined
        )?.(...args);
        const done = ((await answer) ?? none) as { refused?: string };
        return done.refused === undefined
          ? done
          : { written: false, refused: done.refused };
      };
    const listed = (on: string) => async () => {
      record(on, [], name);
      return [];
    };
    const other = (method: string) => entry.other?.[method] as Told | undefined;
    const pod = {
      address: `urn:test:${name}/`,
      subject: `urn:test:${name}/subject`,
      owner: `urn:test:${name}/owner#me`,
      encrypted: entry.secret !== undefined,
      get titled() {
        return entry.titled ?? entry.title !== undefined;
      },
      head: undefined,
      // A reference is its kind and the name: a profile's `patient-profile:<iri>`, the subject's `person:<iri>`, and
      // a person's too for each name `other.related` gives.
      refs: {
        of: (iri: string) =>
          `${iri === `urn:test:${name}/subject` || (other("related")?.() as string[] | undefined)?.includes(iri) ? "person" : "patient-profile"}:${iri}`,
      },
      // A store that holds no entry, for the reads PodApi makes of the pod's medications and labs, and its counts; its
      // review is `other.review`'s.
      store: {
        medicationHistory: () => [],
        labResults: () => [],
        counts: () => [],
        review: () => other("review")?.() ?? [],
      },
      opened: entry.opened ?? Promise.resolve(undefined),
      unheldTableVersions: async () => {
        record("pod.unheldTableVersions", [], name);
        return [...(entry.unheld ?? [])];
      },
      joinedBy: listed("pod.joinedBy"),
      medicationClasses: async () => {
        record("pod.medicationClasses", [], name);
        return (other("medicationClasses")?.() ?? []) as never;
      },
      panelResults: async (panel: string) => {
        record("pod.panelResults", [panel], name);
        return (other("panelResults")?.(panel as never) ?? []) as never;
      },
      agreement: async () => {
        record("pod.agreement", [], name);
        return (other("agreement")?.() ?? []) as never;
      },
      look: async (files: unknown) => (await looked(files)) ?? [],
      import: async (files: unknown, importOptions: unknown) =>
        (await imported(files, importOptions)) ?? {
          wrote: [],
          claimedProfiles: [],
          unclaimedProfiles: [],
          disclaimedProfiles: [],
          heldBackProfiles: [],
        },
      match: async (activity?: unknown) => (await matched(activity)) ?? {},
      connect: async (files: unknown) => (await connected(files)) ?? {},
      retitle: async (title: string) => {
        record("pod.retitle", [title], name);
        entry.title = title;
        entry.titled = true;
      },
      close: async () => {
        record("pod.close", [], name);
      },
    };
    const opened = pod as unknown as Pod;
    sessions.set(
      opened,
      withTurtleWrites(
        {
          requestingPerson: pod.owner,
          app: "pkg:npm/stand-in@0.0.0",
          write: {
            enter: async (body: unknown) => {
              record("session.write.enter", [body], name);
              return {
                records: [
                  {
                    ref: "condition@r:000000000000",
                    version: "condition@v:000000000000",
                    entry: "condition@e:000000000000",
                  },
                ],
              };
            },
            judge: async (body: unknown) => {
              record("session.write.judge", [body], name);
              return (
                (await (
                  entry.judge as ((body: unknown) => unknown) | undefined
                )?.(body)) ?? { judgment: "judgment:000000000000" }
              );
            },
            annotate: async (body: unknown) => {
              record("session.write.annotate", [body], name);
              return { annotation: "annotation:000000000000" };
            },
            retract: async (body: unknown) => {
              record("session.write.retract", [body], name);
              return { retracted: "annotation:000000000000" };
            },
          },
          import: bringing("import", {
            wrote: [],
            claimedProfiles: [],
            unclaimedProfiles: [],
            disclaimedProfiles: [],
            heldBackProfiles: [],
            profiles: [],
            unchanged: 0,
          }),
          connect: bringing("connect", { wrote: [] }),
        } as unknown as Session,
        {
          enter: () => Promise.reject(new Error("the stand-in enters nothing")),
          judge: () =>
            Promise.reject(new Error("the stand-in judges nothing in Turtle")),
        },
      ),
    );
    return opened;
  }

  const host = {
    pods: {
      names: async () => {
        record("pods.names");
        return Object.keys(table)
          .filter((name) => !name.startsWith("."))
          .sort();
      },
      title: async (name: string) => {
        record("pods.title", [name]);
        return table[name]?.title;
      },
      open: async (
        name: string,
        opening?: { title?: string; secret?: string },
      ) => {
        record("pods.open", [name, opening]);
        if (opening?.secret !== undefined && hold !== undefined) {
          hold.begun += 1;
          for (const [n, done] of hold.waiters) if (n <= hold.begun) done();
          await hold.gate;
        }
        const there = table[name];
        if (opening?.secret !== undefined) {
          if (there !== undefined && there.secret === undefined)
            throw new Unopened(
              "not encrypted",
              "the stand-in's pod is not encrypted",
            );
          blank(opening.secret, there?.secret ?? opening.secret);
        }
        const entry = (table[name] ??= {
          ...(opening?.title !== undefined && { title: opening.title }),
          ...(opening?.secret !== undefined && { secret: opening.secret }),
        });
        if (entry.secret !== undefined && opening?.secret !== entry.secret)
          throw new Unopened(
            opening?.secret === undefined
              ? "secret needed"
              : "incorrect secret",
            "the stand-in's pod is encrypted",
          );
        return podOf(name, entry);
      },
      checkSecret: async (name: string, secret: string) => {
        record("pods.checkSecret", [name, secret]);
        const kept = table[name]?.secret;
        if (kept === undefined)
          throw new Unopened(
            "not encrypted",
            "the stand-in's pod is not encrypted",
          );
        blank(secret, kept);
        return kept === secret;
      },
      remove: async (
        names: readonly string[],
        removing?: { all?: boolean },
      ) => {
        record("pods.remove", [names, removing]);
        for (const name of names) delete table[name];
      },
    },
    ...(options.samples !== undefined && {
      samples: options.samples,
      copySample: async (name: string) => {
        record("copySample", [name]);
        table[name] ??= {};
        return podOf(name, table[name]!);
      },
    }),
    ...(options.restores !== undefined && {
      restore: async () => {
        record("restore");
        for (const name of options.restores!) table[name] ??= {};
        return options.restores!;
      },
    }),
    tables: async () => {
      record("tables");
      if (options.tablesFail !== undefined) throw options.tablesFail;
      return options.tables;
    },
    checkTables: async () => {
      record("checkTables");
      return options.checked ?? [];
    },
    opensEncrypted: options.opensEncrypted ?? true,
    ...(options.hospitals !== undefined && { hospitals: options.hospitals }),
    ...(options.world !== undefined && { world: options.world }),
    ...(options.writes !== false && {
      session: async (pod: Pod) => sessions.get(pod),
    }),
  } as unknown as PodHost;

  return {
    host,
    table,
    calls,
    /** The calls named `on`, of the pod `pod` when one is given. */
    of: (on: string, pod?: string) =>
      calls.filter(
        (call) => call.on === on && (pod === undefined || call.pod === pod),
      ),
    /** Holds every opening that is given words until `release()`. */
    holding(): Hold {
      const gate = new Promise<void>((done) => (release = done));
      hold = { gate, begun: 0, waiters: [] };
      return {
        release: () => release(),
        started: (n) =>
          new Promise<void>((done) => {
            if (hold.begun >= n) done();
            else hold.waiters.push([n, done]);
          }),
      };
    },
  };
}
