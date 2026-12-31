const LITRE =
  /(^|[./(])(Y|Z|E|P|T|G|M|k|h|da|d|c|m|u|n|p|f|a|z|y)?l($|[./)0-9+-])/g;

/** A unit as UCUM compares one: annotations dropped (annotations alone are 1), the litre's l and L one. */
export function unitOf(written: string): string {
  const bare = written.replaceAll(/\{[^{}]*\}/g, "");
  // Twice, since a match takes the character after the l, which may start the next.
  const litre = (_: string, before: string, prefix = "", after: string) =>
    `${before}${prefix}L${after}`;
  const folded = bare.replaceAll(LITRE, litre).replaceAll(LITRE, litre);
  return folded === "" && written !== "" ? "1" : folded;
}
