# Contributing to cascade-runtime-js

[`CLAUDE.md`](CLAUDE.md) holds the rules a change here follows; read it before you add a test or a refusal.

Report a security problem privately, by email to contact@cascadeprotocol.org, never in a public issue.

## Set up

Dependencies are pinned exactly in [`package.json`](package.json) and `package-lock.json`. Use `npm ci`, not
`npm install`, so your run measures what CI measures. Two are not pinned: the reference tables and the sandbox. The
builds the lock names for them are only what `npm ci` installs so that the repository builds; `npm run builds` installs
the newest build of each default branch over them, as CI does, and `npm run builds -- --tables <commit> --sandbox
<commit>` (or a `.tgz` file for either) installs another. Run it again after every `npm ci`, which removes it, and after
any `npm install`, which puts the committed builds back without a word: `npm test` opens with a line naming the tables
and sandbox builds it runs on and whether they are the committed defaults or picked ones.

The runtime reads the vocabulary and the adapters from the repositories [`cascade-runtime.json`](cascade-runtime.json) names; CI checks them out beside this repository.

An adapter is used as its built module, `dist/` in its repository, and the runtime never builds one:

- A checkout of the adapter beside this repository that holds a built `dist/` is used as it is, where it was built
  from the commit the checkout is at. One built from another commit is refused: build it again there with
  `sh adapter.sh build --fast`. A change you have not committed is not noticed, so build again after it too; the
  run's log says when the module was built.
- A checkout with no `dist/` and nothing uncommitted uses the build its repository published for the commit it is at.
- With no checkout, the newest published build of the adapter's default branch is used, or the head of the pull
  request your pull request names on a `Depends-On:` line.

The tests reach no network. `npm test` finds each adapter's module before it starts, and downloads into `build/cache`
what it needs; `npm run adapters` does only that, for a run of single test files.

## What a pull request must pass

Two checks are required, **`compatibility`** and **`ready-to-merge`**. The docs site is built on a pull request that
touches what it is made from, by the path rules of the `changes` job in
[`.github/workflows/check.yml`](.github/workflows/check.yml), and after every merge. The installed package is tested after
every merge. The starter kit is tested every night, and after a merge that touches what it is made from. The suite runs
on the WebAssembly build on a pull request, on the native build after a merge, and on both every night. To run every job
on a branch, for a change to that workflow say, use `gh workflow run check.yml --ref <branch>`.

A run on `main` picks the vocabulary's newest commit and each adapter's newest build once, in the `builds` job, and every
job that reads them uses those, so the published package holds the vocabulary and the adapters its tests read.

The `store work` job counts the steps SQLite takes for each statement of an import, a match and every read, on pods of
several shapes, and fails when one takes more than twice what the kept counts say, or less than half; the statements of a
step are held together the same way. The kept counts, main's, are
`packages/cascade-runtime/test/store-work/counts.tsv`. When the change is wanted, run
`npm run store-work -- record --reason "<why>"` and commit what it writes; `record` prints every count that rose, under
twice too, so give the reason for those in the pull request. A change to `layout.sql`, `derived.sql` or `measure.ts` needs
`npm run store-work -- statistics` before `record`. Two open pull requests that both record conflict: take either side's
files and record again. To time a pod instead, plain or encrypted, use
`npm run time:pod -- mixed 1000`.

## Pull requests

Do not put a closing keyword (`closes`, `fixes`, `resolves`) before an issue the pull request does not finish: GitHub
closes it whatever the rest of the sentence says.

A change the runtime must follow from the vocabulary, or the starter kit from the runtime, is two pull requests, each
naming the other on a `Depends-On: <full URL>` line (the short form is rejected), both from branches of the repositories
themselves; see cascade-bridge-spec's [`compatibility.md`](https://github.com/the-cascade-protocol/cascade-bridge-spec/blob/main/compatibility.md).

## Tests that compare with the vocabulary

The runtime keeps copies of some things in cascade-vocabulary: the description of its calls, the naming rules, the
fields. `npm run test:vocabulary` runs the tests that compare those copies with the vocabulary beside this repository,
and cascade-vocabulary's `compatibility` check runs it before a merge there. A vocabulary change the runtime has not
followed is then red on its own pull request, not on every pull request here. A test that turns red here because a
vocabulary change merged without its runtime half joins the list in
[`scripts/test-vocabulary.mjs`](scripts/test-vocabulary.mjs).

When both halves are green, and this repository's half is up to date with `main`, merge the vocabulary, then any
adapters, then the runtime, one straight after the other. A run that starts between those merges can be red:
once the last one is in, update the branch, since running it again tests the old merge.
