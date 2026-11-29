# Contributing to cascade-runtime-js

Thank you for helping. This repository is the reference runtime of the Cascade Protocol, in TypeScript: it files what
arrives into a pod and answers questions from it, in Node or entirely in a browser, and proves itself against the
vocabulary's executable examples. [`README.md`](README.md) names the parts, and [`CLAUDE.md`](CLAUDE.md) holds the rules a
change here follows; read it before you add a test or a refusal.

Report a security problem privately, by email to contact@cascadeprotocol.org, never in a public issue.

## Set up

You need Node.js 24 or newer and git.

```sh
git clone git@github.com:<you>/cascade-runtime-js.git
cd cascade-runtime-js
npm ci
npm run builds
```

Dependencies are pinned exactly in [`package.json`](package.json) and `package-lock.json`. Use `npm ci`, not
`npm install`, so your run measures what CI measures. Two are not pinned: the reference tables and the sandbox. The
builds the lock names for them are only what `npm ci` installs so that the repository builds; `npm run builds` installs
the newest build of each default branch over them, as CI does, and `npm run builds -- --tables <commit> --sandbox
<commit>` (or a `.tgz` file for either) installs another. Run it again after every `npm ci`, which removes it, and after
any `npm install`, which puts the committed builds back without a word: `npm test` opens with a line naming the tables
and sandbox builds it runs on and whether they are the committed defaults or picked ones.

## Run the tests

These are the commands CI runs:

```sh
npm run typecheck
npm run lint
npm test
```

`npm test` transpiles without checking types, so run `npm run typecheck` before you push. `npm run format` fixes what the
formatting check in `npm run lint` finds. The suite runs in seconds. While you work, pass node's own test flags through
it, for example `npm test -- --test-name-pattern="<words from a test name>"`. The suite runs at most 3 test files at once
(one fewer than your processors if that is less) and fails a test or hook that takes longer than 300 seconds, naming it;
`CASCADE_TEST_CONCURRENCY` and `CASCADE_TEST_TIMEOUT` (milliseconds) change either. It does not pass `--test-force-exit`,
which ended the run before the JUnit reporter had the last events and left describes unclosed in the report; a test that
hangs on an open handle is ended by the timeout, and a hung job by its `timeout-minutes`.

The runtime reads the vocabulary and the adapters from the repositories [`cascade-runtime.json`](cascade-runtime.json) names; CI checks them out beside this repository.

The conformance command runs every example of the vocabulary's feature files against this runtime. It is the slower
check, so run it when you change a rule:

```sh
npm run conformance -- --report earl.nt   # every example and each kit's checks, as one EARL report
```

`npm run conformance` is for conformance testing only, as the Bridge's command
line is. Its exit code means nothing; the report does. It reads every feature
file of the vocabulary, under `runtime/` and each kit's under `conformance/`,
with Gherkin's own parser, and reports each example, and each kit's four checks
that are not examples (the final views equal the kit's `expected/`, where it saves any, every file conforms to
the vocabulary's shapes, every name follows its rule, every file is where the
layout says). Each step of `runtime/steps.md` is implemented once, in
`packages/runtime/src/phrases.ts`; the steps examples share are replayed once,
and a failed example's report names its rule and the step that failed.
`--folder <repository>=<folder>` hands in a folder for a repository, and
`--feature <path>` runs only that feature file of the vocabulary.
`--sql-only <fixture or .sql path>` (repeatable) makes only the SQL comparisons of that fixture, or of that query, as a vocabulary's author checks one `.sql` against its `.rq`: it prints each, writes no report, and exits 1 when one fails or a name chooses none. It reads the vocabulary beside this checkout, so it refuses `--folder`, which is read only where there is none. A fixture whose manifest names `queries/views/` also has its screens filled keyed to each change a run may be given and compared with a whole fill. The checks that need no fixture (each `.sql` in its parts, each screen table emptied where it is filled, the shipped statistics rows, and that each query gives a row on some fixture, each view's screen on some fixture whose screens are filled keyed) are made by the full command only.

`npm test` does not run the command: the cases that assert on a conformance report are skipped. With
`CASCADE_CONFORMANCE_REPORT=<report>` they run against that report; CI's `conformance (native)` job does that on every
event, with the report it wrote. A pull request's CI runs the command once, on Oxigraph's native build; a push to
main and the nightly run run it on the WebAssembly build and the native build,
and every example and check must have the same outcome on both.

