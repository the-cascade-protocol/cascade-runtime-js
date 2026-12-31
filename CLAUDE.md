# cascade-runtime-js — Agent Context

## The rules

- **The core knows five interfaces, `Files`, `Adapter`, `Store`, `IdsAndTime`
  and `Database`, and nothing behind them.** What needs Node is under
  `packages/runtime/src/node/`; nothing else imports from there. What needs a
  browser is under `packages/runtime/src/web/`; only the package's browser
  entry, `packages/cascade-runtime/src/browser/`, imports from there.
- **In the core, only an import and a matcher run get a random ID**, from
  `IdsAndTime.newId`, random on every run, in use and in replay. Outside it, the
  package `cascade-runtime` mints a new pod's naming base and subject's ID, and
  each person's judgment's IRI, on an app's behalf; nothing else ever does.
  Everything else is named by its rule from its inputs.
- **Tests assert meaning, never bytes.** Nothing compares bytes or whole files,
  and a test never names a run-dependent thing (an import, an entry session, a
  revision) by IRI: it reaches an import through its step, a revision through
  its record and position.
- **Fewer, better, faster tests.** One test per behaviour, on the smallest input
  that shows it; before adding one, change the test that already shows the
  behaviour. No combinatorial padding. Build a pod or a dataset once and share
  it.
- **Bad input is a refusal, never a plain `Error` that escapes.** A step given
  input the rules refuse throws `Refusal`, from `packages/runtime/src/step.ts`:
  it writes nothing, the replay records why and goes on. Any other error stops
  the replay, and says the runtime is broken, never that an input was bad.
  Refusals are tested once, as a table of each input and the reason it is
  refused, not one test per case.
- **A rule is implemented where its examples say,** and an example is passed,
  never skipped: a step the runtime cannot yet perform fails its examples,
  naming the step's kind.

## Conventions

- No comment that restates a name, a type or another file.

## Nightly runs

Some checks run only at night, and nobody is told when one fails. Look at the last nightly run of each workflow when you
start or plan an epic, and when a wave or other large part of one is done; not in between:
`gh run list --event schedule --limit 5`. A failure gets an issue, or a line on the one it has, before new work is
planned. Look also at when it last ran: a nightly run that has stopped shows no failure.
