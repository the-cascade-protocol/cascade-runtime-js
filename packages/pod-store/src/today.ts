/**
 * The day it is where the person is, as year, month and day: what a read compares an end still to come with (the vocabulary's
 * runtime/currency.feature, C6h). Never written in the store, whose rows are the same on any day.
 */
export function today(): string {
  const now = new Date();
  return [
    String(now.getFullYear()).padStart(4, "0"),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");
}
