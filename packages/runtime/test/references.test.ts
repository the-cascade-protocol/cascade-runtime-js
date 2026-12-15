import assert from "node:assert/strict";
import { before, describe, it, mock } from "node:test";
import { type Files, MemoryFiles, readText } from "../src/files.js";
import { Graph } from "../src/graph.js";
import { OxigraphStore } from "../src/oxigraph-store.js";
import { iri, type Triple } from "../src/rdf.js";
import {
  CODES,
  linesAbout,
  reasonLabels,
  References,
  RULE_LIST,
  rowsByCode,
  tableTerms,
  type TableTerms,
} from "../src/references.js";
import { CASCADE, Refusal } from "../src/step.js";
import { vocabulary } from "./vocabulary.js";

const RECORDS = "ontologies/cascade.ttl";
const RDFS_LABEL = "http://www.w3.org/2000/01/rdf-schema#label";
const URI_SPACE = "http://rdfs.org/ns/void#uriSpace";
const PAGE_TEMPLATE = `${CASCADE}codePageUrlTemplate`;
const newStore = (): OxigraphStore => new OxigraphStore();

/**
 * Reference tables are a folder: `references.ttl`, the list of each series and its versions, and one file of rows for each
 * version. `References` reads them for the matcher, and `tableTerms` reads from the vocabulary which code systems there
 * are and how each kind of table is found by code.
 */
