import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { after, before, describe, it } from "node:test";
import {
  OxigraphStore,
  recordFromServerName,
  Shapes,
  type Triple,
} from "@cascade-runtime/runtime";
import {
  findRoot,
  type LocalVocabulary,
  localVocabulary,
} from "@cascade-runtime/runtime/node";
import { loadHospital } from "@the-cascade-protocol/sandbox/node";
import * as signingIn from "@the-cascade-protocol/sandbox/testing";
import { type ExportSource, openPod, type Pod } from "cascade-runtime";
import { STORE_TOOLS } from "cascade-runtime/tools";
import { JUDGE_VERDICTS } from "../src/api.generated.js";
import { shipped } from "../pack/notes.js";
import { settled } from "./settled.js";

const ROOT = findRoot(dirname(fileURLToPath(import.meta.url)));
const PACKAGE = join(ROOT, "packages", "cascade-runtime");
const GUIDE = join(PACKAGE, "guide", "AGENTS.md");
const KIT = "conformance/alex-rivera";
const ALEX = `${KIT}/scripted-input/alex`;
/** The exports `pickExport()` gives, in turn. */
const PICKED = ["x-e2", "x-e4", "x-e10", "x-e12"];
/** Patient A at Cascade North, as whom `openBrowser()` signs in. */
const A_NORTH = "pt-1001";
const HAD_MEMBER = "http://www.w3.org/ns/prov#hadMember";

interface Block {
  readonly heading: string;
  /** Its position among the blocks under that heading, from 1. */
  readonly position: number;
  readonly code: string;
}

/**
 * Each part of the guide, by its heading, and each block fenced as js in document order; a block fenced as ts is an
 * app's configuration, and one fenced as `js internal` writes through the runtime's internal path, each shown and not
 * run.
 */
function read(guide: string): {
  sections: Map<string, string[]>;
  blocks: Block[];
} {
  const sections = new Map<string, string[]>();
  const blocks: Block[] = [];
  let heading = "the guide's top";
  let fence: { language: string; lines: string[] } | undefined;
  for (const line of guide.split(/\r?\n/)) {
    if (fence !== undefined) {
      if (line.startsWith("```")) {
        assert.ok(
          ["js", "ts", "js internal"].includes(fence.language),
          `a block under "${heading}" is fenced as "${fence.language}", not js, js internal or ts`,
        );
        if (fence.language !== "js") {
          fence = undefined;
          continue;
        }
        const position =
          blocks.filter((block) => block.heading === heading).length + 1;
        blocks.push({ heading, position, code: fence.lines.join("\n") });
        fence = undefined;
      } else fence.lines.push(line);
      continue;
    }
    if (line.startsWith("```")) {
      fence = { language: line.slice(3).trim(), lines: [] };
      continue;
    }
    const titled = /^#{2,} (.*)$/.exec(line);
    if (titled) {
      heading = titled[1] ?? "";
      sections.set(heading, []);
    } else sections.get(heading)?.push(line);
  }
  assert.equal(fence, undefined, `a block under "${heading}" is never closed`);
  return { sections, blocks };
}