CI runs the suite once, in two parts: `node scripts/test.mjs --listed --test-randomize` runs the test files each package's
`test/spec.json` lists as `randomOrder` in a random order, and `node scripts/test.mjs --unlisted` runs the others as
written. To repeat a random-order run, transpile, then run the first with the seed from the log:

```sh
node scripts/transpile.mjs
node scripts/test.mjs --listed --test-randomize --test-random-seed=N
```

## What a pull request must pass

CI runs on every pull request, and a red check is a reason not to merge. Two checks are required, **`compatibility`**
and **`ready-to-merge`**. `compatibility` reports the result of the jobs a pull request runs (and, on the nightly run
and a run started by hand, every job below that runs after the merge); `ready-to-merge` is its own check.

A pull request waits for the jobs that can show a logic break: `lint and types`, `tests and conformance`,
`conformance (native)` and `package`. The jobs that guard a platform, the starter, the installed package or the docs site run
after the merge, on a push to `main`, nightly and on a run started by hand, where a red one is the next fix; `git bisect`
finds the commit. A pull request also runs one of them when it touches what that job guards: the `changes` job at the top of
`.github/workflows/check.yml` holds the three path rules (`docs` for `docs site` and `external links`, `starter` for the
starter-kit jobs and `starter (windows-latest)`, `install` for `database (...)` and `package-install (...)`), and reads the
pull request's body for a `Depends-On:` line naming a starter kit pull request. Read the rules there; a copy here would drift.

A change to `.github/workflows/check.yml` sets none of them: run `gh workflow run check.yml --ref <branch>`, which runs every
job, to see what the change does to the jobs it moves. `live links` asks the deployed site, and runs nightly and by hand only.

- **`lint and types`**: the type check, the lint and formatting, and that the website's chrome is copied as it is
  (`node scripts/sync-chrome.mjs --check`). It takes about two minutes and no test job waits for it (only `compatibility` does), so a mistake of
  these kinds shows red while the long jobs run. The chrome check passes, with a warning on the run, whenever the
  website's preview cannot be read, which today is always (it answers with a Cloudflare Access sign-in page); it
  catches a stale copy only where the website can be read.
- **`tests and conformance`**: the suite, run once: the test files each package's `test/spec.json` lists as
  `randomOrder` in a random order (a test that needs another to run first fails here; the seed is in the log), then the
  others as written. On a nightly run, or one started by hand, it also runs the conformance command over the vocabulary and the adapters, on the
  WebAssembly build; on a pull request that is the next job's, which runs it once, on the native build, and the cases
  that assert on its report. Name a test to read as behaviour: its top-level `describe` is a heading of the tests page, in the order
  the page's files and lines write them, and nothing checks the grammar of a name. A package's `test/spec.json` holds only
  its `about` line, its `build` list and its `randomOrder` files.
- **`conformance (native)`**: Oxigraph's native build, built here, the production engine. On a pull request it runs the
  conformance command once, on that build, posts its table on the pull request and checks the report it wrote; on a push to
  main and the nightly run it runs the command on each build and checks that every example and check has the same
  outcome on both. It runs beside `tests and conformance`, so a pull request waits for the longer of the two.
- **`tests (native)`**: the suite on the native build. It runs on a push to main and nightly, not on a pull request,
  where the suite runs once, in `tests and conformance`, on the WebAssembly build. A test that fails only on the native
  build is found after the merge, and a red main is the next fix.
- **`docs site`**: builds the package and the pages, and runs the browser tests in Chromium. After the merge, and on a
  pull request that touches the site's sources.
