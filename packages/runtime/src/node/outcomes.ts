import type { Assertion } from "../conformance.js";

/** The counts of the outcomes of the assertions, as a line. */
export function summary(assertions: readonly Assertion[]): string {
  const count = (outcome: Assertion["outcome"]): number =>
    assertions.filter((a) => a.outcome === outcome).length;
  return `${assertions.length} tests: ${count("passed")} passed, ${count("failed")} failed, ${count("inapplicable")} inapplicable`;
}

/** The conformance command's exit code: 0 when every check passed or was left untested, 1 when any other did not. */
export const exitCodeOf = (assertions: readonly Assertion[]): number =>
  assertions.every(
    ({ outcome }) => outcome === "passed" || outcome === "untested",
  )
    ? 0
    : 1;
