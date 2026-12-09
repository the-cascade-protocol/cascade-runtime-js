/** The stylesheet's path from the site's root. */
export const STYLESHEET_FILE = "site.css";

import { readFileSync } from "node:fs";

const CHROME = readFileSync(
  new URL("../../src/chrome.css", import.meta.url),
  "utf8",
);

/** The website's tokens, strip, header and footer, the tokens declared on `scope` where the file declares them on `:root`. */
export const websiteChrome = (scope: string): string =>
  CHROME.replaceAll(/:root(?=\s*\{)/g, scope);

/**
 * What the hub adds to the website's chrome: the search box, and the rules of the nav, menu, Developers row and footer
 * the website's pages have no use for.
 */
const HUB_ADDITIONS = `.sx-nav { padding: 0; margin: 0; border: 0; }
.sx-nav span, .sx-menu nav span { display: inline-flex; align-items: center; min-height: 44px; padding: 0 12px; color: var(--ink);
            font-family: var(--sans); font-size: 15px; text-decoration: none; border-bottom: 2px solid transparent; }
.sx-menu, .sx-menu nav { margin: 0; }
.sx-subbar span { color: var(--ink-2); padding: 4px 0; }
.sx-menu nav span { display: flex; min-height: 52px; padding: 0; font-family: var(--serif); font-size: 24px;
                    border-bottom: 1px solid var(--rule-soft); }
.sx-find-wrap { max-width: var(--wrap); margin: 0 auto; padding: 0 var(--gutter) 12px; }
.sx-find { position: relative; margin: 0; }
.sx-find[hidden], .sx-find ul[hidden] { display: none; }
.sx-find-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.sx-find input { display: block; width: 100%; min-height: 44px; padding: 0 14px; border: 1px solid var(--rule); border-radius: 4px;
                 background: var(--paper); color: var(--ink); font-family: var(--sans); font-size: 16px; }
.sx-find input:focus { outline: 2px solid var(--link); outline-offset: 1px; background: #ffffff; }
.sx-find ul { position: absolute; left: 0; right: 0; top: 100%; z-index: 60; margin: 4px 0 0; padding: 0; list-style: none;
              background: #ffffff; border: 1px solid var(--ink); box-shadow: 0 6px 18px rgba(20, 32, 42, .18); }
.sx-find li { margin: 0; border-bottom: 1px solid var(--rule-soft); }
.sx-find li:last-child { border-bottom: 0; }
.sx-find li a { display: grid; grid-template-columns: 5.5rem 1fr; gap: 0 12px; align-items: baseline; min-height: 44px; padding: 8px 14px;
                color: var(--ink); text-decoration: none; font-family: var(--sans); font-size: 15px; }
.sx-find li[aria-selected="true"] a, .sx-find li a:hover { background: var(--paper); }
.sx-find-kind { grid-row: 1 / 3; font: 500 12px/1.6 var(--mono); color: var(--pencil); text-transform: uppercase; letter-spacing: .04em; }
.sx-find-title { overflow-wrap: anywhere; }
.sx-find-where { grid-column: 2; font: 12px/1.4 var(--mono); color: var(--muted); overflow-wrap: anywhere; }
.sx-find-none { padding: 12px 14px; color: var(--ink-2); font-family: var(--sans); font-size: 15px; }
@media (max-width: 760px) { .sx-find li a { grid-template-columns: 4.5rem 1fr; gap: 0 8px; } }
.sx-footer-inner > .sx-footer-legal:first-child { margin-top: 0; padding-top: 0; border-top: 0; }
.sx-footer p.sx-footer-built { margin: 12px 0 0; font-size: 14px; color: var(--muted); }
`;

/** The chrome of a hub page, the tokens declared on `scope`: `:root` for a hub page, a wrapper element where the page has a palette of its own. */
export const chromeStyles = (scope: string): string =>
  websiteChrome(scope) + HUB_ADDITIONS;

export const STYLESHEET = `${chromeStyles(":root")}body { font: 17px/1.6 var(--sans); margin: 0; color: var(--ink); background: #fff;
       -webkit-font-smoothing: antialiased; }
main, nav.hub-nav { max-width: 68rem; margin: 0 auto; padding: 0 1rem; }
main { padding-bottom: 3rem; overflow-wrap: break-word; }
.sx-subbar + main { padding-top: 72px; }
@media (max-width: 760px) { .sx-subbar + main { padding-top: 48px; } }
nav.hub-nav { display: flex; flex-wrap: wrap; gap: .25rem 1.25rem; padding-top: .75rem; padding-bottom: .75rem;
              border-bottom: 1px solid var(--rule); margin-bottom: 1rem; }
a { color: var(--link); text-underline-offset: 3px; }
a:hover { color: var(--link-hover); }
main a, main :not(pre) > code { overflow-wrap: anywhere; }
main pre { overflow-x: auto; max-width: 100%; }
h1 { font: 500 clamp(30px, 4vw, 44px)/1.1 var(--serif); letter-spacing: -.01em; margin: .25rem 0 .5rem;
     overflow-wrap: anywhere; }
h2 { font: 500 1.4rem/1.2 var(--serif); margin: 0 0 .25rem; }
h2.part { font-size: 1.75rem; margin: 2.5rem 0 .5rem; }
h3 { font: 600 1.05rem/1.3 var(--sans); margin: 1.5rem 0 .25rem; }
code, pre { font: .86em/1.45 var(--mono); }
p code, dd code, dt code { overflow-wrap: anywhere; }
.kind { color: var(--muted); margin: 0; text-transform: uppercase; letter-spacing: .04em; font-size: .8rem; }
.iri { color: var(--muted); margin: 0 0 1rem; }
.layout { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: .35rem 1rem; }
.layout dt { font-weight: 600; }
.layout dd { margin: 0; overflow-wrap: anywhere; }
section.query, section.term { margin: 1.5rem 0; padding: 1rem 0 0; border-top: 1px solid var(--rule); }
.prose { margin: 0 0 .5rem; max-width: 46rem; }
.about, .count, .lens { color: var(--muted); font-size: .9rem; margin: .25rem 0; }
.classes { list-style: none; margin: .5rem 0 1rem; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(10.5rem, 1fr));
         gap: .5rem; }
.classes li { border: 1px solid var(--rule); border-radius: 4px; padding: .3rem .5rem; font-size: .88rem; line-height: 1.3; min-width: 0; }
.classes li > a { display: block; font-weight: 600; }
.classes .about { display: block; margin: 0; font-size: .78rem; line-height: 1.3; overflow-wrap: anywhere; }
.classes .gloss { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.lede { font-size: 1.15rem; max-width: 46rem; margin: 0 0 1rem; }
.reasons { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr));
           gap: .75rem 1.5rem; }
.reasons li { border-top: 2px solid var(--ink); padding-top: .4rem; }
.reasons strong { display: block; font: 600 1rem/1.3 var(--sans); }
.fact .forms { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); }
.fact .form, .fact .record { border: 1px solid var(--rule); background: var(--paper); padding: .6rem .8rem; margin: 0 .5rem; }
.fact .form h3, .fact .record h3 { margin: 0; }
.fact dl { margin: .4rem 0 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: .1rem 0; font-size: .85rem; }
.fact dt { color: var(--muted); font: .78rem var(--mono); overflow-wrap: normal; overflow-x: auto; }
.fact dd { margin: 0 0 .3rem; overflow-wrap: anywhere; }
.fact .join { position: relative; height: 2.5rem; margin: 0 16.667%; }
.fact .join::before { content: ""; position: absolute; inset: 0 0 50% 0; border: 2px solid var(--link); border-top: 0; }
.fact .join::after { content: ""; position: absolute; left: calc(50% - 1px); top: 0; bottom: 0; border-left: 2px solid var(--link); }
.fact .record { border-color: var(--link); }
.cards { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr));
         gap: 1rem; }
.cards li { border: 1px solid var(--rule); padding: .6rem .8rem; }
.cards h3 { margin: 0 0 .25rem; }
.cards p { margin: .25rem 0; }
@media (max-width: 40rem) {
  .fact .forms { grid-template-columns: minmax(0, 1fr); gap: .75rem; }
  .fact .form, .fact .record { margin: 0; }
  .fact .join { height: 1.5rem; margin: 0; }
  .fact .join::before { display: none; }
}
.answer { overflow-x: auto; background: linear-gradient(to right, #fff 60%, rgba(255, 255, 255, 0)) 0 0 / 2rem 100% no-repeat local,
            linear-gradient(to left, #fff 60%, rgba(255, 255, 255, 0)) 100% 0 / 2rem 100% no-repeat local,
            radial-gradient(farthest-side at 0 50%, rgba(20, 32, 42, .45), rgba(20, 32, 42, 0)) 0 0 / 1.1rem 100% no-repeat scroll,
            radial-gradient(farthest-side at 100% 50%, rgba(20, 32, 42, .45), rgba(20, 32, 42, 0)) 100% 0 / 1.1rem 100% no-repeat scroll; }
.lenses { display: grid; grid-template-columns: repeat(auto-fit, minmax(20rem, 1fr)); gap: 0 2rem; }
.also { font-size: .8rem; }
pre.command { background: var(--paper); padding: .75rem; border-radius: 4px; max-width: 46rem; white-space: pre-wrap;
              overflow-wrap: anywhere; }
table { border-collapse: collapse; width: 100%; }
th, td { text-align: left; vertical-align: top; padding: .3rem .6rem; border-bottom: 1px solid var(--rule-soft);
         overflow-wrap: normal; }
td a, td code, td :not(pre) > code { overflow-wrap: normal; }
tr[hidden] { display: none; }
th { background: var(--paper); font: 600 .85rem/1.4 var(--mono); white-space: nowrap; }
table.results th { white-space: normal; }
.shape td:first-child { min-width: 14rem; }
table.rows { width: max-content; min-width: 100%; }
table.rows th, table.rows td { min-width: 6rem; max-width: 28rem; }
.page-head { margin: 0 0 1.5rem; }
.page-head .lede { margin: .25rem 0 .75rem; }
.page-head .links { display: flex; flex-wrap: wrap; gap: .25rem 1rem; margin: 0; font-size: .9rem; color: var(--muted); }
.page-head .links code { font-size: .9rem; overflow-wrap: normal; }
.chips { display: flex; flex-wrap: wrap; gap: .4rem; align-items: center; margin: .75rem 0 .5rem; font-size: .85rem; color: var(--muted); }
.chips[hidden] { display: none; }
button.chip { font: inherit; border: 1px solid var(--rule); border-radius: 999px; padding: .15rem .75rem; background: none; color: var(--ink);
              cursor: pointer; min-height: 2rem; }
button.chip[aria-pressed="true"] { background: var(--ink); color: #fff; border-color: var(--ink); }
#find-your-way ul { margin: 0; padding-left: 1.1rem; }
#find-your-way th[scope="row"], #repository-list th[scope="row"], #v1-repository-list th[scope="row"] { white-space: normal; font: 600 .95rem/1.4 var(--sans); width: 14rem; }
td code { color: var(--muted); font-size: .8rem; }
details { margin: .5rem 0 0; }
summary { cursor: pointer; color: var(--link); }
details.fold > summary h2 { display: inline; color: var(--ink); }
details.group > summary { font: 500 1.2rem/1.3 var(--serif); margin: 1rem 0 .25rem; }
details.group[open] > summary { margin-bottom: .75rem; }
.document { max-width: 52rem; }
.document h1 { margin-top: 1rem; }
.document h2 { margin: 2.25rem 0 .5rem; padding-top: .5rem; border-top: 1px solid var(--rule-soft); }
.document h3 { margin: 1.5rem 0 .25rem; }
.document pre { background: var(--paper); padding: .75rem; overflow-x: auto; border-radius: 4px; }
.document :not(pre) > code { background: var(--paper); padding: 0 .2rem; border-radius: 3px; }
.document li { margin: .15rem 0; }
pre.code { background: var(--paper); padding: .75rem; overflow-x: auto; max-width: 100%; border-radius: 4px; }
.tk-c { color: var(--muted); }
.tk-i, .tk-s { color: var(--link); }
.tk-v { color: var(--ink); font-weight: 500; }
.tk-k { font-weight: 600; }
ul.queries { padding-left: 1.1rem; }
ul.queries li { margin: .25rem 0; }
details pre { background: var(--paper); padding: .75rem; overflow-x: auto; border-radius: 4px; }
details.query-control > summary { display: inline-block; font-size: .85rem; border: 1px solid var(--rule); border-radius: 999px; padding: .15rem .75rem; }
details.query-control pre { max-height: 20rem; }
.head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; column-gap: 1rem; }
.head > h2 { flex: 1 1 auto; }
.head > details.query-control { flex: 0 1 auto; margin: .25rem 0; }
.head > details.query-control[open] { flex-basis: 100%; }
.tabs { display: flex; flex-wrap: wrap; gap: .4rem; align-items: center; margin: .5rem 0; font-size: .85rem; }
.tabs .query-path { font-weight: 600; margin-right: .5rem; }
button.tab { font: inherit; border: 1px solid var(--rule); border-radius: 4px; padding: .15rem .75rem; background: none; color: var(--ink); cursor: pointer; }
button.tab[aria-pressed="true"] { background: var(--ink); color: #fff; border-color: var(--ink); }
table.bind { font-size: .85rem; margin: .5rem 0; }
table.bind caption { text-align: left; font-weight: 600; white-space: nowrap; }
.source { margin: 1.5rem 0 .25rem; color: var(--muted); font-size: .8rem; font-weight: 600; letter-spacing: .06em;
          text-transform: uppercase; }
.source.story-label { color: var(--link); margin-top: 1rem; }
.source.pod { margin: .1rem 0 .5rem; font-weight: 500; }
#story { border-left: 3px solid var(--link); padding: .1rem 0 .1rem 1rem; max-width: 46rem; margin: 1rem 0 2rem; }
p.story { font-size: 1.15rem; line-height: 1.6; margin: .25rem 0 0; }
#people, #history { margin: 2rem 0; }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
.ch { display: inline-block; border-radius: 4px; padding: 0 .5rem; font-size: .8rem; font-weight: 600; white-space: nowrap;
      background: var(--paper); }
.ch.fhir { background: #e8f0f8; color: #0b5578; }
.ch.app { background: #e6f3ec; color: #1f7a4d; }
.ch.model { background: #f0ecf7; color: #6b4fa0; }
.ch.match { background: #fbf3e2; color: #8a5a0d; }
table.people { min-width: 46rem; }
table.history { min-width: 62rem; }
table.people td:first-child, table.history td:nth-child(2), table.history td:nth-child(4), table.history td:nth-child(5) { min-width: 9rem; }
table.history td:nth-child(3) { min-width: 14rem; }
table.history tr.sub td { background: #fcfcfd; }
table.history tr.sub td:first-child { padding-left: 1.5rem; }
table.history time, table.happened time { white-space: nowrap; }
table.story td:last-child { min-width: 14rem; }
table.story td:first-child { white-space: nowrap; }
th.story-label { color: var(--link); text-transform: uppercase; letter-spacing: .04em; font-size: .8rem; }
.sid { font: .8rem var(--mono); color: var(--muted); }
ul.left { margin: 0; padding-left: 1rem; }
ul.left li { margin: .15rem 0; }
.next { margin: .5rem 0; }
.next p { margin: 0; }
table.brought td:nth-child(2) { white-space: nowrap; }
table.brought, table.answered { font-size: .95rem; }
details.expand > summary { font-size: .9rem; }
details.expand table { font-size: .9rem; margin: .5rem 0; }
table.history tr.expansion td { padding-top: 0; }
table.history tr.expansion details.expand { position: sticky; left: 0; box-sizing: border-box; width: min(calc(100vw - 3rem), 66rem); }
table.history tr.expansion details.expand[open] { background: #fff; }
@media (max-width: 40rem) {
  table.history tr.expansion details.expand { position: static; width: auto; }
  .layout { grid-template-columns: minmax(0, 1fr); }
  .layout dd { margin-bottom: .5rem; }
  thead { display: none; }
  table, tbody, tr, td { display: block; }
  table.rows { width: auto; }
  table.rows th, table.rows td { min-width: 0; max-width: none; }
  tr { border-bottom: 1px solid var(--rule); padding: .5rem 0; }
  td { border: 0; padding: .1rem 0; }
  #find-your-way th[scope="row"], #repository-list th[scope="row"], #v1-repository-list th[scope="row"] { display: block; width: auto; background: none; padding-left: 0; border: 0; }
  td:empty { display: none; }
  table.people, table.history, table.story { min-width: 0; }
  table.people td, table.history td { min-width: 0 !important; }
  table.people tr { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 1rem; }
  table.people td:nth-child(-n+2) { grid-column: 1 / -1; }
  td.num { text-align: left; }
  table.history td:first-child { white-space: nowrap; }
  td::before { content: attr(data-label); display: block; color: var(--muted); font: .75rem var(--mono); }
}
`;
