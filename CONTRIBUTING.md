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

## What a pull request must pass

Two checks are required, **`compatibility`** and **`ready-to-merge`**. Jobs that guard a platform, the starter, the
installed package or the docs site run after the merge unless a pull request touches what they guard, by the path rules
of the `changes` job in [`.github/workflows/check.yml`](.github/workflows/check.yml). A change to that workflow sets none
of them: run `gh workflow run check.yml --ref <branch>`, which runs every job, to see what the change does to the jobs it
moves.

## Pull requests

Do not put a closing keyword (`closes`, `fixes`, `resolves`) before an issue the pull request does not finish: GitHub
closes it whatever the rest of the sentence says.

A change the runtime must follow from the vocabulary, or the starter kit from the runtime, is two pull requests, each
naming the other on a `Depends-On: <full URL>` line (the short form is rejected), both from branches of the repositories
themselves; see cascade-bridge-spec's [`compatibility.md`](https://github.com/the-cascade-protocol/cascade-bridge-spec/blob/main/compatibility.md).
