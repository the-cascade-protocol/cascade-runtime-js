import type { ExplorerAct, StoryStep } from "./explorer.js";
import { EXPLORER_PAGE } from "./explorer-app.js";
import { type Html, markup } from "./html.js";

/** The story page's path from the site's root. */
export const STORY_PAGE = "story.html";

/**
 * The story page: each step of the kit's story, its sentence from the feature, beside the row of the pod's log it falls
 * on (`rowAt`), which opens in the explorer. A step the pod holds no act of, or one that ran and wrote nothing, says so.
 */
export function storyMain(
  title: string,
  steps: readonly StoryStep[],
  log: readonly ExplorerAct[],
): Html {
  const rows = steps.map((step) => {
    const act = log[step.row];
    const left =
      step.wrote ?? (step.performed ? undefined : "not performed here");
    return markup`<tr data-step="${step.name}">
<td data-label="date"><time datetime="${step.when}">${step.when.slice(0, 10)}</time></td>
<td data-label="step">${step.name}</td>
<td data-label="from the story">${step.sentence ?? "—"}</td>
<td data-label="act">${
      left === undefined && act !== undefined
        ? markup`<a href="${EXPLORER_PAGE}#~log&step=${String(step.row)}">${act.label ?? act.type ?? act.how}</a>`
        : "—"
    }</td>
<td data-label="files it wrote">${left === undefined && act !== undefined ? String(act.wrote.length) : "—"}</td>
<td data-label="left">${left ?? "—"}</td>
</tr>
`;
  });
  return markup`<p class="kind">${title}</p>
<h1>The story, step by step</h1>
<p class="lede">Each step is what happens in the kit's scenario, in its words. Beside it is the act of the pod's own log it falls on, read from the pod itself. A step can leave nothing: one the pod holds no act of, or one that ran and wrote nothing.</p>
<table class="story">
<thead><tr><th>date</th><th>step</th><th>from the story</th><th>act</th><th>files it wrote</th><th>left</th></tr></thead>
<tbody>
${rows}</tbody>
</table>
`;
}
