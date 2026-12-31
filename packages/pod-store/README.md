# pod-store

The store a runtime keeps beside a pod: the pod's files kept as rows of tables that follow the ontology, what is worked
out from them, and the calls apps and models read it by. Every pod the runtime opens keeps one. It is derived: made
from the pod's files, and made again from them whenever it is missing or out of date.

- **`sql/layout.sql`** is the schema and the mapping in one: above each table, which subjects get a row; beside each
  column, the property it holds. Its header says how to read it.
- **`layout.md`** is the same layout as a diagram, made from that file and checked in. A test fails when it is out of
  date; `node packages/pod-store/dist/test/write-diagram.js` writes it again.
- **`src/layout.ts`** reads that file. A table or a column that does not say what it holds is refused.
- **`src/pending.ts`** holds a load's rows until every file of it is placed, then writes them in bulk.
- **`src/calls.ts`** is the entry calls: `entries` (a page of entries by kind, status, name and, for medications, whether a person's answer stands over them, sorted by name or
  date, every order total; a report's `results`, the entries of its result records, is a field a caller asks for) and `entry` (one entry,
  its members with the lead first, and each value it shows with the record and version it came from).
- **`src/notes.ts`** is `Notes`, `notes`: the notes that stand, newest first, a page at a time, found by the index on what a
  note targets and read further only for the page; and `NoteReader`, which shapes a note as `include: notes` and `notes` both give it.
- **`src/laboratory.ts`** says whether a result is a laboratory's (`stated`, `by-table`, `no`, `unknown`), which of the two lists
  hold it, and keeps each entry's answer in step with the pod's table of LOINC classes; **`src/result-details.ts`** reads the
  values a row has no words for, and a result's method, body site, specimen, order and images.
- **`src/facts.ts`** is `Facts`, what a screen reads of an entry beyond its list: `labResults` (each entry of the lab results list, which holds an observation its table calls a laboratory's or nobody has classified: its value and
  unit, and the written value and unit, and the text, of its row range's `rangeLow`, `rangeHigh` and `rangeText` (the one
  normal range for everyone its version states, when it states exactly one), else `rangeCount`), `medicationHistory`, and `recordFrom`, a record's label and where its current revision came from: `from`, the
  flat list of names, and beside it `writers` (who wrote it, each a `Writer`, an agent with its `kind`: a document's author, or the person who said it in an entry session, never
  the one who typed it nor a document's custodian),
  `documents` (each with its `id`, and its label, the day it was `retrieved` or `received` and where `retrievedFrom`, when the import
  wrote them) and `activities` (the imports and entry sessions), each apart.
- **`src/current.ts`**, **`src/entries.ts`** and **`src/entry-rows.ts`** work out each record's current version, the
  entries that join records judged the same, and each entry's row, only for the records an import or a write touches.
- **`src/matcher.ts`** and **`src/tables.ts`** are the matcher, its candidates found in one batched query, and the
  reference tables it compares with.
- **`src/reads.ts`** is `Reads`, the read calls that do not list entries: a
  record with its heads, current version, entry, history and judgments; counts of each kind; the clinical folder; the imports, a page at a time, and one import with what it did not
  carry; the subject and the profiles counted as theirs; and what waits on the person.
- **`src/writes.ts`** holds the types a write is described by: the verdicts a person gives, and the file a write made.
- **`src/index.ts`** is `PodStore`. `load` puts one file's statements in: each in the column that holds it, or in
  `other` when none does. `statements` gives every file's statements back.

A subject gets a row in every table whose rows it meets: by its class, by a property it states, or because a row of
another table names it (an agent named by a judgment, a document a revision came from), in the same file or any
other. Each property has one home among those tables: the first, in the order of the layout, that holds it.

A statement is kept in a column only when it fits exactly: its subject states the property once, in the file the
subject's row came from, with a value of the form the column holds. A later file that says the same again is noted in
`restated`. Anything else stays whole in `other`. So the tables can be wrong about where a statement belongs and still
lose nothing, and what is left in `other` is the list of what the layout does not yet cover. A row belongs to the file
loaded first, so a pod's files are loaded in a fixed order.

The database refuses nothing a file says, since files arrive in any order and the folder is the record. What the
files should never say is found by a view that lists it: `revision_of_another_record` is the first.

## Kept between sessions

A folder pod keeps its store in a file beside it, with the pod's revision it was kept at. An open that finds the same
revision reads the store as it is. A store kept at another revision is taken up to date, not made again, only when it
was kept whole (a session that did not close, a step that failed, a take that failed leave it at no revision), the pod
names what each of its files holds (`Files.identities`: a sealed pod's index names each file's sealing, a folder's files
have a size, times and an inode, a memory pod's a digest), every file the store holds is as it was when the store took it
in, and the tables' index is the one it holds: then the files that arrived from outside (a sync, another device) are
taken in. A pod's files are not write-once, so a file written again, one the pod no longer has, a pod that cannot name
what its files hold (a browser's), or a store that another build made, is made again from the files. On Node a build is
a stamp, `DERIVE_STAMP`, for the SQL and the code that work the rows out, the runtime's code that parses and names what
they are worked out from, and the parser's version (`test/derive-stamp.test.ts` fails until a change to any raises it),
with the vocabulary's layout of the pod, so a release that changes only how the store is read keeps every pod's store.
Beside the store, a file keeps what the reference tables found for the pod's codes, sealed like the store and kept for
the build that found it, so a store made again by that build does not find it again. On Node an encrypted pod keeps its
store sealed page by page with ChaCha20-Poly1305 under a key HKDF derives from the data key, beside a seal of its
revision, its build and its file's SHA-256: a file that is not byte for byte the one kept is made again. Someone who can
read the disk learns its size and when each session opened and closed it, nothing of what it holds. In a browser an
encrypted pod keeps its store in memory, and the store runs on SQLite's WebAssembly build.

The vocabulary's `queries/reads/` asks the same questions as these calls in SPARQL over the pod's files. The tests run
each over the fixtures and check that the call and the query agree.

## Running it

```
npx tsc -b packages/pod-store
node --test packages/pod-store/dist/test/*.test.js
node packages/pod-store/dist/test/load-pod.js --fixtures               # where each fixture's statements are kept
node packages/pod-store/dist/test/load-pod.js <pod folder> <database>  # the same for a pod on disk, with timings
```
