import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { DERIVE_STAMP } from "../src/derive-stamp.js";
import { storeSql } from "../src/node.js";

// A store kept beside a pod is made again when what made it changes. What makes it is what the package derives from the
// pod's files: the SQL of its tables and views, and the code that works the rows out, not the code that reads them. A
// version stamp stands for both, so that a release that changes only how the store is read keeps every pod's store
// (#1382); this test is what makes a change to either bump the stamp, since a forgotten bump would serve rows worked out
// by the old code.

const SRC = fileURLToPath(new URL("../../src/", import.meta.url));
const SQL = fileURLToPath(new URL("../../sql/", import.meta.url));

/** The source files that put rows in the store or decide what a row is: a change to one changes what a store holds. */
const DERIVING = [
  "batch.ts",
  "beside-in-use.ts",
  "current.ts",
  "directions.ts",
  "entries.ts",
  "entry-classes.ts",
  "entry-rows.ts",
  "export.ts",
  "index.ts",
  "ingredient-codes.ts",
  "in-use.ts",
  "instant.ts",
  "kept.ts",
  "laboratory.ts",
  "last-words.ts",
  "layout.ts",
  "listed-uses.ts",
  "matcher.ts",
  "measure.ts",
  "medication-status.ts",
  "medications.ts",
  "negatives.ts",
  "node.ts",
  "pending.ts",
  "persons-befores.ts",
  "pod-index.ts",
  "prescriptions.ts",
  "repeated-uses.ts",
  "report-days.ts",
  "result-comparison.ts",
  "result-value.ts",
  "short-references.ts",
  "tables.ts",
  "taking-answers.ts",
  "taking-questions.ts",
  "terms.ts",
  "test-key.ts",
  "ucum.ts",
  "wasm-database.ts",
  "wasm-shelf.ts",
  "writes.ts",
];

/** The source files that read the store, or are not code that runs. */
const READING = [
  "blood-pressure.ts",
  "browser.ts",
  "calls.ts",
  "conformance.ts",
  "default-fields.generated.ts",
  "derive-stamp.ts",
  "diagram.ts",
  "disagreements.ts",
  "do-not-take.ts",
  "document-details.ts",
  "facts.ts",
  "family-details.ts",
  "held.ts",
  "includes.ts",
  "ingredient-names.ts",
  "meanings.ts",
  "medication-details.ts",
  "notes.ts",
  "paging.ts",
  "participants.ts",
  "participation-details.ts",
  "person-details.ts",
  "profiles.ts",
  "reads.ts",
  "record-details.ts",
  "result-details.ts",
  "result-flags.ts",
  "said-before.ts",
  "says-no-apart.ts",
  "sql.d.ts",
  "today.ts",
];

/**
 * The runtime's source files whose code gives the store's rows their names or their terms: how a pod's files are parsed
 * (`OxigraphStore`), a code's IRI (`codeIri`, `ntriples`), a finding's, a matcher judgment's and a file's names
 * (`findingName`, `matcherJudgmentName`, `fileStem`), and which files a build loads (`Layout.loads`).
 */
const RUNTIME = ["layout.ts", "names.ts", "oxigraph-store.ts", "rdf.ts"];

const RUNTIME_SRC = fileURLToPath(
  new URL("../../../runtime/src/", import.meta.url),
);
const RUNTIME_PACKAGE = fileURLToPath(
  new URL("../../../runtime/package.json", import.meta.url),
);