describe("Reading reference tables from a folder · References.of(), References.rows(), tableTerms(), linesAbout()", () => {
  describe("References.rows(version)", () => {
    const folder = "runtime/scripted-input/hana/tables/app/";
    let files: Awaited<ReturnType<typeof vocabulary>>;
    let empty: References;
    let shared: References;
    let story: MemoryFiles;
    let rules: string;

    const ruleCount = async (rows: Promise<Triple[]>) =>
      new Graph(await rows).subjects(
        "http://www.w3.org/1999/02/22-rdf-syntax-ns#type",
        iri(`${CASCADE}RuleListRow`),
      ).length;
    const refusal = (pattern: RegExp) => (error: unknown) =>
      error instanceof Refusal && pattern.test(error.message);
    const references = () => References.of(story, folder, newStore, files);

    before(async () => {
      files = await vocabulary();
      const source = new MemoryFiles("https://story.example/");
      await source.write(
        "references/references.ttl",
        new TextEncoder().encode(""),
      );
      empty = await References.of(source, "references/", newStore);
      story = new MemoryFiles(files.iri);
      await story.write(
        `${folder}references.ttl`,
        (await files.read(`${RULE_LIST}references.ttl`)) ?? new Uint8Array(),
      );
      shared = await references();
      rules = shared.fallback(await shared.ruleList());
    });

    it("throws Refusal for a version whose name gives no file name", async () => {
      for (const version of [
        "https://example.org/tables/v2",
        "ni:///sha-256;not*base64",
      ])
        await assert.rejects(empty.rows(version), refusal(/./), version);
    });

    it("throws Refusal, naming the folder, for a version the folder has no file of", async () => {
      await assert.rejects(
        shared.rows("urn:uuid:0b6f2c1e-9d4a-4e7b-8c3f-5a1d2e6b7f90"),
        refusal(
          /runtime\/scripted-input\/hana\/tables\/app\/ holds no rows for/,
        ),
      );
    });

    it("returns a rule list version's rows from the vocabulary when the folder has no file of it", async () => {
      assert.ok((await ruleCount((await references()).rows(rules))) > 0);
    });

    it("returns the folder's own file of that version when it has one", async () => {
      const own = new MemoryFiles(files.iri);
      for (const path of await story.list(""))
        await own.write(path, (await story.read(path)) ?? new Uint8Array());
      await own.write(
        `${folder}${rules.slice("urn:uuid:".length)}.ttl`,
        new TextEncoder().encode(""),
      );
      assert.equal(
        await ruleCount(
          (await References.of(own, folder, newStore, files)).rows(rules),
        ),
        0,
      );
    });
  });

  describe("reasonLabels(vocabulary, newStore)", () => {
    it("gives two Files that open the same ontology at one address the same labels, parsed once", async () => {
      const files = await vocabulary();
      const opened = (): Files =>
        Object.assign(Object.create(files) as Files, {
          iri: "https://labels.example/vocabulary/",
          read: (path: string) => files.read(path),
        });
      const [first, second] = [
        await reasonLabels(opened(), newStore),
        await reasonLabels(opened(), newStore),
      ];
      assert.ok(first.size > 0, "the vocabulary gives left-out reasons");
      assert.equal(second, first);
    });

    it("gives a vocabulary whose ontology differs at the same address its own labels", async () => {
      const files = await vocabulary();
      const address = "https://labels-changed.example/vocabulary/";
      const at = (text: string): Files =>
        Object.assign(Object.create(files) as Files, {
          iri: address,
          read: async (path: string) =>
            path === RECORDS
              ? new TextEncoder().encode(text)
              : files.read(path),
        });
      const original = await readText(files, RECORDS);
      const [reason, label] =
        [...(await reasonLabels(files, newStore))][0] ?? [];
      assert.ok(reason !== undefined && label !== undefined);
      const changed = original.replaceAll(
        `"${label}"@en`,
        `"${label} changed"@en`,
      );
      assert.notEqual(changed, original);
      assert.equal(
        (await reasonLabels(at(original), newStore)).get(reason),
        label,
      );
      assert.equal(
        (await reasonLabels(at(changed), newStore)).get(reason),
        `${label} changed`,
      );
    });
  });

  describe("linesAbout(text, subject)", () => {
    it("returns the subject's lines of sorted N-Triples, wherever they stand, and none for a subject with no line", () => {
      const subjects = ["a", "a/b", "ab", "b", "c"];
      const lines = subjects
        .flatMap((subject) => [
          `<${subject}> <p> "1" .`,
          `<${subject}> <q> "2" .`,
        ])
        .sort();
      for (const text of [`${lines.join("\n")}\n`, lines.join("\n")])
        for (const subject of [...subjects, "", "a/", "aa", "d", "0"])
          assert.deepEqual(
            linesAbout(text, subject),
            lines.filter((line) => line.startsWith(`<${subject}> `)),
            subject,
          );
    });
  });

  describe("tableTerms(vocabulary)", () => {
    let registered: {
      iri: string;
      label: string | undefined;
      uriSpace: string | undefined;
      pageTemplate?: string;
    }[];
    let terms: TableTerms;

    before(async () => {
      const files = await vocabulary();
      const registry = new Graph(
        await newStore().parse(
          await readText(files, RECORDS),
          files.iri + RECORDS,
        ),
      );
      registered = registry
        .subjects(
          "http://www.w3.org/1999/02/22-rdf-syntax-ns#type",
          iri(`${CASCADE}CodeSystem`),
        )
        .map((system) => {
          const template = registry.objects(system, PAGE_TEMPLATE)[0]?.value;
          return {
            iri: system.value,
            label: registry.objects(system, RDFS_LABEL)[0]?.value,
            uriSpace: registry.objects(system, URI_SPACE)[0]?.value,
            ...(template && { pageTemplate: template }),
          };
        });
      terms = await tableTerms(files, newStore);
    });

    it("returns a code system for each one the vocabulary registers, with its label and its URI space", () => {
      assert.ok(registered.length > 0);
      assert.deepEqual(
        [...terms.codeSystems].sort((a, b) => (a.iri < b.iri ? -1 : 1)),
        registered.sort((a, b) => (a.iri < b.iri ? -1 : 1)),
      );
    });

    it("returns `uriSpaces` in the order of `codeSystems`", () => {
      assert.deepEqual(
        terms.uriSpaces,
        terms.codeSystems.map(({ uriSpace }) => uriSpace),
      );
    });

    it("returns `pageTemplate` only for a code system that has one", () => {
      assert.match(
        terms.codeSystems.find(({ iri }) => iri === `${CASCADE}ClinVar`)
          ?.pageTemplate ?? "",
        /\{code\}/,
      );
      assert.equal(
        terms.codeSystems.find(({ iri }) => iri === `${CASCADE}HGVS`)
          ?.pageTemplate,
        undefined,
      );
    });

    it("rejects with an Error that is no Refusal for a code system with no label, with no URI space, or with a page template that lacks `{code}`", async () => {
      const system = (what: string): string =>
        `@prefix cascade: <${CASCADE}> . @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> . @prefix void: <http://rdfs.org/ns/void#> .
cascade:Broken a cascade:CodeSystem ; ${what} .`;
      for (const [broken, why] of [
        [system('void:uriSpace "urn:test:broken/"'), "no label"],
        [system('rdfs:label "Broken"@en'), "no URI space"],
        [
          system(
            'rdfs:label "Broken"@en ; void:uriSpace "urn:test:broken/" ; cascade:codePageUrlTemplate "https://example.org/"',
          ),
          "a page template with no {code}",
        ],
      ] as const) {
        const files = new MemoryFiles("urn:test:vocabulary/");
        await files.write(RECORDS, new TextEncoder().encode(broken));
        await assert.rejects(
          tableTerms(files, newStore),
          (error: unknown) =>
            error instanceof Error &&
            !(error instanceof Refusal) &&
            error.message.includes(`${CASCADE}Broken`),
          why,
        );
      }
    });
  });
});

