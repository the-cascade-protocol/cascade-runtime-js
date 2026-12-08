import { readText } from "@cascade-runtime/runtime";
import {
  adapterExplorer,
  TABLES_FOLDER,
  tablesOf,
} from "../adapter-explorer.js";
import {
  ADAPTERS_FOLDER,
  type AdapterView,
  adaptersIndex,
  type Listed,
  slugOf,
} from "../adapters.js";
import { oneFactView, readOneFact } from "../one-fact.js";
import type { Section } from "../sections.js";
import type { AdapterRead, PagesContext } from "./context.js";

export const ADAPTERS_PAGE = `${ADAPTERS_FOLDER}index.html`;

/** What the section reads of the context. */
export type AdaptersContext = Pick<
  PagesContext,
  "adapters" | "vocabulary" | "log" | "chrome"
>;

async function viewOf(
  adapter: AdapterRead,
): Promise<{ view: AdapterView; tables: Map<string, string> }> {
  const { files, commit } = adapter;
  if (files === undefined || commit === undefined)
    throw new Error(adapter.unavailable ?? "it was not read");
  const tables = new Map<string, string>();
  for (const path of await files.list(TABLES_FOLDER))
    tables.set(path, await readText(files, path));
  if (tables.size === 0) throw new Error(`it holds no ${TABLES_FOLDER}`);
  const slug = slugOf(adapter.repository);
  return {
    view: {
      slug,
      title: slug,
      repository: adapter.repository,
      commit,
      tree: `${adapter.repository}/tree/${commit}/`,
    },
    tables,
  };
}

/**
 * The adapters under `adapters/`: a page that lists them, and for each its explorer, made from its tables at the head
 * of its default branch. An adapter that could not be got is listed as not available with no page, and the build goes
 * on; a table that cannot be read fails the build.
 */
export const adaptersSection: Section<AdaptersContext> = {
  path: ADAPTERS_PAGE,
  title: "Adapters",
  want: "adapters",
  about:
    "what each source format's paths become in a Cascade pod, and what each path that is not carried is reported as.",
  source: "each adapter's tables, at the head of its default branch",
  async build(ctx) {
    const written = new Map<string, Uint8Array>();
    const listed: Listed[] = [];
    const slugs = new Set<string>();
    for (const adapter of await ctx.adapters()) {
      let got: Awaited<ReturnType<typeof viewOf>>;
      try {
        got = await viewOf(adapter);
      } catch (error) {
        const unavailable =
          error instanceof Error ? error.message : String(error);
        ctx.log(
          `adapters: ${adapter.repository} is not available: ${unavailable}`,
        );
        listed.push({ repository: adapter.repository, unavailable });
        continue;
      }
      const { view, tables } = got;
      if (slugs.has(view.slug))
        throw new Error(`another adapter is already ${view.slug}`);
      slugs.add(view.slug);
      written.set(
        `${ADAPTERS_FOLDER}${view.slug}/index.html`,
        adapterExplorer(view, tablesOf(tables), ctx.chrome),
      );
      listed.push({ view });
      ctx.log(
        `adapters: ${view.slug} at ${view.commit.slice(0, 7)}, ${tables.size} tables`,
      );
    }
    const { files } = await ctx.vocabulary();
    const fact = oneFactView(files, await readOneFact(files));
    written.set(ADAPTERS_PAGE, adaptersIndex(listed, ctx.chrome, fact));
    return written;
  },
  async rows() {
    return [
      {
        href: ADAPTERS_FOLDER,
        label: "See where each FHIR R4 or C-CDA path goes",
        about:
          "each adapter's explorer: a table for each kind of record, with the paths the adapter reads and what each is written as",
      },
    ];
  },
};
