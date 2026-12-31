/** What a result states of its value and unit, each a column of the lab results query or a statement of the version. */
interface ResultParts {
  readonly text?: unknown;
  readonly textUnit?: unknown;
  readonly written?: unknown;
  readonly comparator?: unknown;
  readonly unitText?: unknown;
  readonly ucumUnit?: unknown;
  readonly numerator?: unknown;
  readonly denominator?: unknown;
  readonly low?: unknown;
  readonly high?: unknown;
  readonly boolean?: unknown;
  readonly dateTime?: unknown;
  readonly timeOfDay?: unknown;
}

/** A boolean as the API gives it: `true` or `false`, whichever of its forms the version states. */
export const booleanValue = (stated: unknown): boolean =>
  stated === "true" || stated === "1";

/**
 * The value and unit of a result as the vocabulary's lab results view gives them: a quantity (with its comparator), else
 * a ratio, else a range, else the result as text, else a boolean, a date-time or a time of day; the quantity's unit as
 * written, else its UCUM unit, else the text's. A period and sampled data have none: a member gives them in parts.
 */
export function resultValue({
  text,
  textUnit,
  written,
  comparator,
  unitText,
  ucumUnit,
  numerator,
  denominator,
  low,
  high,
  boolean,
  dateTime,
  timeOfDay,
}: ResultParts): { value: unknown; unit: unknown } {
  const value =
    written != null
      ? `${String(comparator ?? "")}${String(written)}`
      : numerator != null && denominator != null
        ? `${String(numerator)}:${String(denominator)}`
        : low != null && high != null
          ? `${String(low)}-${String(high)}`
          : low != null
            ? `>=${String(low)}`
            : high != null
              ? `<=${String(high)}`
              : (text ??
                (boolean == null
                  ? (dateTime ?? timeOfDay)
                  : String(booleanValue(boolean))));
  return { value, unit: unitText ?? ucumUnit ?? textUnit };
}