const CVX = "http://hl7.org/fhir/sid/cvx/";
const OWL = "http://www.w3.org/2002/07/owl#";
const SERIES = {
  groups: "urn:uuid:11111111-1111-4111-8111-111111111111",
  names: "urn:uuid:22222222-2222-4222-8222-222222222222",
  substances: "urn:uuid:33333333-3333-4333-8333-333333333333",
};
const VERSION = {
  groups: "urn:uuid:11111111-1111-4111-8111-1111111111a1",
  names: "urn:uuid:22222222-2222-4222-8222-2222222222a1",
  substances: "urn:uuid:33333333-3333-4333-8333-3333333333a1",
};
const stem = (version: string): string => version.slice("urn:uuid:".length);
const enc = (text: string): Uint8Array => new TextEncoder().encode(text);

const series = (name: keyof typeof SERIES, kind: string): string =>
  `<${SERIES[name]}> a cascade:ReferenceSeries ; rdfs:label "${name}" ; cascade:tableKind cascade:${kind} ; cascade:defaultTableVersion <${VERSION[name]}> .
<${VERSION[name]}> a prov:Entity ; prov:specializationOf <${SERIES[name]}> ; pav:version "1" .`;

const INDEX = `@prefix cascade: <${CASCADE}> . @prefix prov: <http://www.w3.org/ns/prov#> . @prefix pav: <http://purl.org/pav/> . @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
${series("groups", "VaccineGroups")}
${series("names", "CodeNames")}
${series("substances", "CodeConversions")}`;

/** Three rows that map a vaccine each to a group, sorted N-Triples: found by their source. */
const GROUP_ROWS = `${[140, 141, 150]
  .map(
    (code, at) =>
      `<urn:row:${at}> <${OWL}annotatedSource> <${CVX}${code}> .\n<urn:row:${at}> <${OWL}annotatedTarget> <urn:group:flu> .`,
  )
  .join("\n")}\n`;
/** Three rows each naming one code, sorted N-Triples: found by their own code. */
const NAME_ROWS = `${[140, 141, 150]
  .map((code) => `<${CVX}${code}> <${RDFS_LABEL}> "vaccine ${code}" .`)
  .join("\n")}\n`;
/** Three rows that map a substance each to another, found by their source or their target. */
const SUBSTANCE_ROWS = `${[
  ["a", "x"],
  ["b", "y"],
  ["c", "z"],
]
  .map(
    ([from, to], at) =>
      `<urn:sub:${at}> <${OWL}annotatedSource> <urn:code:${from}> .\n<urn:sub:${at}> <${OWL}annotatedTarget> <urn:code:${to}> .`,
  )
  .join("\n")}\n`;

const subjectsOf = (rows: readonly Triple[]): string[] =>
  [...new Set(rows.map(([subject]) => subject.value))].sort();

/**
 * A pod's records are compared with tables of hundreds of thousands of rows, so a pod reads from each version only the
 * rows its own codes find. Asked for a version's rows by a set of codes, `References.rows` returns those rows and reads no
 * more of the folder than it must.
 */