/** What the stamps were, each with the digest of the derived SQL and code it stood for. A change adds the next stamp. */
const STAMPED: Readonly<Record<number, string>> = {
  1: "39209851452835bfb07398e3fbb04d33f1d37384c8c626b6b49f80829fdf4866",
  2: "7f4daa1bd90be84ab7acd63843d5d95f459ac7835963c67505631b229870a7ed",
  3: "073ab856caea6ad5234834c63a2af5389ccc7af87ce52f47c2c1ce5ecd46d9b3",
  4: "52559e59bb581cc65b59040d36daf9c4b381476be197ad92d2be22aacb9f90ca",
  5: "9abb125ac9196ef9d42bb931ae8cbc85e403a89ee9379f5d5244094e645c983a",
  6: "0d28f198f05067272ff511bcbee90b05f790144d243cfc4f13f453358f0a9328",
  7: "252cdf4e33109addefc857979255e25f34dfd68b9ec9627f4238c8278f450b74",
  8: "05246e53af40a7634c01e778745b1aaa5b2e5913b1be8dca9e2629fec077dce1",
  9: "ac077b679b3bf66b5d3118e0cba7fb4afa4333d13c5d0037422ec1d0a43e33b8",
  10: "ede6c8d1ef994eb33a26d3c20a88ca990f9120a6d599c544c5a4fd36aa9e246b",
  11: "720e63bb11ffc074bfa07d95256fcf92bda7681264264512ef02d553b76f0279",
  12: "3a4f5c066a8ef5f635323a8f0ee94e004bdeeeffb647baa3f2a88fe79748cfc6",
  13: "8b5343d5bf4b706411fb48e1fa5d1d46786bb8c79a5e8e5b0a711932f257ec59",
  14: "5d0dc18863ae89931bdd5ff0ba72e0f1876d09f8f5f2aaf898a28e7001e80788",
  15: "93355d7b8255ef96f57a87d07124758046caddf193e7d748f48c509c7451ccf7",
  16: "aec5f759fcecca652f96ec2c578075fb0db8d00955d5194138cd26fc509f5eb5",
  17: "63dec3cd71bbb8d744036330330231791167f41fbf0e474557bba0e86636cc1e",
  18: "273b2dc38df06eb7eaea04b8adfb5add4f94dffd3ec1fa3bf723fd3961268d04",
  19: "6691bd2091cd9baf5890a923902cf59d3e8cdef87b6eb56ed8e253fa1d4c0a5c",
  20: "3348f00cf889a9acd15071a8639cc99d4766dad3096cb1e076608436e4ce0758",
  21: "652fefdd22ddd7448d13cde185dcb58a3d3b7ae0eafc3f608a47ba26352ec6a8",
  22: "ff24ca1523cebce8ca90019b37e1da1efaa756912a621e74af7a3b498b6f0121",
  23: "cbdf9d55e6c734e689b8a56dfa1c6fe43e5c956e3b20d99aa07516990e56195e",
  24: "847758208b55f608aadf390f780b48b21dd5af7bbbb866119f0ce040f0cc4ec7",
  25: "1fe86226685b2e3a46e2cf12d83dba6722b0415ff52dc99d91c35c6420593d87",
  26: "cf73e15a1db6b9d369d02fa6341287b4e27a8ee7b7a74d0e1c88eccc1739c183",
  27: "1b5c83553031d57f00c5da623f0563a7ecb8866af406f3006ea053f2896d0801",
  28: "00aaef7a090af7c497fbe9d33b3b3582e2734f85c0616d95b627cb7a8b119379",
  29: "22be97d598d77aacc01fb7c8da67cf223dfa6c7349dec642988dc1c368f3c660",
  30: "865f4bee42ea32e11997f4fb7e8a06c731d56d5f858bdcd923940b01612f979a",
  31: "28c412102a95a4a0a014745b977c0a33267f5da5102542e243eb4e8972ee6d39",
  32: "01d632f13e252b7bce82ebb1f2b2bf2172742a3c2919d669830a0c0446a2219e",
  33: "5ba5543d49322125aa8e54f6341a4602360bf0eab54a800ab737cdb77eb04819",
  34: "86f0671a073532c2f5889174b98c7cfa031465f79b6d9b45d8bdb4542e26bd32",
  35: "4da67bf4f5560986ce569a9bb1a7d45e58f21f1de4e4d0639ff00ff2aee33698",
  36: "f0e6dded2c81ca34f767a841b156cb585fd122e7740cd1171e519bba1b5a97f0",
  37: "4c1f3449d1f79b15ed61b7525794348e7113ecad92094f48a6b729533e9954f1",
  38: "df87cde3871952afda6559853a427024f07c4b61ce30f9a38092cbfb031f76e3",
  39: "bd7fac9e443f6521dbec475766b984dcbe7391c8fa9cd2e0ab859bdb40c7228b",
  40: "8feb4756cb7924e70a275587be946da4b6d4222ba8355126193a1d97d4833f0f",
  41: "f1ae3546158597d4ae010b0e634548393576bc2b266e5cf40952a1254184846c",
  42: "cbb6eef8d9e1fd9fb264773ac1f52b08a5345fc2cf71ce93154d64756700190f",
  43: "7d7b569e1ec380071b2a7b7bc6dc5f445de77d87e0dd4bc77e23da704f5d77c2",
  44: "37141720b79591b2be1653ac27eeac3ceee46a75b07bea419817f609ced8a51c",
  45: "e7347326ae6e78264c6b12086b94e2ccfbd39cf23a16a0c29342f1d97b65ca75",
  46: "31bebb72eacf6eb6690f20712034510548f4d13448b1aac5efdb88c3b99ea021",
  47: "2b2379fa0b51ba8bc06acb02fb16522b5c0ed9c9d247aa1a95ce22296bf87f0b",
  48: "41e073b63608182c24fb092991c99a2f4e851626b9b23bbf7d6b86fabfb32e8f",
  49: "a03bbf78cf489305b9b32b2805494c24cd7ce2d486fa0bf46269797cffe882f5",
  50: "3f7aeed3d3916e19479af677f82eda4e20a66897ac415a9bd1ad0f75c398884b",
  51: "082724353de5593b31738a12a87f0464b6f634a8c754fd8941048ba23e721d16",
  52: "8190a11cc7b64397dde3aeef1c4eb3a9a8b74d993df94470fb24c49a91b8c147",
  53: "5f87123f691d1bed3c33ec51ff4758a9d445cfd40acf432b70b2e99820720727",
  54: "2728f8873b9283e622f99e3f226f7c5406fac6843832ddb88ee991f3b83946e2",
  55: "c64d90ff2351470a561b4e6ab8e4a39ff94c21fbe8bd6928fe57daadf58e96bc",
  56: "1b7332b6bb659379fde83da7c7269e3fd912dd91d5c995e43a96d06be8d59b0b",
  57: "86d03e0c8eed81a2870300bc9272fc97d4be8e2f8a9558ca698a9505a43ab399",
  58: "1f05882a753042f1daf829fa502c61c2a4998291f266cd22b18b6429e5f5f8fe",
  59: "f41e0d2b194b25d9a1f10d08be609177df97711b73f36ce6308fdffc04af76ca",
  60: "3580de5bcf22906e8d9605c9dde7b21c1d5752aca1283b10b13dda4b884310a8",
  61: "e3e1a3b738b2cc17745687d18bd5f7795fae8609dfa1337b8c3d8f54014616a7",
  62: "727ecbaee6cfadbc6273c8e3bd794d717ca3cac0903c54b5045412a6d82b711e",
  63: "2be3758888535fc9f8b90ccbb6b1f1f1c54644b5d023dfe4351eb3b4c6898974",
  64: "de6f64b82f8ed0443ebea58a48b8aa373657f030eecdf89ac96586804a6bacc2",
  65: "31983ae8387b6c5ddd5474cbef5e08c672a391e937c00a08dbba7a6d7437e7c3",
  66: "6a4eb3ccce59311ad16d891f69ed552825cb5ced53a080bb2611683d14e07373",
  67: "72113f11357df06166279d9fd6044567d4816a0adbe127da4717fcda4f194710",
  68: "1378fd527863f59f46762995371c243870ed9a6ac371aad3f5369d2d3e5e3691",
  69: "1224b971fd2d53890ac7eca7eb000776a75565f4bef7ed4f1ac2e371d1cfb0ef",
  70: "fa6f1d17891e2a4cc57e90b65514899796f585ef042da048318a3dcf6404ece5",
  71: "10bfb9b89bedc728268263636d321c7297786bfb23e930ad1c77a28f8a9baba1",
  72: "478970325d290884f546118acb814ba126c4208e0714bb0e638f2784463f9dae",
  73: "f8149664cc292264bf253d63d327a6c4db3bfee43f05eeb41995420ff3a413ae",
  74: "1273e330b1b0569af6aebe8b66d9939945e32d276585f6f1e40523c551d650c3",
  75: "00b2d1b986bfc4141e67e8a029e48f964236a75e52fbb329b890af19b78ceb25",
  76: "308137bf8b05fb02ebbfd9dab319afd13edbbd31a4c4575e7f7b902d92c8c3e8",
  77: "15e12a92eef201ec5a2da3ab6ccdcefe0d813f29b6d536418f368b32957266b1",
  78: "e53eeb09fe3d768adb5727ec71a811ded6a4cf5f5ccfb85e35bd868c1c43d95a",
  79: "577640ce41b3bd5570bda87028c3c770707b05605bd65583a0c56a37dd826bab",
  80: "50ae484c3164bbbb8c8f58ac2d5a6453a1589d43ae4a808c60b355bf89a8bdc8",
  81: "41864200a33ba5ed42f01da2201610186548b0068e3b7f0fbddaf51b1f340fd2",
  82: "99380618501a6a74f8d359aaca2e6d1e524dd492187cb3f8751dfda05b12ef24",
  83: "48bb5484168d6a212a1e68a6f91454912a40580b55aa4e04ef47232d2757fdc0",
  84: "af61f92fb279474361a8f79a0b0a4a31d76e4d095682bbea3647b461fb50aa20",
  85: "a0f777b3996c5989d88dff1fdd2790cf0a398bfd6add37a06c43aead4fb61967",
};

