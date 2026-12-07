# pod-store

A pod's files kept as rows of tables that follow the ontology, and the same statements written back out. Nothing in
the runtime calls it yet.

- **`sql/layout.sql`** is the schema and the mapping in one: above each table, which subjects get a row; beside each
  column, the property it holds. Its header says how to read it.
- **`layout.md`** is the same layout as a diagram, made from that file and checked in. A test fails when it is out of
  date; `node packages/pod-store/dist/test/write-diagram.js` writes it again.
- **`src/layout.ts`** reads that file. A table or a column that does not say what it holds is refused.
- **`src/index.ts`** is `PodStore`. `load` puts one file's statements in: each in the column that holds it, or in
  `other` when none does. `statements` gives every file's statements back.

A statement is kept in a column only when it fits exactly: its subject states the property once, in the file the
subject's row came from, with a value of the form the column holds. Anything else stays whole in `other`. So the
tables can be wrong about where a statement belongs and still lose nothing, and what is left in `other` is the list of
what the layout does not yet cover.

The database refuses nothing a file says, since files arrive in any order and the folder is the record. What the
files should never say is found by a view that lists it: `revision_of_another_record` is the first.

## What is here and what is not

Here: the tables every pod has (records, revisions, versions, judgments, assertions, snapshots, activities,
associations, agents, documents), the loader, the export.

Not here yet: what a version says of its kind (a medication's drug name, a result's value), so a version's row holds
only the record it is a version of; any rule; any write path.

## Running it

```
npx tsc -b packages/pod-store
node --test packages/pod-store/dist/test/placing.test.js packages/pod-store/dist/test/round-trip.test.js
node packages/pod-store/dist/test/load-pod.js --fixtures               # where each fixture's statements are kept
node packages/pod-store/dist/test/load-pod.js <pod folder> <database>  # the same for a pod on disk, with timings
```