describe("Reading only the rows a pod's codes find · References.rows(), rowsByCode()", () => {
  let terms: TableTerms;
  let groupIndex: Uint8Array;
  /** The folder of the three series, with a code index beside the vaccine groups' version. */
  let folder: MemoryFiles;

  /** What `rows` is asked for: these codes, found as `terms` say. */
  const find = (...codes: string[]) => ({ codes: new Set(codes), terms });
  /** A copy of the folder, which a leaf may change. */
  const copy = async (): Promise<MemoryFiles> => {
    const made = new MemoryFiles(folder.iri);
    for (const path of await folder.list(""))
      await made.write(path, (await folder.read(path)) ?? new Uint8Array());
    return made;
  };
  /** The tables over the files, and the paths the tables read. */
  const over = (files: Files, reads: string[] = []) =>
    References.of(
      {
        iri: files.iri,
        list: (path) => files.list(path),
        write: (path, bytes) => files.write(path, bytes),
        read: (path) => {
          reads.push(path);
          return files.read(path);
        },
      },
      "",
      newStore,
      undefined,
      { canonical: true },
    );

  before(async () => {
    terms = await tableTerms(await vocabulary(), newStore);
    const found = terms.foundBy.get(`${CASCADE}VaccineGroups`) ?? [];
    const index = rowsByCode(
      await newStore().parse(GROUP_ROWS, "urn:x"),
      found,
    );
    assert.ok(index);
    groupIndex = index;
    folder = new MemoryFiles("https://tables.example/");
    await folder.write("references.ttl", enc(INDEX));
    await folder.write(`${stem(VERSION.groups)}.ttl`, enc(GROUP_ROWS));
    await folder.write(`${stem(VERSION.groups)}${CODES}`, groupIndex);
    await folder.write(`${stem(VERSION.names)}.ttl`, enc(NAME_ROWS));
    await folder.write(`${stem(VERSION.substances)}.ttl`, enc(SUBSTANCE_ROWS));
  });

  describe("References.warm(terms)", () => {
    it("reads what the first rows of each series' current version read, so that they read nothing more", async () => {
      const reads: string[] = [];
      const references = await over(folder, reads);
      await references.warm(terms);
      const warmed = reads.length;
      assert.ok(
        reads.includes(`${stem(VERSION.groups)}${CODES}`),
        reads.join(" "),
      );
      assert.ok(reads.includes(`${stem(VERSION.names)}.ttl`), reads.join(" "));
      await references.rows(VERSION.groups, find(`${CVX}141`));
      await references.rows(VERSION.names, find(`${CVX}141`));
      assert.deepEqual(reads.slice(warmed), []);
    });

    it("leaves a version it cannot read for the run to refuse, and warms the others", async () => {
      const files = await copy();
      await files.remove([`${stem(VERSION.names)}.ttl`]);
      const reads: string[] = [];
      const references = await over(files, reads);
      await references.warm(terms);
      assert.ok(reads.includes(`${stem(VERSION.groups)}${CODES}`));
    });
  });

  /**
   * A table holds a code index of every code it has, which a session that asks for a few codes must not parse whole. The
   * codes asked are found by their keys in the index's text, so a key is read as the code it names, whatever characters
   * the code holds, and a code that is another's prefix or another row's subject is not mistaken for it.
   */
  describe("given a version whose code index holds hundreds of codes", () => {
    const AWKWARD = [
      "urn:code:a,b",
      "urn:code:c:",
      "urn:code:f%22:%5B",
      'say "hi"',
      "a\\b,\\u00e9\n",
      "urn:code:\u00e9",
      "urn:code:1",
      "urn:code:10",
      "urn:row:0005",
      "foundBy",
      "rows",
    ];
    const CODES_OF = [
      ...AWKWARD,
      ...Array.from({ length: 300 }, (_, at) => `urn:code:n${at}`),
    ];
    const ROW = (at: number) => `urn:row:${String(at).padStart(4, "0")}`;
    /** The rows that map each code to a target: two rows find `urn:code:1`, and one finds each other code. */
    const WIDE: [string, string][] = CODES_OF.map((code, at) => [
      ROW(at),
      code,
    ]);
    WIDE.push([ROW(CODES_OF.length), "urn:code:1"]);
    let wide: MemoryFiles;

    const expected = (...codes: string[]): string[] =>
      WIDE.filter(([, code]) => codes.includes(code))
        .map(([row]) => row)
        .sort();

    before(async () => {
      const object = (code: string): string =>
        code.startsWith("urn:")
          ? `<${code}>`
          : `"${code.replace(/[\\"]/g, "\\$&").replace(/\n/g, "\\n")}"`;
      const lines = WIDE.map(
        ([row, code]) =>
          `<${row}> <${OWL}annotatedSource> ${object(code)} .\n<${row}> <${OWL}annotatedTarget> <urn:group:flu> .`,
      ).join("\n");
      const rows = `${lines}\n`;
      const index = rowsByCode(await newStore().parse(rows, "urn:x"), [
        `${OWL}annotatedSource`,
      ]);
      assert.ok(index);
      wide = await copy();
      await wide.write(`${stem(VERSION.groups)}.ttl`, enc(rows));
      await wide.write(`${stem(VERSION.groups)}${CODES}`, index);
    });

    it("returns the rows each code finds, whatever the code holds, and none for a code with no row", async () => {
      const references = await over(wide);
      for (const code of [...CODES_OF, "urn:code:absent", "urn:code:"])
        assert.deepEqual(
          subjectsOf(await references.rows(VERSION.groups, find(code))),
          expected(code),
          code,
        );
    });

    it("returns the rows of every code asked together, as many as it takes to read the index whole", async () => {
      const references = await over(wide);
      for (const asked of [AWKWARD, CODES_OF.slice(0, 30), CODES_OF])
        assert.deepEqual(
          subjectsOf(await references.rows(VERSION.groups, find(...asked))),
          expected(...asked),
        );
    });

    it("reads none of the version's rows when the codes asked find none", async () => {
      const reads: string[] = [];
      const references = await over(wide, reads);
      assert.deepEqual(
        await references.rows(VERSION.groups, find("urn:code:absent")),
        [],
      );
      assert.equal(reads.includes(`${stem(VERSION.groups)}.ttl`), false);
      assert.equal(reads.includes(`${stem(VERSION.groups)}${CODES}`), true);
    });

    /** A copy of the wide version's files whose code index is changed by `damage`. */
    const damaged = async (
      damage: (index: string) => string,
    ): Promise<MemoryFiles> => {
      const made = new MemoryFiles(wide.iri);
      for (const path of await wide.list(""))
        await made.write(path, (await wide.read(path)) ?? new Uint8Array());
      const path = `${stem(VERSION.groups)}${CODES}`;
      const text = new TextDecoder().decode(await made.read(path));
      const changed = damage(text);
      assert.notEqual(changed, text);
      await made.write(path, enc(changed));
      return made;
    };

    it("reads every row when the index is damaged in the middle, whichever codes are asked, as an index that cannot be trusted", async () => {
      for (const [what, damage, asked] of [
        [
          "a key mangled, the code asked elsewhere",
          (index: string) =>
            index.replace('"urn:code:n200":[', '"urn:code:n200"[]'),
          "urn:code:n7",
        ],
        [
          "the key of the code asked mangled",
          (index: string) =>
            index.replace('"urn:code:n150":[', '"urn:code:n150:['),
          "urn:code:n150",
        ],
        [
          "a subject left unquoted",
          (index: string) =>
            index.replace(
              '"urn:code:n90":["urn:row',
              '"urn:code:n90":[urn:row',
            ),
          "urn:code:n7",
        ],
      ] as const) {
        const reads: string[] = [];
        const references = await over(await damaged(damage), reads);
        const rows = await references.rows(VERSION.groups, find(asked));
        assert.equal(reads.includes(`${stem(VERSION.groups)}.ttl`), true, what);
        assert.ok(
          expected(asked).every((row) => subjectsOf(rows).includes(row)),
          what,
        );
      }
    });

    it("refuses a version whose rows file is missing, whether or not the index finds the codes asked", async () => {
      const files = new MemoryFiles(wide.iri);
      for (const path of await wide.list(""))
        await files.write(path, (await wide.read(path)) ?? new Uint8Array());
      await files.remove([`${stem(VERSION.groups)}.ttl`]);
      for (const code of ["urn:code:absent", "urn:code:n7"])
        await assert.rejects(
          (await over(files)).rows(VERSION.groups, find(code)),
          (error: unknown) =>
            error instanceof Refusal && /holds no rows for/.test(error.message),
          code,
        );
    });

    it("parses none of the index to return the rows of a few codes", async () => {
      const references = await over(wide);
      const parsed: number[] = [];
      const parse = JSON.parse;
      const spy = mock.method(JSON, "parse", (text: string, ...rest: []) => {
        parsed.push(text.length);
        return parse(text, ...rest);
      });
      try {
        assert.deepEqual(
          subjectsOf(
            await references.rows(
              VERSION.groups,
              find("urn:code:n7", "urn:code:1"),
            ),
          ),
          expected("urn:code:n7", "urn:code:1"),
        );
      } finally {
        spy.mock.restore();
      }
      assert.ok(
        parsed.every((length) => length < 1000),
        `parsed ${parsed.join(" ")} characters`,
      );
    });
  });

  describe("rowsByCode(rows, foundBy)", () => {
    it("returns an index from each code to the rows that name it by the kind's property", () => {
      assert.deepEqual(JSON.parse(new TextDecoder().decode(groupIndex)), {
        foundBy: [`${OWL}annotatedSource`],
        rows: {
          [`${CVX}140`]: ["urn:row:0"],
          [`${CVX}141`]: ["urn:row:1"],
          [`${CVX}150`]: ["urn:row:2"],
        },
      });
    });

    it("returns no index for rows found by their own code alone", async () => {
      assert.equal(
        rowsByCode(await newStore().parse(NAME_ROWS, "urn:x"), [
          `${CASCADE}RowSubject`,
        ]),
        undefined,
      );
    });
  });

  describe("given a version whose rows are found by a property, as a vaccine group's are by its vaccine", () => {
    it("returns the rows that map the code asked, and no other row", async () => {
      const references = await over(folder);
      assert.deepEqual(
        subjectsOf(await references.rows(VERSION.groups, find(`${CVX}141`))),
        ["urn:row:1"],
      );
      assert.equal(subjectsOf(await references.rows(VERSION.groups)).length, 3);
    });

    it("returns every row when the index beside the version cannot be used", async () => {
      const unusable: [string, string, Uint8Array][] = [
        ["an index that is unreadable", VERSION.groups, enc("{")],
        [
          "an index built for no property",
          VERSION.groups,
          enc(JSON.stringify({ foundBy: [], rows: {} })),
        ],
      ];
      const substances = rowsByCode(
        await newStore().parse(SUBSTANCE_ROWS, "urn:x"),
        [`${OWL}annotatedSource`],
      );
      assert.ok(substances);
      unusable.push([
        "an index built for fewer properties than the kind is found by",
        VERSION.substances,
        substances,
      ]);
      for (const [input, version, bytes] of unusable) {
        const files = await copy();
        await files.write(`${stem(version)}${CODES}`, bytes);
        const code =
          version === VERSION.substances ? "urn:code:y" : `${CVX}141`;
        const references = await over(files);
        assert.deepEqual(
          subjectsOf(await references.rows(version, find(code))),
          subjectsOf(await references.rows(version)),
          input,
        );
      }
    });
  });

  describe("given a version whose rows are found by their own code, as a name's are", () => {
    let afterFirst: { subjects: string[]; read: string[] };
    let everything: string[];
    let everyCode: string[];
    let noRows: readonly Triple[];
    let readAgain: string[];

    before(async () => {
      const names = VERSION.names;
      const own = stem(names);
      const reads: string[] = [];
      const references = await over(folder, reads);
      const asked = find(`${CVX}141`);
      const started = reads.length;
      afterFirst = {
        subjects: subjectsOf(await references.rows(names, asked)),
        read: reads.slice(started).filter((path) => path.startsWith(own)),
      };
      const all = await references.rows(names);
      everything = subjectsOf(all);
      everyCode = subjectsOf(
        await references.rows(
          names,
          find(...subjectsOf(all), "urn:test:no-rows"),
        ),
      );
      noRows = await references.rows(names, find("urn:test:x"));
      const readsBefore = reads.length;
      await references.rows(names, asked);
      await references.rows(names, asked);
      readAgain = reads
        .slice(readsBefore)
        .filter((path) => path.startsWith(own));
    });

    it("returns the code's rows, reading the version's file once and no index", () => {
      assert.deepEqual(afterFirst.subjects, [`${CVX}141`]);
      assert.deepEqual(afterFirst.read, [`${stem(VERSION.names)}.ttl`]);
    });

    it("returns every row when every code is asked, and none for a code with no row", () => {
      assert.deepEqual(everyCode, everything, "every code");
      assert.deepEqual(noRows, [], "a code with no row");
    });

    it("reads no file at a second call", () => {
      assert.deepEqual(readAgain, []);
    });

    it("ignores an index left beside the version", async () => {
      const files = await copy();
      await files.write(
        `${stem(VERSION.names)}${CODES}`,
        enc(JSON.stringify({ foundBy: [`${CASCADE}RowSubject`], rows: {} })),
      );
      assert.deepEqual(
        subjectsOf(
          await (await over(files)).rows(VERSION.names, find(`${CVX}141`)),
        ),
        [`${CVX}141`],
      );
    });

    it("returns every row of a version written as Turtle and not as sorted lines", async () => {
      const files = await copy();
      await files.write(
        `${stem(VERSION.names)}.ttl`,
        enc(
          `@prefix cvx: <${CVX}> .\ncvx:141 <${RDFS_LABEL}> "vaccine 141" .\ncvx:140 <${RDFS_LABEL}> "vaccine 140" .`,
        ),
      );
      const found = subjectsOf(
        await (await over(files)).rows(VERSION.names, find(`${CVX}141`)),
      );
      assert.deepEqual(found, [`${CVX}140`, `${CVX}141`]);
    });
  });
});
