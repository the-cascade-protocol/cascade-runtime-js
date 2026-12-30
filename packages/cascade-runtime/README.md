# cascade-runtime

<!-- INSTALL -->

What an app imports to keep a Cascade pod: it opens a pod in a folder, looks
into an Apple Health export or a C-CDA file a patient portal handed out,
imports it, enters and judges records, runs the
matcher and reads the pod through the store's calls (`pod.store`: `entries`,
`entry`, `record`, `counts`, `review`, `imports`, `activity`, `import`, `subjects`).
`openPod` is the whole interface;
`cascade-runtime/samples` is the made-up people the package carries: `samplePeople`,
`sampleExport`, one of a person's exports by the name of its download in the kit, such as `harbourline-2022`, and `loadSample`, which makes
a person's pod in a folder. `cascade-runtime/fixtures` is for tests only. `cascade-runtime/check` is `checkInput`, the checker of a
tool's input against the JSON Schema subset the tools use, with nothing of the
runtime behind it, in Node and in the page (in the page it carries its own
`Refusal`, so tell a refusal by its `name`, never `instanceof`). `cascade-runtime/vite` is
`cascadeRuntime()`, a Vite plugin (`vite` is an optional peer) that keeps the
runtime out of an app's browser bundle and serves its browser build beside it,
under the base, with the import map that loads it; given `{ app: true }` it also carries an app's About box and, in the
browser build, its demo hospitals. `terms`, from each entry and from
`cascade-runtime/terms` with nothing of the runtime behind it, holds the IRIs the starter
names, keyed by the term's local name in the vocabulary's one namespace, and `codeStems`
each code system's IRI stem, keyed by the system's local name. `cascade-runtime/tools`
is the tools a model reads pods by (`TOOLS`), each with its input schema, in Node and in a
page: the store's calls (`list_entries`, `get_entry`, `get_record`, `counts`, `review`, `left_out`,
`list_imports`, `list_activity`, `get_import`, `list_subjects`); `cascade-runtime/tools/node` is the reads and the write they run over a folder of pods
(`podReads(podsIn(folder, { app }), { runner })`: a write needs the app and a runner the pod holds); everything they give names its entry or record. `cascade-runtime/tools/propose` is the tools a model proposes a write with (`PROPOSAL_TOOLS`: `propose_entry`,
`propose_judgment`, `propose_retraction`), at `ask`: each writes only when the `door` it is called through asks the person and
the person says yes, and `toolsFor({ canAsk })` offers them to a door that can ask and to none that cannot. None opens an
encrypted pod. `cascade-mcp` serves them over MCP.

`replySchema` is the contract for a model's reply about a person's records (an answer, a short form, and items whose
facts each cite a record and whose absences each name the query that looked), `replyContract(pronoun)` is the words
that explain it to the model, and `checkReply` holds a reply to the schema and
every citation and absence to what the pod's store (`podFactsOf(pod.store)`) and the calls that ran say, giving each fact its verdict and the
cited record's own fields and source (`CheckedReply`). The checker trusts only those sources, never the model's words.
A fact comes back with `filled.held`: what the pod holds of the field or the `property` it names, as items by record and
part, each with its `records` and `sources`; `heldInWords(item)` words an item for a person, so an app shows those lines
(its sources mapped to places) and never words the fields itself.
Where a record says no (do not take, none known, disproven, not done, only planned…), the statement that does is the first
item whatever field the fact names, and `heldSaysNo(item)` tells it from the rest: show it always, also beside a name.
Where a person joined such a record to one that says yes, the entry reads as the yes, and the no is told only of a fact
whose `source` is that record.
An absence is backed only by a `list_entries` that would have listed the thing: of every kind, or of the kind the absence
is about (its `tie`, or the kind every one of its terms names: "penicillin allergy"), with no `status`, whole, and with a
`q` only where every term holds it beside its kind's word and no code is looked for. An entry of the pod that holds one of
its codes, or is what a term names, refuses it, listed or not. An entry that says no and names the thing backs none: it is
a fact to cite. "No active …" is no absence either: the fact is the entry's status.

The package needs only Node 24 or later. It carries everything a pod reads, at
the commits its build resolved: the code under its interface, the
store and its SQL, the vocabulary's ontologies, queries, pod layout and every conformance kit, and
each adapter's built module and tables. `components/packed.json` records
which commit of each it carries, and the release notes
name them. Nothing is fetched and no other folder is read when a pod is used.

It is built from
[cascade-runtime-js](https://github.com/the-cascade-protocol/cascade-runtime-js) by
`npm run build:package`, and every merge to its `main` attaches the tarball to a
pre-release `build-<commit>`. It is not on npm.

## LOINC

The package redistributes content from LOINC: its starter copies of the reference
tables hold LOINC's long common names, the status of its codes and its panels'
members, which an app names lab results and shows panels by. LOINC's notice, as
its license (§10.1) asks of every copy:

> This material contains content from LOINC (http://loinc.org). LOINC is
> copyright © Regenstrief Institute, Inc. and the Logical Observation
> Identifiers Names and Codes (LOINC) Committee and is available at no cost under
> the license at http://loinc.org/license. LOINC® is a registered United States
> trademark of Regenstrief Institute, Inc.

A page that names a code from the table shows the same credit, which the table's
series carries.
