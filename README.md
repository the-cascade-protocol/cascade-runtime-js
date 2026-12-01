# cascade-runtime-js

The reference runtime, in TypeScript. It files what arrives into a pod and
answers questions from it, in Node or entirely in a browser, and proves itself
against the vocabulary's executable examples.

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

| Interface    | What it does                                                            | What plugs in today                                 |
| ------------ | ----------------------------------------------------------------------- | --------------------------------------------------- |
| `Files`      | reads and writes bytes, by path or IRI                                  | a local folder, memory, the browser's IndexedDB     |
| `Bridge`     | describes and loads an adapter, asks if it accepts a document, converts | cascade-bridge-rs in a worker; saved output, if any |
| `Store`      | runs SPARQL over named graphs, and reads Turtle as it is written        | Oxigraph's JavaScript build                         |
| `IdsAndTime` | mints the ID of an import or an entry session, and gives the time       | random UUIDs; the clock or the story's times        |
| `Database`   | prepares and runs SQL statements, in a transaction                      | SQLite3MC through `better-sqlite3-multiple-ciphers` |

The core knows an importer only by the name `cascade-runtime.json` gives it;
`src/importers.ts` finds each by name, in Node and in a browser.

Conformance is executable. Each rule of the vocabulary is a Gherkin `Rule:`
with the examples that show it, and a runtime reports each example in EARL.
An example reads the pod with the tables its story holds, each current version's
rows a graph of its own, as the matcher's queries read them, so a kit can ask a
published query by its file.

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