/** What the rows of a store are worked out from, each by its name: the SQL, the package's code, the runtime's code, and the parser's version. */
interface Sources {
  readonly sql: Readonly<Record<string, string>>;
  readonly code: Readonly<Record<string, string>>;
  readonly runtime: Readonly<Record<string, string>>;
  /** The version of oxigraph the runtime pins, which parses the pod's files. */
  readonly parser: string;
}

const readAll = (folder: string, names: readonly string[]) =>
  Object.fromEntries(
    names.map((name) => [name, readFileSync(folder + name, "utf8")]),
  );

/** The sources as they are on disk. */
function sources(): Sources {
  const pinned = (
    JSON.parse(readFileSync(RUNTIME_PACKAGE, "utf8")) as {
      dependencies: Record<string, string>;
    }
  ).dependencies["oxigraph"];
  assert.ok(pinned !== undefined, "the runtime pins oxigraph");
  return {
    sql: readAll(SQL, ["layout.sql", "derived.sql"]),
    code: readAll(SRC, DERIVING),
    runtime: readAll(RUNTIME_SRC, RUNTIME),
    parser: pinned,
  };
}

/** The code as it runs: without its comments, types or layout. */
function compiled(text: string): string {
  const { outputText } = ts.transpileModule(text.replaceAll("\r\n", "\n"), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2023,
      module: ts.ModuleKind.NodeNext,
      removeComments: true,
      verbatimModuleSyntax: true,
    },
  });
  return outputText.replaceAll("\r\n", "\n");
}

