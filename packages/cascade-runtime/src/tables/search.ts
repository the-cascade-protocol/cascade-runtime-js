import { iri } from "@cascade-runtime/runtime";
import { notation } from "../rows.js";
import { PAGE_SIZE, CASCADE, DEFAULT_TABLE_VERSION } from "./constants.js";
import { currentOfKind, ofAKind } from "./references-index.js";
import type { Searched, TablesContext } from "./types.js";

export async function search(
  context: TablesContext,
  series: string | readonly string[],
  text: string,
  page = 1,
): Promise<Searched> {
  const versions = await versionsOf(context, series);
  if (versions.length === 0)
    return { total: 0, offset: 0, size: PAGE_SIZE, found: [] };
  const wanted = text.trim().toLowerCase();
  const offset =
    Number.isInteger(page) && page > 1 ? (page - 1) * PAGE_SIZE : 0;
  const [{ total, codes: shown }, { uriSpaces }] = await Promise.all([
    context.reads.search(
      versions,
      wanted === "" ? [] : await namesVersions(context),
      wanted,
      offset,
      PAGE_SIZE,
    ),
    context.terms(),
  ]);
  const targets = new Map(
    await Promise.all(
      shown.map(
        async (code) =>
          [
            code,
            [
              ...new Set(
                (
                  await Promise.all(
                    versions.map((version) =>
                      context.reads.mapsTo(version, code),
                    ),
                  )
                ).flat(),
              ),
            ],
          ] as const,
      ),
    ),
  );
  const mapsTo = (code: string): readonly string[] => targets.get(code) ?? [];
  const about = await context.about([...shown, ...shown.flatMap(mapsTo)]);
  return {
    ...(versions.length === 1 ? { version: versions[0] } : {}),
    total,
    offset,
    size: PAGE_SIZE,
    found: shown.map((code) => ({
      code,
      notation: notation(uriSpaces, code),
      about: about.get(code),
      mapsTo: mapsTo(code).map((target) => ({
        code: target,
        notation: notation(uriSpaces, target),
        about: about.get(target),
      })),
    })),
  };
}

export async function codeNamed(
  context: TablesContext,
  series: string | readonly string[],
  written: string,
): Promise<string | undefined> {
  for (const version of await versionsOf(context, series)) {
    const code = await context.reads.codeNamed(version, written);
    if (code !== undefined) return code;
  }
  return undefined;
}

/** The current version of each series given that the app holds. */
async function versionsOf(
  context: TablesContext,
  series: string | readonly string[],
): Promise<string[]> {
  const { index } = await context.references();
  return (typeof series === "string" ? [series] : series).flatMap((each) =>
    ofAKind(index, iri(each))
      ? (index.objects(iri(each), DEFAULT_TABLE_VERSION)[0]?.value ?? [])
      : [],
  );
}

/** The current version of each names series, in the order of preference. */
async function namesVersions(context: TablesContext): Promise<string[]> {
  return currentOfKind(
    await context.references(),
    context.options.preference,
    `${CASCADE}CodeNames`,
  ).map(({ version }) => version);
}
