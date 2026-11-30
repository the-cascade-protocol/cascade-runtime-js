import { adaptersSection } from "../../hub/adapters.js";
import { examplesSection } from "../../hub/examples.js";
import type { PagesContext } from "../../hub/context.js";
import { queriesSection } from "../../hub/queries.js";
import { specSection } from "../../hub/spec.js";
import { bridgeTermsSection } from "../../hub/bridge-terms.js";
import { startSection } from "../../hub/start.js";
import { termsSection } from "../../hub/terms.js";
import { trySection } from "../../hub/try.js";
import type { Finisher, Section } from "../../sections.js";
import { agentFiles } from "../../agents.js";
import { apiSection } from "./api.js";
import { mcpSection } from "./mcp.js";
import { evalsSection } from "./evals.js";

/** The hub's sections in the order their rows read on the front page. A new section is one module and one line here. */
export const SECTIONS: readonly Section<PagesContext>[] = [
  startSection,
  apiSection,
  mcpSection,
  termsSection,
  bridgeTermsSection,
  queriesSection,
  examplesSection,
  specSection,
  adaptersSection,
  evalsSection,
  trySection,
];

/** What reads the tree once it is written: `llms.txt` and `index.json`, which cover every page a section above writes. */
export const FINISHERS: readonly Finisher<PagesContext>[] = [agentFiles];