/** A digest of the derived SQL, the code that derives and the parser's version, as they run. */
function digest(from: Sources = sources()): string {
  const hash = createHash("sha256");
  for (const [name, text] of Object.entries(from.sql))
    hash.update(`${name}\n${text.replaceAll("\r\n", "\n")}\n`);
  for (const [name, text] of Object.entries(from.code))
    hash.update(`${name}\n${compiled(text)}\n`);
  for (const [name, text] of Object.entries(from.runtime))
    hash.update(`runtime/${name}\n${compiled(text)}\n`);
  hash.update(`oxigraph ${from.parser}\n`);
  return hash.digest("hex");
}

test("every source file of the package is derive code or read code, so a new one is placed", () => {
  const found = readdirSync(SRC)
    .filter((name) => name.endsWith(".ts"))
    .sort();
  assert.deepEqual(found, [...DERIVING, ...READING].sort());
});

test("a change to the derived SQL or the code that derives changes the stamp: record the new one beside the digest", () => {
  const now = digest();
  assert.equal(
    STAMPED[DERIVE_STAMP],
    now,
    `the SQL or the code that derives changed: raise DERIVE_STAMP in src/derive-stamp.ts to ${DERIVE_STAMP + 1} and add ${DERIVE_STAMP + 1}: "${now}" to STAMPED`,
  );
});

test("the stamps run from 1 to the current one, each for a digest of its own, so a stamp is raised and no earlier one is edited to fit", () => {
  const stamps = Object.keys(STAMPED).map(Number);
  assert.deepEqual(
    stamps,
    Array.from({ length: DERIVE_STAMP }, (_, at) => at + 1),
  );
  assert.equal(new Set(Object.values(STAMPED)).size, stamps.length);
});

test("a store is kept by the stamp, not by a digest of the compiled files, so a release that derives the same keeps it", () => {
  assert.equal(storeSql().build, `derived-${DERIVE_STAMP}`);
});

test("the stamp stands for the SQL, the package's code, the runtime's naming and parsing code and the parser's version: a change to any of them changes the digest", () => {
  const now = sources();
  const was = digest(now);
  const first = (record: Readonly<Record<string, string>>) =>
    Object.keys(record)[0] as string;
  const changed: Record<string, Sources> = {
    "a table's SQL": {
      ...now,
      sql: {
        ...now.sql,
        [first(now.sql)]: `${now.sql[first(now.sql)]}\n-- more`,
      },
    },
    "the package's code": {
      ...now,
      code: {
        ...now.code,
        [first(now.code)]:
          `${now.code[first(now.code)]}\nexport const more = 1;`,
      },
    },
    "the runtime's code": {
      ...now,
      runtime: {
        ...now.runtime,
        [first(now.runtime)]:
          `${now.runtime[first(now.runtime)]}\nexport const more = 1;`,
      },
    },
    "the parser's version": { ...now, parser: `${now.parser}.1` },
  };
  for (const [what, sourced] of Object.entries(changed))
    assert.notEqual(digest(sourced), was, what);
  // A comment, or the layout of the code, is no change.
  assert.equal(
    digest({
      ...now,
      runtime: {
        ...now.runtime,
        [first(now.runtime)]:
          `// said again\n${now.runtime[first(now.runtime)]}`,
      },
    }),
    was,
  );
});
