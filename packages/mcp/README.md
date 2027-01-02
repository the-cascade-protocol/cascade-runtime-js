# cascade-mcp

An [MCP](https://modelcontextprotocol.io) server on stdio over a folder of Cascade pods, for Claude Desktop, VS Code or
any MCP client to start. It offers the tools of `cascade-runtime/tools`: those that read, to every client, and
those that propose a write (`propose_entry`, `propose_judgment`, `propose_retraction`) only to a client that declares at
initialisation that it can show the person a question (MCP elicitation). Each call to one of those asks the person, and writes
only if they say yes to that call: a no, a dismissed question or no answer writes nothing. A write the person said yes to
records that a model proposed it and that the person said yes. It never opens an encrypted pod.

Install it with the cascade-runtime tarball of the same build, both in one `npm install`
(cascade-mcp names the runtime by that build's version, which no registry holds), then run
it in that folder:

```sh
npm install <cascade-runtime tarball> <cascade-mcp tarball>
npx --no-install cascade-mcp --pods <folder>
```

`--no-install` keeps npx from fetching whatever npm's registry calls `cascade-mcp`.

`<folder>` holds the pods, one folder each, as an app keeps them (`pods/` in a starter app). The reference tables the
folder holds (`.tables/`) are used as they are; `--check-tables` checks their feeds for newer tables, a network call,
when the first pod opens, and turns on `reference_table_checks`. `--runner <iri>` names the person who runs the pods, one the pods hold (the
patient or a related person): a write a model proposes is theirs and they are the one asked to say yes. Without it,
or with a person the pods do not hold, a write is refused before anyone is asked.

- `list_pods`: the pods' names.
- `list_entries`: a page of a pod's entries, filtered by kind, status and name, sorted by name or date. An entry is
  one allergy, medication or result however many sources sent it. One with `negative: true` is one its source says no of
  (not to take, not done, disproven, none known): never something the person has, takes or had done.
- `get_entry`: one entry, its records with the lead first, and each value it shows with the record and version it came
  from.
- `get_record`: one record, its current version and entry, and with `history` every revision. It counts by kind what the
  adapter reported of the record and did not write, and with `gaps` gives each with its place in the source.
- `counts`: each kind's records and entries.
- `review`: what waits on the person, one list with a kind on each item.
- `left_out`: the records no entry holds, each with why.
- `list_imports` and `get_import`: the imports, and one import with what it wrote and what its document held that its
  adapter does not carry, with what the adapter reported counted by kind, and the places of one kind with `gaps`.
- `list_activity`: every act that changed the pod, oldest first, with who said it and who wrote it down.
- `list_subjects`: whom the pod is about.
- `find_changes`: what changed in a pod's lab results after a medication started or stopped, strongest first, with the
  numbers; `finding_rows` gives the lab rows behind one, `lab_series` one test's results over time and `timeline` each
  medication's start and end. They state what changed, never why. A result flagged critical on or after the medication's day is
  always among the findings, whatever the averages are.
- `reference_table_checks`: with `--check-tables`, each variant report that differs from ClinVar today and each pair of
  medications listed as taken whose codes share an ingredient, each row citing the table version it was read from, and each check
  saying whether its series is held (`held: false` is not checked, not nothing found); without it, that the tables are off.

Everything they give names the entry or record it is about, so an answer can cite it.

## A hosted client sends what the tools return to its provider

A pod made from a person's own records is theirs to
decide about: use a model that runs on their machine, or leave that pod out.

**Claude Desktop.** In the folder you installed in, print the server's block, with absolute paths:

```sh
npx --no-install cascade-mcp --pods <folder> --settings
```

Paste it into `claude_desktop_config.json` (Settings, Developer, Edit Config); if the file already has `mcpServers`, add only the `cascade` entry inside it. Then quit Claude Desktop and start it again. The block names this Node by its full path: print it again after changing Node versions.
