import type { Row, Term } from "@cascade-runtime/runtime";
import type { StepKind } from "@cascade-runtime/runtime";
import type { StoryStep } from "./explorer.js";
import { type Content, type Html, markup } from "./html.js";
import { actsOf } from "./import-page.js";
import { layout, queryControl } from "./pages.js";
import { type ActRow, channelClass, plural, said } from "./pod-front.js";
import type { Site } from "./site.js";
import { FILED, HISTORY } from "./terms.js";

const val = (row: Row, column: string): string | undefined =>
  row.get(column)?.value;

/** The channels of the History question each kind of step can leave an act in; a kind not named leaves none. */
const LEAVES: Readonly<
  Partial<Record<StepKind, (channel: string) => boolean>>
> = {
  import: (channel) => channel.endsWith("import"),
  entry: (channel) => channel === "Entered in an app",
  judgment: (channel) => channel === "Entered in an app",
  proposal: (channel) =>
    channel === "Model proposal" || channel === "Entered in an app",
  matcher: (channel) => channel === "Matcher",
  runs: (channel) => channel === "Matcher",
  open: (channel) => channel === "Matcher",
  connect: (channel) => channel === "Connect to a server",
  sync: (channel) => channel === "Sync from another writer",
};

/** One act a step left, as the story page lists it: its channel, what it was, how much and who said it. */
function leftAct(site: Site, one: ActRow): Html {
  const channel = val(one.row, "channel") ?? "";
  const acts = actsOf(site);
  const cause = acts.get(val(one.row, "cause") ?? "");
  const label =
    val(one.row, "actLabel") ??
    (channel === "Matcher"
      ? cause === undefined
        ? "A matcher run"
        : `The matcher took the records of ${val(cause.row, "actLabel") ?? val(cause.row, "channel")}`
      : channel);
  const page = site.page(one.act);
  const judgments = new Set(
    site
      .question(FILED)
      .rows.filter((row) => val(row, "run") === one.act.value)
      .map((row) => val(row, "judgment")),
  ).size;
  const records = Number(val(one.row, "records") ?? 0);
  const more = [
    channel === "Matcher" && `filed ${plural(judgments, "judgment")}`,
    channel !== "Matcher" && records > 0 && plural(records, "record"),
    one.saidBy.length > 0 && `said by ${one.saidBy.join(", ")}`,
    one.writtenDownBy.length > 0 &&
      `written down by ${one.writtenDownBy.join(", ")}`,
  ].filter((part) => part !== false);
  return markup`<li data-act="${one.act.value}"><span class="ch ${channelClass(channel)}">${channel}</span> ${page === undefined ? label : markup`<a href="${page}">${label}</a>`}${more.length > 0 && ` · ${more.join(" · ")}`}</li>
`;
}

/** What a step left in the pod: the acts of History at its row's time, or why there are none. */
function left(site: Site, step: StoryStep, acts: readonly ActRow[]): Content {
  if (step.wrote === "nothing")
    return markup`<em>Nothing: the step ran and wrote nothing.</em>`;
  if (step.wrote === "refused")
    return markup`<em>Nothing: the step ran and was refused.</em>`;
  if (!step.performed)
    return markup`<em>Nothing yet: the pod holds no act at its time.</em>`;
  if (acts.length === 0) return markup`<em>No act of its time in History.</em>`;
  return markup`<ul class="left">
${acts.map((one) => leftAct(site, one))}</ul>`;
}

/**
 * The story page: each step of the kit's story, its sentence from the feature labelled as from the story, beside what
 * the step left in the pod. A step is put on the row of the pod's log `rowAt` gives it, and what it left is the acts of
 * History at that row's time that its kind of step can leave; steps of one kind on one row share what they left, said once.
 */
export function storyPage(site: Site, steps: readonly StoryStep[]): Html {
  const acts = [...actsOf(site).values()];
  const instant = (time: string | undefined): number =>
    time === undefined ? Number.NaN : Date.parse(time);
  const placed = new Map<string, string>();
  const shown = new Map<string, Term>();
  const rows = steps.map((step) => {
    const leaves = LEAVES[step.kind];
    const own =
      leaves === undefined || !step.performed || step.wrote !== undefined
        ? []
        : acts.filter(
            (one) =>
              instant(val(one.row, "started")) === instant(step.time) &&
              leaves(val(one.row, "channel") ?? ""),
          );
    const key = `${step.row}/${step.kind}`;
    const first = placed.get(key);
    if (first === undefined && own.length > 0) placed.set(key, step.name);
    const together = own.length > 0 ? first : undefined;
    if (together === undefined)
      for (const one of own) shown.set(one.act.value, one.act);
    return markup`<tr data-step="${step.name}">
<td data-label="Date"><time datetime="${step.when}">${said(step.when)}</time></td>
<td data-label="From the story"><span class="sid">${step.name}</span> ${step.sentence}</td>
<td data-label="Left in the pod">${together === undefined ? left(site, step, own) : markup`<em>Its acts are listed with ${together}, which shares its time.</em>`}</td>
</tr>
`;
  });
  const history = site.question(HISTORY).ofAny("act", [...shown.values()]);
  return layout(
    site,
    "The story",
    markup`<p class="kind">${site.pod.title}</p>
<h1>The story, step by step</h1>
<p class="lede">Each step is what happens in the kit's scenario, in its words. Beside it is what the step left in the pod, read from the pod itself. A step can leave nothing: a step the pod holds no act of, or one that ran and wrote nothing.</p>
<div class="answer">
<table class="story">
<thead><tr><th>Date</th><th class="story-label">From the story</th><th>Left in the pod</th></tr></thead>
<tbody>
${rows}</tbody>
</table>
</div>
${history.rows.length > 0 && queryControl(site, history)}`,
  );
}
