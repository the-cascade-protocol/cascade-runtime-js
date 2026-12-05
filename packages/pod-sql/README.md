# pod-sql: a spike

A pod's statements in one SQLite table that stays open, and the vocabulary's rules as steps in SQL. It is a spike to
measure a design, not a replacement for the runtime: nothing in the runtime calls it.

- **`sql/00-statements.sql`**: the one table a write adds to. Every statement of every file is kept, so the pod comes
  back out as the same RDF (`PodSql.nquads`, `test/round-trip.test.ts`).
- **`sql/10` to `sql/50`**: the rules, in the order the vocabulary's derivations run. Each step is a table and a view
  named `<table>_worked_out` that gives its rows from the statements and the steps before it. A refresh fills the
  tables in order; a question reads the tables.
- **`src/index.ts`**: `PodSql.written` adds a file's statements and refreshes only the steps it feeds.
- **`src/filing.ts`**: the checks a note, a judgment or a retraction is refused by, each one lookup.

## What is carried over and what is not

Carried over, and checked against today's derivations on each fixture of the vocabulary that has no table rows
(`test/steps.test.ts`): records, the judgments the ladder reads, current revision candidates, ancestry, current
revisions, current reference versions, the everyday lens, different pairs, same pairs, same records under same
servers, same organizations, the four reasons a record is left out, subjects and entries.

Not carried over: the lens's rule for a judgment that used an older reference table (M7), lead members, status and
date sources, top criticalities, lapsed Sames, the three medication derivations, narrative texts, the views, the
labels, every question, the matcher, imports, sync, archives and encryption.

## Running it

```
npx tsc -b packages/pod-sql
node --test packages/pod-sql/dist/test/steps.test.js packages/pod-sql/dist/test/filing.test.js packages/pod-sql/dist/test/round-trip.test.js
node packages/pod-sql/dist/test/check.js -v            # each step against today's derivations, fixture by fixture
node packages/pod-sql/dist/test/load-pod.js <pod folder> <database file>
node packages/pod-sql/dist/test/bench-writes.js <database file> 200
```