- **`starter-kit (...)`**: after the merge, and on a pull request that names a starter kit pull request: four jobs (`suites`, `browser`, `app`, and `app, chat,mcp`) in which this pull request's
  package, packed, is run under the [starter kit](https://github.com/the-cascade-protocol/cascade-starter-kit)'s tests, so a change
  that breaks the app a person starts from is seen before it merges.
- **`ready-to-merge`**: holds a pull request until every pull request it depends on can merge (see "A change that spans
  two repositories").

Other jobs run too: `package` packs the package on every pull request; after the merge `starter (<system>)` makes an app on
each system the package supports, `package-install (<system>)` and `database (<system>)` install it and open a sealed
database, and `external links` checks the links of the built pages.

## Working on this repository

The runtime loads the Bridge and the adapters in-process. The vocabulary's
conformance kits are four people's stories: Alex Rivera's, from Apple Health
exports, Priya Natarajan's, from exports and C-CDA files together, Martin
Okafor's, two FHIR reports of one variant beside what ClinVar says today, and
Tamsin Vale's, one hospital's record pulled twice a year apart.

To build Alex's pod and the site that documents it, with
`priya-natarajan`, `martin-okafor` or `tamsin-vale` in place of `alex-rivera` for the others:

```sh
npm run build:example alex-rivera        # the pod, then the site
npm run build:example-pod alex-rivera    # generates build/alex-rivera/pod from the story
npm run build:example-site alex-rivera   # generates build/alex-rivera/site from that pod
npm run build:pages                      # the whole Pages tree in build/pages: every kit's pod and site, the newcomer's page, the eval report, the spec and the conformance results
npm run build:pages -- --no-kits         # the same without what is made of the kits, which is most of the time
npm run build:pages -- --no-explorers    # the same without the adapters' explorers, which need Python 3.10+ with rdflib; without the flag a build that cannot make one fails
npm run build:pages -- --report earl.ttl # with that conformance report, its table.md beside it, in spec/ and conformance/; without one every result reads not run
npm run build:spec                       # every rule beside its note and its result in build/conformance/earl.nt, in build/spec
```

`npm run build:pages` also makes each adapter's explorer with
cascade-bridge-spec's `scripts/adapter_explorer.py`, read from the sibling
checkout or else its default branch, so it needs Python 3.10 or later with
`rdflib` (`PYTHON` names the interpreter when it is not `python3`). An adapter
whose explorer cannot be made is listed as not available and the build goes on.

Open `build/alex-rivera/site/index.html`. The pod is the vocabulary's
`conformance/alex-rivera/` replayed with the Bridge's saved output, so it needs
only Node, and with the kit's own tables, which `npm run conformance` and
`npm run build:example` need. `npm run build:pages` replays each kit on the
package's starter copies instead, as a made app's `replayKit` does, so that a
published pod cites only the tables a pod the app creates is given. The site is
built from any pod folder: `--pod <folder>` reads another, `--out <folder>`
writes elsewhere and `--lens <lens>` builds it under another lens. Every
question on the site says how to ask it yourself:

Beside the page the site writes `explorer.json`, the data of the pod's explorer:
the pod's files with what wrote each, its log, its views and their entries, the
queries that define them, and, for a kit's pod, the kit's steps and cases. It
leaves out the files' bodies, the queries' text and the answers' rows, which are
read from `pod/`, `queries/` (every query of the vocabulary) and `answers.json`.
Its type is `ExplorerData` in `packages/site/src/explorer.ts`.

```sh
npm run ask -- <name> "<question>"            # one question's rows, under the runtime's lens
npm run graphdb -- <name> <GraphDB's URL>     # a repository <name>, holding the pod and its questions
```

An eval run (the pod against the same records read as files, judged blind) is
one command, and a finished run is committed by recording it. CI publishes
every recorded run at
[the eval runs](https://reference.cascadeprotocol.org/evals/):

```sh
node packages/evals/dist/src/cli.js run --config small-models   # plans; prints the jobs and the estimate
node packages/evals/dist/src/cli.js run --run <id> --go         # the subjects, the judges, then finish
npm run evals:record packages/evals/runs/<id>                   # copies it into packages/evals/history/
npm run evals:report -- --history                               # the published site, built locally
```

[`packages/evals/README.md`](packages/evals/README.md) says what a run holds,
the configs, and how it is scored.

### How fast it is

[Performance history](https://reference.cascadeprotocol.org/perf/) draws a chart for each measurement over main's builds and the nightly runs: the headline times (a fresh pod's import and first screen, a reopened pod's first answer, a page of answers, closing) and the slowest stages inside each. Lower is better; hover a point for what it measures, its range over three runs and the commit. Nothing alerts or fails on a slowdown. [The sentences](packages/cascade-runtime/test/perf-glossary) say in plain words what each scenario, data set and stage is; a sentence for a new timed step is welcome and optional, and a step with none shows under its own name. `npm run perf` makes the same file locally; a pull request is shown its before and after against main in a comment.

To see where the time of a build went, [each build's flame graphs](https://reference.cascadeprotocol.org/perf/runs/) open in speedscope: a trace of a probed run, every step nested inside the step that called it (_Where the time went_), and a CPU profile of an unprobed run, every function the processor was sampled in (_Which code took it_). A pull request's are the artifact `perf-flame` of its `perf` run: download it, and drop a `.trace.json` or a `.cpuprofile` into [the viewer](https://reference.cascadeprotocol.org/perf/speedscope/). Locally, `npm run perf -- --profiles <folder>` writes them. The rows `<scenario>/self/<step>` of the file are each step's own time, which leaves out the steps inside it and so points at what to change.

### The developer story

There are five: two, one per epic, the get-started page's script, and two of an app's core. `developer-story/allergies.mjs` is what an app would write against the package
`cascade-runtime`: open a pod, look at Alex's first export, import it as hers
and print her active allergies. It is the developer story of
[#20](https://github.com/the-cascade-protocol/cascade-runtime-js/issues/20) and that epic's
acceptance test. `packages/runtime/test/developer-story.test.ts` runs it and
compares its rows with the replay of her story through `J1`.

`developer-story/medications.mjs` is the developer story of
[#70](https://github.com/the-cascade-protocol/cascade-runtime-js/issues/70) and its
acceptance test. Priya Natarajan's first Apple Health export and first C-CDA
download from Kestrel Harbor Hospital, synthetic, are in her kit's
`scripted-input/priya/downloads/` in the vocabulary. The script looks at each
and imports it as hers, then prints her active medications: lisinopril, which
both formats carry, as one entry, and amlodipine, which only the C-CDA has. The
same test file runs it and checks those rows.

`developer-story/first.mjs` is the get-started page's script for an app of one's own. It takes Alex's first export (`x-e2`)
from `cascade-runtime/samples`, looks at it, imports it as hers and prints her four active allergies, each with the
record it came from. The same test file runs it, on the installed package in CI, and checks the source and the
allergies it prints; the page copies the script, so a change to what it prints is a change to the page.

`developer-story/app.mjs` and `developer-story/review.mjs` are an app's core on `cascade-runtime/app`: the first loads
Alex's sample through `J1` and prints her active allergies through `podApi`, which the same test checks against the
replay; the second loads her whole sample and prints what needs review as `worthALook` says it, one sentence.

### The package

`packages/cascade-runtime` is the package an app installs. It is not on npm:

```sh
npm run build:package    # build/cascade-runtime-0.0.0-commit-<commit>.tgz, build/cascade-mcp-0.0.0-commit-<commit>.tgz and build/release-notes.md
```

The tarball holds the package's code, the workspaces under it and the Bridge's
build, bundled, and the vocabulary's and each adapter's files at the head of
each default branch when it ran, which `components/packed.json` records.
Installed, it reads nothing outside its own folder. CI installs it into an empty
folder on Linux, Windows and macOS and runs the developer story there, and every
merge to `main` attaches it to the pre-release `build-<commit>` under
[releases](https://github.com/the-cascade-protocol/cascade-runtime-js/releases), from which
an app installs it by its URL. `cascade-mcp`, packed beside it, depends on it at
the same commit: install the two tarballs in one `npm install`, then run
`npx --no-install cascade-mcp --pods <folder>` in that folder. `--no-install` matters:
without it, npx run elsewhere fetches whatever npm's registry calls `cascade-mcp`.

The pack keeps the reference tables' row files it fetches in
`~/.cache/cascade-runtime/rows` (under `$XDG_CACHE_HOME` when that is set), or
in the folder `CASCADE_ROWS_CACHE` names; `CASCADE_ROWS_CACHE=""` keeps none.
Each pack drops the files no pack has read for 30 days, and the folder is safe
to delete.

### Which version of each component a run uses

Nothing pins a version, as
[cascade-bridge-spec's `compatibility.md`](https://github.com/the-cascade-protocol/cascade-bridge-spec/blob/main/compatibility.md)
says. `cascade-runtime.json` names the vocabulary and the adapters by
repository, and names the importers and the lens. For each, first match wins:

1. a sibling checkout, in the folder beside this one named as the repository,
   as it is on disk; the run prints its commit and how many files it has
   uncommitted;
2. a folder handed in with `--folder`, as the compatibility tooling does;
3. otherwise the head of its default branch as it is when the run starts,
   fetched into `build/cache/`; the run prints the branch and the commit.

A worktree looks for each sibling beside itself first, then beside the checkout
it was made from. An adapter is given the files its description lists, and the
vocabulary repository its `bridge:cascadeVocabularyRepository` names, resolved
the same way.

The Bridge is a build cascade-bridge-rs publishes as the release
`build-<commit>`, for every commit of its default branch and every head of a
pull request from the repository itself. A sibling `cascade-bridge-rs`
checkout's `package/dist`, then that of a checkout handed in with `--folder`,
is used only when it was built from the checkout as it is; otherwise the release
of the commit that checkout is at, and a checkout with uncommitted files and no
build of them stops the run. With no checkout, the commit is picked as a
counterpart is: in CI, the head of an open cascade-bridge-rs pull request reached
by `Depends-On:` lines, else the head of its branch named like the one the run
is on, else the newest commit of its default branch with a release; locally, the
last. Each pull request is read as the compatibility tooling read it, from the file
it names in `CASCADE_PULL_REQUESTS`, else from GitHub's API, except that with no
token the pull request under test is the one the run's event carries, so a run
naming nothing asks the API nothing. A picked commit with no release yet stops the run, saying how it was
picked. The release is downloaded into `build/cache/` and checked against the
digest it gives. The run says which it used, and why a checkout's build was passed over.

Each is named, as `runtime/rules.md` N8 says, by its tree at the commit it is
at, so an EARL report names the same entries on every machine.

CI runs the compatibility check on every pull request and nightly, never on a
push to `main`, where each job shows its own result. `compatibility.json` declares this repository to it as a
runtime: it checks the vocabulary and the adapters out beside this repository,
picked as any counterpart is, and runs `npm run conformance` on them, on Oxigraph's published native build where the
run is on Linux x64 (`scripts/compatibility-host.mjs` fetches it and sets `CASCADE_OXIGRAPH=native`; a run that sets
`CASCADE_OXIGRAPH` itself keeps its choice). The tests
and the pod build then read those checkouts. On a pull request the check is the
jobs side by side that "What a pull request must pass" lists, and `compatibility` is the job that
reports once they have. CI publishes each kit's pod and site,
Alex's, Priya's, Martin's and Tamsin's, as an artifact, and on a push to `main` builds the pages from the head of every
default branch and deploys them.

## Commits and pull requests

Use conventional commits: `feat(runtime): ...`, `fix(resolver): ...`. Why a change was made goes in its message, never in
a comment in the file.

Write the pull request description so a reader can tell what changed and why. Do not put a closing keyword (`closes`,
`fixes`, `resolves`) before an issue the pull request does not finish: GitHub closes it whatever the rest of the
sentence says.

## A change that spans two repositories

A change the runtime must follow from the vocabulary, or the starter kit must follow from the runtime, is two pull
requests. Each names the other in its description, on a line of its own, with the full URL:

```
Depends-On: https://github.com/the-cascade-protocol/cascade-starter-kit/pull/123
```

The short `owner/repo#123` form is rejected. The `tests and conformance` and `starter-kit` jobs then run the other
repository's pull request together with yours, and `ready-to-merge` holds each until the other can merge. Nothing pins
one repository to a commit of another: a pull request that names no other is tried against the other repository's
branch of the same name as the branch it targets, and failing that its default branch. Editing a description to add or
cut a line re-runs the checks that read it; if the named pull request changes after your checks have run, re-run yours
with `gh run rerun`.

A named pull request must be from a branch of the repository itself: one from a fork fails the check. A contributor
without write access to the other repository asks a maintainer to open the counterpart.

The full rules are in cascade-bridge-spec's
[`compatibility.md`](https://github.com/the-cascade-protocol/cascade-bridge-spec/blob/main/compatibility.md). For a change to a rule,
the vocabulary's [`CONTRIBUTING.md`](https://github.com/the-cascade-protocol/cascade-vocabulary/blob/main/CONTRIBUTING.md) says how
the other half is made.

## Licence

Contributions are under the licence the repository states: Apache-2.0, in [`LICENSE`](LICENSE).
