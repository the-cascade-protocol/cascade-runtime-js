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
it, for example `npm test -- --test-name-pattern="<words from a test name>"`. Do not pass `--test-force-exit`: it ends the run before the JUnit reporter has the last events
and leaves describes unclosed in the report.

The runtime reads the vocabulary and the adapters from the repositories [`cascade-runtime.json`](cascade-runtime.json) names; CI checks them out beside this repository.

The conformance command runs every example of the vocabulary's feature files against this runtime. It is the slower
check, so run it when you change a rule:

```sh
npm run conformance -- --report earl.nt   # every example and each kit's checks, as one EARL report
```

`npm run conformance` is for conformance testing only: its exit code means nothing, the report does. It reads every
feature file of the vocabulary with Gherkin's parser and reports each example and each kit's checks
([`the-kit.feature`](https://github.com/the-cascade-protocol/cascade-vocabulary/blob/main/runtime/the-kit.feature)); each
step of `runtime/steps.md` is implemented once, in `packages/runtime/src/phrases.ts`.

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

Name a test to read as behaviour: its top-level `describe` is a heading of the tests page, in the order the page's files
and lines write them, and nothing checks the grammar of a name. A package's `test/spec.json` holds only its `about` line,
its `build` list and its `randomOrder` files.

## Working on this repository

The runtime loads the Bridge and the adapters in-process; the vocabulary's kits are under its `conformance/`.

To build Alex's pod and the site that documents it, with
`priya-natarajan`, `martin-okafor` or `tamsin-vale` in place of `alex-rivera` for the others:

```sh
npm run build:example alex-rivera        # the pod, then the site
npm run build:example-pod alex-rivera    # generates build/alex-rivera/pod from the story
npm run build:example-site alex-rivera   # generates build/alex-rivera/site from that pod
```

Open `build/alex-rivera/site/index.html`. The pod is the vocabulary's
`conformance/alex-rivera/` replayed, its downloads converted by the Bridge and
the adapters beside this checkout, and with the kit's own tables, which `npm run conformance` and
`npm run build:example` need. `npm run build:pages` replays each kit on the
package's starter copies instead, as a made app's `replayKit` does, so that a
published pod cites only the tables a pod the app creates is given. The site is
built from any pod folder: `--pod <folder>` reads another, `--out <folder>`
writes elsewhere and `--lens <lens>` builds it under another lens. Every
question on the site says how to ask it yourself:

```sh
npm run ask -- <name> "<question>"            # one question's rows, under the runtime's lens
npm run graphdb -- <name> <GraphDB's URL>     # a repository <name>, holding the pod and its questions
```

## Commits and pull requests

Use conventional commits: `feat(runtime): ...`, `fix(resolver): ...`. Why a change was made goes in its message, never in
a comment in the file.

Write the pull request description so a reader can tell what changed and why. Do not put a closing keyword (`closes`,
`fixes`, `resolves`) before an issue the pull request does not finish: GitHub closes it whatever the rest of the
sentence says.

## A change that spans two repositories

A change the runtime must follow from the vocabulary, or the starter kit from the runtime, is two pull requests, each
naming the other on a `Depends-On: <full URL>` line (the short form is rejected), both from branches of the repositories
themselves; see cascade-bridge-spec's [`compatibility.md`](https://github.com/the-cascade-protocol/cascade-bridge-spec/blob/main/compatibility.md).

## Licence

Contributions are under the licence the repository states: Apache-2.0, in [`LICENSE`](LICENSE).