/** The name each item of a section's lists starts with, in backticks or bold. */
function itemsUnder(
  sections: Map<string, string[]>,
  heading: string,
): string[] {
  const lines = sections.get(heading);
  assert.ok(lines, `the guide has no section "${heading}"`);
  return lines
    .filter((line) => line.startsWith("- "))
    .map((line) => {
      const name = /^- (?:`([^`]+)`|\*\*([^*]+)\*\*)/.exec(line);
      assert.ok(
        name,
        `an item under "${heading}" starts with no name: ${line}`,
      );
      return name[1] ?? name[2] ?? "";
    });
}

function sorted(names: Iterable<string>): string[] {
  return [...new Set(names)].sort();
}

/**
 * `guide/AGENTS.md` ships in the package and tells a developer, or a coding agent, how to build an app on a pod, with
 * JavaScript examples and with templates, the Turtle an app fills in for what a person enters and judges. These checks
 * run the examples as one program and hold the guide's lists to the vocabulary, so what the guide says is true of this
 * build.
 * @rule conformance/alex-rivera/alex-rivera.feature P8
 * @rule conformance/alex-rivera/alex-rivera.feature P11
 * @rule conformance/alex-rivera/alex-rivera.feature P13
 * @rule conformance/alex-rivera/alex-rivera.feature P16
 * @rule conformance/alex-rivera/alex-rivera.feature P24
 * @rule conformance/alex-rivera/alex-rivera.feature P25
 */
describe("guide.test.ts", () => {
  describe("Building an app from the guide · guide/AGENTS.md", () => {
    let vocabulary: LocalVocabulary;
    let guide: { sections: Map<string, string[]>; blocks: Block[] };
    let ran: { code: number; stderr: string };
    let folder: string | undefined;
    let opened: Pod | undefined;
    let notTheirs: string;
    /** Larkspur's old and new asthma records, which the person says are not the same. */
    let notTheSame: readonly [string, string];
    /** The run of the guide's examples, made once by whichever group needs what they left. */
    let running: Promise<void> | undefined;

    /** The pod the examples left, opened only when they all ran: a missing folder would open as a new, empty pod. */
    function examplesPod(): Pod {
      assert.ok(
        opened,
        "the guide's examples did not all run, so no pod is read",
      );
      return opened;
    }

    /** What the examples showed the person, as `{ example, ...}` lines of JSON on standard error. */
    function shownBy<T extends object>(
      example: string,
      key: string,
    ): ({ example: string } & T)[] {
      return ran.stderr
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line) as { example: string } & T)
        .filter((one) => one.example === example && key in one);
    }

    /** The profile a judgment of Alex's kit names. */
    async function profileOf(judgment: string): Promise<string> {
      const triples = await new OxigraphStore().parse(
        await readFile(
          join(
            vocabulary.files.folder,
            ...`${ALEX}/judgments/${judgment}.ttl`.split("/"),
          ),
        ),
        `file:///${judgment}.ttl`,
      );
      const member = triples.find(([, p]) => p.value === HAD_MEMBER)?.[2].value;
      assert.ok(member, `${judgment} names no member`);
      return member;
    }

    /** A hospital's record in Alex's kit, by its handle. */
    async function recordOf(handle: string): Promise<string> {
      const { records } = JSON.parse(
        await readFile(
          join(
            vocabulary.files.folder,
            ...`${KIT}/expected/handles.json`.split("/"),
          ),
          "utf8",
        ),
      ) as {
        records: Record<
          string,
          { server?: string; type?: string; id?: string }
        >;
      };
      const { server, type, id } = records[handle] ?? {};
      assert.ok(server && type && id, `${handle} is no hospital's record`);
      return recordFromServerName(server, type, id);
    }

    /** The module the guide's blocks make, in order, after the stand-ins for the person. */
    function examples(blocks: readonly Block[]): string {
      const exports = PICKED.map((name) =>
        join(
          vocabulary.files.folder,
          ...`${ALEX}/downloads/${name}/apple_health_export`.split("/"),
        ),
      );
      const prelude = `import { writeSync as __writeSync } from "node:fs";
import { answerSignIn as __answerSignIn } from "@the-cascade-protocol/sandbox/testing";
let __example = "the stand-ins, before any example";
process.on("exit", (code) => {
  if (code !== 0) __writeSync(2, \`\\nThe example that failed: \${__example}\\n\`);
});
const __exports = ${JSON.stringify(exports)};
function pickExport() {
  const picked = __exports.shift();
  if (picked === undefined) throw new Error("pickExport() was called more often than the test has exports");
  return picked;
}
/**
 * The person, in their browser, signs in at North as patient A and presses Allow, on the page the app's server answers
 * with the example's \`demoHospitals\`.
 */
function openBrowser(authorize) {
  return __answerSignIn(demoHospitals, authorize, ${JSON.stringify(A_NORTH)});
}
async function askPerson(question, shown) {
  process.stderr.write(\`\${JSON.stringify({ example: __example, asked: shown })}\\n\`);
  const said = JSON.stringify(shown);
  if (said.includes(${JSON.stringify(notTheirs)})) return false;
  return !${JSON.stringify(notTheSame)}.every((record) => said.includes(record));
}
async function showPerson(shown) {
  process.stderr.write(\`\${JSON.stringify({ example: __example, shown })}\\n\`);
}
`;
      return [
        prelude,
        ...blocks.map(
          ({ heading, position, code }) =>
            `__example = ${JSON.stringify(`"${heading}", example ${position}`)};\n${code}`,
        ),
      ].join("\n");
    }

    /** Runs every example once, as one program in a child process, and opens the pod it left. */
    function runExamples(): Promise<void> {
      running ??= (async () => {
        const module = join(ROOT, "build", "guide", "examples.mjs");
        await mkdir(dirname(module), { recursive: true });
        await writeFile(module, examples(guide.blocks));
        folder = await mkdtemp(join(tmpdir(), "cascade-guide-"));
        await writeFile(
          join(folder, "cascade-runtime.json"),
          JSON.stringify({ tables: { checkOnOpen: false } }),
        );
        ran = await promisify(execFile)(process.execPath, [module], {
          cwd: folder,
          timeout: 300_000,
          maxBuffer: 64 * 1024 * 1024,
        }).then(
          ({ stderr }) => ({ code: 0, stderr }),
          (error: { code?: number; stderr?: string }) => ({
            code: error.code ?? -1,
            stderr: error.stderr ?? String(error),
          }),
        );
        if (ran.code === 0)
          opened = await openPod(join(folder, "pods", "mine"));
      })();
      return running;
    }

    before(async () => {
      vocabulary = await localVocabulary(ROOT);
      notTheirs = await profileOf("J22");
      notTheSame = [
        await recordOf("H2O-CON-ASTHMA"),
        await recordOf("H2F-CON-ASTHMA"),
      ];
      guide = read(await readFile(GUIDE, "utf8"));
    });

    after(async () => {
      await opened?.close();
      if (folder === undefined) return;
      if (opened !== undefined) await settled(join(folder, "pods"));
      await rm(folder, { recursive: true, force: true });
    });

    describe("given the guide's `js` examples, run in order as one program", () => {
      before(runExamples);

      it("runs every example to the end", () => {
        assert.equal(
          ran.code,
          0,
          `the guide's examples stopped: ${ran.stderr.split("\n").slice(-30).join("\n")}`,
        );
      });

      it("shows the person how many records a second import of the same export already had, and nothing new for the first", () => {
        const lines = shownBy<{ shown: unknown }>(
          '"Bring in an export", example 1',
          "shown",
        ).filter(({ shown }) => typeof shown === "string");
        assert.deepEqual(
          lines.map(({ shown }) => shown),
          ["Nothing new: you already had these 9"],
        );
      });

      it("asks the person once before the hospital example imports, showing one source that holds none of the subject's records yet", async () => {
        const { hospital } = await loadHospital("cascade-north");
        const looked = shownBy<{ asked: unknown }>(
          '"Connect to a hospital", example 1',
          "asked",
        );
        assert.equal(looked.length, 1, "the hospital example asked nothing");
        const sources = looked[0]!.asked as ExportSource[];
        assert.deepEqual(
          sources.map(({ server, holdsSubjectsRecords }) => ({
            server,
            holdsSubjectsRecords,
          })),
          [{ server: hospital.fhirBase, holdsSubjectsRecords: false }],
        );
      });

      it("files each record the Enter example enters, a medication by its `drugName` among them, and shows the person no refusal", () => {
        assert.deepEqual(
          shownBy<{ shown: unknown }>(
            '"Enter what the person wrote", example 1',
            "shown",
          ),
          [],
        );
        const drugs = examplesPod()
          .store.entries({ kind: "medication", fields: ["drugName"] })
          .items.map(({ drugName }) => drugName);
        assert.ok(drugs.includes("Lisinopril 10 mg tablet"), String(drugs));
      });

      it("leaves a pod that conforms to the vocabulary's shapes", async () => {
        const pod = examplesPod();
        const at = join(folder!, "pods", "mine");
        const store = new OxigraphStore();
        const triples: Triple[] = [];
        for (const entry of await readdir(at, {
          recursive: true,
          withFileTypes: true,
        })) {
          if (!entry.isFile() || !entry.name.endsWith(".ttl")) continue;
          const path = join(entry.parentPath, entry.name)
            .slice(at.length + 1)
            .split(/[\\/]/)
            .join("/");
          triples.push(
            ...(await store.parse(
              await readFile(join(at, ...path.split("/"))),
              pod.address + path,
            )),
          );
        }
        assert.ok(triples.length > 0);
        const shapes = await Shapes.read(
          vocabulary.files,
          () => new OxigraphStore(),
        );
        assert.deepEqual(await shapes.resultLines(triples), []);
      });
    });

    describe("given the guide's lists", () => {
      it("tells a script with no browser to sign in at a demo hospital with the `answerSignIn` the sandbox's testing module exports", () => {
        const connecting = guide.sections
          .get("Connect to a hospital")!
          .join("\n");
        assert.equal(typeof signingIn.answerSignIn, "function");
        assert.match(connecting, /\banswerSignIn\b/);
        assert.ok(connecting.includes("@the-cascade-protocol/sandbox/testing"));
      });

      it("lists under The model's tools exactly the store's tools, under What a pod holds exactly the vocabulary's kinds of record, and under Judge exactly the verdicts the schema's arms take", () => {
        const { sections } = guide;
        assert.deepEqual(
          sorted(itemsUnder(sections, "The model's tools")),
          sorted(STORE_TOOLS.map(({ name }) => name)),
        );
        assert.deepEqual(
          sorted(itemsUnder(sections, "What a pod holds")),
          sorted(vocabulary.layout.kinds.flatMap(({ title }) => title ?? [])),
        );
        const taken = /`verdict` is ((?:`\w+`(?:, | or )?)+);/.exec(
          (sections.get("Judge") ?? []).join(" ").replace(/\s+/g, " "),
        );
        assert.deepEqual(
          sorted(
            [...(taken?.[1] ?? "").matchAll(/`(\w+)`/g)].map((m) => m[1]!),
          ),
          sorted(JUDGE_VERDICTS),
        );
      });

      it("gives, packed, as the line that installs cascade-reference-tables, the build the package was tested with", async () => {
        const address =
          "https://github.com/the-cascade-protocol/cascade-reference-tables/releases/download/package-builds/cascade-reference-tables-0.0.0-commit-1.tgz";
        const packed = shipped(
          await readFile(GUIDE, "utf8"),
          "https://example.org/cascade-runtime.tgz",
          [{ name: "cascade-reference-tables", address, file: "" }],
        ).split("\n");
        const install = packed.indexOf(`npm install --save-exact ${address}`);
        assert.ok(install > 0, "the packed guide does not install the tables");
        assert.match(packed.slice(0, install).join("\n"), /\bbuilders\b[^#]*$/);
      });
    });
  });
});
