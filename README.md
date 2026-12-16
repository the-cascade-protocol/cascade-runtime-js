# cascade-runtime-js

The reference runtime, in TypeScript. It files what arrives into a pod, keeps a
store beside it that apps and models read through a small set of calls, runs in
Node or entirely in a browser, and proves itself against the vocabulary's
executable examples.

This runtime files two source formats into one pod: FHIR R4, as an Apple Health
export carries it, and C-CDA, as a patient portal hands it out. The same record
from both, an allergy, a medication or a lab result, is joined as one entry. A
pod holds allergies, conditions, immunizations, procedures, medications, lab
results and the patient's profile.

Status: a draft. No compatibility is promised before a numbered v1, and no
claim is made that it is fit for clinical use.

[The Cascade hub](https://reference.cascadeprotocol.org/) says where to go for each thing, and lists every repository.

## How it fits together

The core in `packages/runtime/src` knows five interfaces and nothing behind
them. That is how the same runtime runs in Node and in a browser:

| Interface    | What it does                                                          | What plugs in today                                                                                  |
| ------------ | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `Files`      | reads and writes bytes, by path or IRI                                | a local folder, memory, the browser's IndexedDB                                                      |
| `Adapter`    | says the media type it reads, asks if it accepts a document, converts | each adapter's own module; saved output, if any                                                      |
| `Store`      | runs SPARQL over named graphs, and reads Turtle as it is written      | Oxigraph's JavaScript build                                                                          |
| `IdsAndTime` | mints the ID of an import or an entry session, and gives the time     | random UUIDs; the clock or the story's times                                                         |
| `Database`   | prepares and runs SQL statements, in a transaction                    | SQLite3MC through `better-sqlite3-multiple-ciphers` in Node; SQLite's WebAssembly build in a browser |

## The store and its calls

The pod's files are the record. Beside them the runtime keeps a store: a SQLite
database of the same statements in typed tables, with what is worked out from
them (each record's current version, the entries that join records about the
same thing, what waits on the person's review). It is worked out only for the
records an import or a write touches, kept between sessions in a folder pod
(in memory for an encrypted one), and made again from the files when it is
missing or out of date. Nothing derived is written into the pod.

Apps and models read it through calls shaped like a plain REST API, in
`packages/pod-store`:

| Call                | What it gives                                                                          |
| ------------------- | -------------------------------------------------------------------------------------- |
| `entries`           | a page of entries, filtered by kind, status, name and answered, sorted by name or date |
| `entry(id)`         | one entry, its records with the lead first, and each value with its source             |
| `record(id)`        | one record, its current version, its entry, and with `history` every revision          |
| `counts`            | each kind's records and entries                                                        |
| `review`            | what waits on the person, one list with a kind on each item                            |
| `imports`, `import` | the imports a page at a time, and one with what it wrote and did not carry             |
| `subjects`          | whom the pod is about, and which profiles count as each one's                          |
| `exportLens`        | the judgments that count when records are sent elsewhere                               |

Writes (a judgment, its withdrawal, a note, an entry the person types) are
calls too. The model's tools are the same calls. When you want the derived
values as files, `writeClinical` writes the clinical folder from the store, one
JSON file per kind, into a folder you name.

The vocabulary's `queries/reads/` holds the same questions as readable SPARQL
over a pod's files. They explain the model, and the tests check each call's
answer against its query on the vocabulary's fixtures.

The core knows an importer only by the name `cascade-runtime.json` gives it;
`src/importers.ts` finds each by name, in Node and in a browser.

Conformance is executable. Each rule of the vocabulary is a Gherkin `Rule:`
with the examples that show it, and a runtime reports each example in EARL.
An example reads the pod's store, and its files with the tables its story
holds, so a kit can run a published query by its file over what the runtime
wrote.

`native/oxigraph` is no package: it is Oxigraph's in-memory store built for Node
in Rust, the same Oxigraph as the `oxigraph` package's WebAssembly, which the
runtime uses in its place where it loads. The `oxigraph-native` workflow builds
it for Linux x64, Windows x64 and macOS arm64 and x64, and a tag
`oxigraph-native-v<version>` attaches each file to a pre-release, and the run's
summary lists the sha256 of each.
`npm run oxigraph:fetch` keeps this platform's file under `~/.cache/cascade-runtime`
(or `$XDG_CACHE_HOME`). It fetches, and a run loads, only a file whose sha256 is
the one `OXIGRAPH_NATIVE_SHA256` commits for the release, as its workflow run's
summary lists them; until they are committed, a run uses the WebAssembly build.
`CASCADE_OXIGRAPH_NATIVE` names another file, which is loaded with no sha256
checked: name only a build you made or ship, as an app's bundle or CI's fresh
build. A run uses the native build where the file loads and is the same Oxigraph
as the package's, and the WebAssembly build elsewhere; `CASCADE_OXIGRAPH=wasm` or
`native` asks for one, and `native` fails where none loads.

## Try references and writes

Until epic #1279 merges to main, in this order:

1. Clone this repository and check out `epic/1279-refs-writes`.
2. Have `cascade-vocabulary` as a sibling directory with the epic branch checked out (the runtime reads a sibling checkout
   before it fetches the vocabulary's `main`, which lacks the audit layout):

   ```
   git -C ../cascade-vocabulary fetch
   git -C ../cascade-vocabulary checkout --detach origin/epic/1279-refs-writes
   ```

3. `npm ci`, then `npm run build`.
4. `npm run try:refs-writes`, which works on a copy of a made-up person's pod and never changes the original. If the
   vocabulary it finds lacks the audit layout it stops at once and says which one it found.

It prints five steps: the pod's lab results with their references; `pod.refs.check` on a mix of valid and invalid
references; a question written through a session for the pod's subject; the audit record that write left; and what
references save a model in tokens, the same lab results listed as the model's `list_entries` gives them today and as
the new list does. The tokens are counted by Anthropic's `/v1/messages/count_tokens` only when `ANTHROPIC_API_KEY` is
set, for the model `TRY_REFS_WRITES_MODEL` names (`claude-opus-5-5` if unset), and the two lists, made-up lab results,
are then sent to Anthropic; with no key nothing is sent and the step gives an estimate, characters / 4. The script is
`packages/cascade-runtime/test/try-refs-writes.ts`, and the app it writes as is that package's `package.json`.
