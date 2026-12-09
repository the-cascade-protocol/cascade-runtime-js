# pod-store

A pod's files kept as rows of tables that follow the ontology, and the same statements written back out. Nothing in
the runtime calls it yet.

- **`sql/layout.sql`** is the schema and the mapping in one: above each table, which subjects get a row; beside each
  column, the property it holds. Its header says how to read it.
- **`layout.md`** is the same layout as a diagram, made from that file and checked in. A test fails when it is out of
  date; `node packages/pod-store/dist/test/write-diagram.js` writes it again.
- **`src/layout.ts`** reads that file. A table or a column that does not say what it holds is refused.
- **`src/reads.ts`** is `Reads`, the read calls of #1124 that do not list entries: a
  record with its heads, current version, entry, history and judgments; counts of each kind; the clinical folder; the imports, a page at a time, and one import with what it did not
  carry; the subject and the profiles counted as theirs; and what waits on the person.
- **`src/writes.ts`** is `PodWrites`: a person's judgment, its withdrawal and a note, each checked with point queries,
  filed where the pod layout files it, loaded at once, and the current revision and entry of each record it touches worked out again.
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

## What is here and what is not

Here: the tables every pod has (records, revisions, versions, judgments, assertions, snapshots, activities,
associations, agents, documents), the loader, the export.

Not here yet: what a version says of its kind (a medication's drug name, a result's value), so a version's row holds
only the record it is a version of; any rule; imports.

## Running it

```
npx tsc -b packages/pod-store
node --test packages/pod-store/dist/test/*.test.js
node packages/pod-store/dist/test/load-pod.js --fixtures               # where each fixture's statements are kept
node packages/pod-store/dist/test/load-pod.js <pod folder> <database>  # the same for a pod on disk, with timings
```
