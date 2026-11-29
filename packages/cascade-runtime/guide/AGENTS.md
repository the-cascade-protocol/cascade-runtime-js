# Building an app on a Cascade pod

## What this is

A pod holds one person's health records, from their hospitals and what they
entered themselves, with their judgments on them, read and written only through the calls
of `cascade-runtime` below: <https://reference.cascadeprotocol.org/>.

## What a pod holds

- **Allergies**: allergen, criticality, reactions.
- **Conditions**: name, status, onset.
- **Immunizations**: vaccine, the day given.
- **Procedures**: name, the day done.
- **Medications**: drug, RxNorm code, prescribed or on the person's list; for a
  prescription, whether it is an order or a plan, whether it is for a short course
  or to go on, and the last day it may be filled (each in `entry/What it shows`);
  how it is to be taken, in the source's words (`?dosages`) and, where the source
  gave it in parts, the dose, how often and the route, each a part of the entry
  in `entry/What it shows` (its `Part` column says where the value sits).
- **Medication dispenses**: a pharmacy's fill: drug, RxNorm and NDC codes, when it
  was handed over, the prescription it fills, whether it was picked up.
- **Lab results**: test, LOINC code, value, unit, the time taken.
- **Variants**: gene, HGVS expression, ClinVar variation ID.
- **Variant interpretations**: a report's ACMG classification of a variant, and
  the day it was issued.
- **Reports**: a report's name, code, conclusion and text, the results it
  names, the time its results are about.
- **Notes and documents**: a note's type, title, date and text.
- **Patient profile**: how each hospital names the person.

Nothing else: a daily measurement needs new terms in the vocabulary first, so
tell the person and build none of them. Records come from two formats: an Apple
Health export, unzipped, whose clinical records are FHIR R4, and a C-CDA file,
a summary of care as a patient portal hands it out.

## What an app never does

It never writes a pod's files, and reads them only through `ask`. It never
parses Turtle: it asks a question. It never names a thing: it uses the
templates' placeholders and IRIs that `ask` or a call returned. It never
imports or claims what the person has not said is theirs. It opens a folder
once, awaits each call, and passes no address. A result with `refused` is the
rules turning the person's data down: nothing was written; show them the
reason. A rejected promise is the app's mistake: an unknown question or lens,
a query that is no `SELECT`, Turtle that is not one judgment, a member that
names no record, a folder holding files but no pod, a call after `close`. Only
`look` of a folder or file that is no export is the person's doing, caught below.

## The starter

An app made with `create-cascade-app` comes from the starter kit,
<https://github.com/the-cascade-protocol/cascade-starter-kit>, and the `AGENTS.md` at its
root lists the starter's scripts and the variables its server reads.

## Open a pod

The examples are one app's code, top to bottom. Three stand-ins for the person,
which an app writes itself: `pickExport()` returns the folder they chose,
`askPerson(question, shown)` their yes or no, `showPerson(shown)` tells them.

```js
import { openPod } from "cascade-runtime";
const pod = await openPod("pods/mine", { title: "My records" });
```

A missing or empty folder is a new pod, the only time `title` is read;
`openPod()` is one in memory. A pod made with no `title` has `pod.titled` false and
is named for its folder; `await pod.retitle(name)` titles it, in its manifest and
its `pod.json`, for every later open, and changes no kept answer. `subject` is whom the records are about, `owner`
who keeps the pod, `address` a random base its names are made from: no identity
is registered under either (that comes later, the-cascade-protocol/cascade-vocabulary#62).
A pod's answers are kept beside it, never in it: in `.answers/<name>/` beside
its folder. An ask by name returns what was kept until any step changes the
pod or the tables; removing a pod's folder, remove its `.answers/<name>` too.

To seal a pod, give `openPod` a `secret`: a new pod is made encrypted under it,
and an encrypted pod opens only with it. Make one with `sixWords()` (six words
the person writes down), and pass what they type back as it is: `openPod` also
tries it as `typedWords(text)` cleans it. A wrong secret, or a secret for a
pod that is not sealed, throws `Unopened`. `await checkSecret(folder, secret)`
answers `true` or `false` without opening the pod or writing anything.

An app that keeps a key of its own, not words a person types, gives `openPod`
a `key` in place of the secret: 32 random bytes in a `Uint8Array`, made once
with `newPodKey()` and kept where the app keeps
its secrets. A pod sealed under a key opens without the Argon2id stretch that
words pay on every opening, and opens with that key alone.
A string, or bytes that are not 32 or read as text, throws a `TypeError`:
words or a passphrase are always the `secret`.

In a browser, `openPod(name, { from })` and the rest differ: see [In a browser](#in-a-browser). The reference tables an app shows, and how it sets its own, are under [The reference tables](#the-reference-tables).

## Bring in an export

On each export or downloaded C-CDA file the person picks, `look` reads its index
and writes nothing: one source per hospital server, or per document's custodian,
with its `name`, a FHIR source's `server`, `records` by kind, a C-CDA's entries
per `sections` title, the times `received`, and `holdsSubjectsRecords`. Ask the person
whether the export is theirs; `import` it only after a yes. On a no, call nothing: the pod keeps none of it.

```js
async function recordsBy(question, by) {
  const rows = await pod.ask(question);
  return (key) =>
    rows.filter((row) => row[by] === key).map((row) => row.record);
}

async function bringIn(folder, { claim = true, ...options } = {}) {
  const sources = await pod.look(folder).catch(async (error) => {
    if (!/^no importer .* reads |^\S+ cannot read /.test(error.message))
      throw error;
    await showPerson(
      "That is neither an Apple Health export nor a C-CDA file.",
    );
  });
  if (sources === undefined) return undefined;
  if (!(await askPerson("Are these records yours?", sources))) return undefined;
  // An import claims no profile by itself. The yes above is for every patient the export names, so the function returns
  // them all: the import files an About for each it names that nothing answers yet, and the pod is rebuilt once for both.
  const filed = await pod.import(folder, {
    ...options,
    match: false,
    ...(claim && { claimProfiles: (named) => named }),
  });
  if (filed.refused) await showPerson(`Not brought in: ${filed.refused}`);
  if (options.match !== false && filed.activity) await pod.match(filed.activity);
  const naming = await recordsBy("profile/Which records name it", "profile");
  const { claimedProfiles, unclaimedProfiles } = filed;
  const { disclaimedProfiles, heldBackProfiles } = filed;
  await showPerson({
    claimedProfiles: claimedProfiles.map(({ profile: p }) => [p, naming(p)]),
    unclaimedProfiles,
    disclaimedProfiles,
    heldBackProfiles,
  });
  return filed;
}

await bringIn(pickExport());
await bringIn(pickExport());
```

The look names no patient: `holdsSubjectsRecords` means the pod holds the subject's records
from that server, or from a document that custodian wrote, not that this
export's are theirs; a second server is a source of its own, and so is a
hospital's custodian beside its server. `import` claims no profile by itself: `bringIn` gives `claimProfiles` a function of the profiles the
import names, so that one call files the export and an About for every profile not yet claimed, and the pod is rebuilt once for both. Then
`bringIn` runs the matcher (call no `match`), and writes nothing of an export already in. A list, `claimProfiles: [profile]`, claims the
profiles it names where the app has them beforehand; an app that learns them from the import uses the function.

The four lists are of the profiles of the versions this import wrote: `claimedProfiles` (the Abouts `bringIn` filed),
`unclaimedProfiles` (no counting About or NotAbout answers them), `disclaimedProfiles` (a counting NotAbout answers them: the
person already said they are not theirs) and `heldBackProfiles` (a person's About stands against a counting NotAbout, which
`profile/What needs review` lists). Show the person all four. An export the pod already holds wrote no version, so a second
`bringIn` of it lists nothing and claims nothing: a `bringIn` that stopped before it claimed a profile is retried through
`profile/What needs review`, which lists every profile a record names that no one has answered, and each held back one, not
by importing again.

## Connect to a hospital

The same calls run in Node and in a browser:

- `connect(row, registration, { signIn })` signs the person in to the hospital a
  directory row names, as a SMART patient launch, and gives a `Connection`;
- `pod.connect(connectFiles(await serverReport(connection), name))` keeps what
  the server reports of itself, its `CapabilityStatement` and the SMART
  configuration the sign-in read, and the client id, as a version of the
  server's record: the pod's record of the connect;
- `pull(connection, DEMO_PLAN)` fetches the record, and gives a `Pull`;
- `bringIn(pullFiles(pull, name))` brings it in, as it does an export.

A failure is a `ConnectionFailure`, whose `kind` says why: `cancelled` when the
person said no or closed the sign-in.

**The sign-in step** differs:

- In Node, an app with a server of its own, as the starter is, sends the
  person to the authorize URL and receives the redirect on a route of its own:
  the starter's `/callback`, at its registration's redirect URI, finds the
  waiting sign-in by the redirect's `state`. An app with no server uses
  `loopbackSignIn`, which listens for the redirect itself.
- In a browser it is `popupSignIn({ popup })`. Open the popup with
  `window.open` in the click that asked to connect, since a browser blocks it
  once the click is over, and pass it in.
- The page at the registration's redirect URI, on the app's own origin, calls
  `finishSignIn()`. It hands the URL back to the window that opened the popup.
- A real hospital's login page that sends `Cross-Origin-Opener-Policy` cuts the
  popup off from that window.

**The demo hospitals** need no account:

- In Node, pass `fetch: demoFetch(hospitals)`.
- In a browser, a service worker serves them. The app hosts its file on its own
  origin, in the folder of the page, and calls `useDemoHospitals()` before
  connecting.
- Their addresses are `https:`, so a CSP's `connect-src` must allow
  `https://*.demo.invalid`.
- A hard reload bypasses the worker. The starter kit's `try/` page,
  <https://the-cascade-protocol.github.io/cascade-starter-kit/try/>, shows all of this.
- A real browser cannot open a `.demo.invalid` address, so the app serves a
  demo hospital's sign-in page itself: `demoFetch`'s `authorizeBase` puts each
  hospital's page under the app's own origin, and the app hands every request
  there to that `fetch`. The starter does not: it reaches the hospitals through
  a listener instead, as its `AGENTS.md` says.

In Node, from finding the hospital to its record in a pod of its own:

```js
import { brandsBundle, demoFetch } from "@the-cascade-protocol/sandbox";
import { loadHospitals } from "@the-cascade-protocol/sandbox/node";
import {
  connect,
  DEMO_PLAN,
  directoryOf,
  pull,
  pullFiles,
  searchDirectory,
} from "cascade-runtime";

const app = "http://127.0.0.1:3000";
const hospitals = await loadHospitals();
const demoHospitals = demoFetch(hospitals, {
  authorizeBase: `${app}/demo-hospitals/`,
});
const directory = directoryOf(
  brandsBundle(
    hospitals.map(({ hospital }) => hospital),
    new Date().toISOString(),
  ),
  "demo",
);
const [north] = searchDirectory(directory, "north");
const connection = await connect(
  north,
  {
    clientId: "my-app",
    redirectUri: `${app}/callback`,
    scopes: ["launch/patient", "patient/*.read", "patient/*.rs"],
  },
  {
    signIn: (authorize) => openBrowser(authorize),
    fetch: demoHospitals,
  },
);
const record = await pull(connection, DEMO_PLAN);
const hospitalPod = await openPod("pods/hospital");
const files = pullFiles(record, "cascade-north-1");
if (
  await askPerson("Are these records yours?", await hospitalPod.look(files))
) {
  const brought = await hospitalPod.import(files, {
    claimProfiles: (named) => named,
    match: false,
  });
  if (brought.refused) await showPerson(`Not brought in: ${brought.refused}`);
  if (brought.activity) await hospitalPod.match(brought.activity);
}
await hospitalPod.close();
```

`openBrowser(authorize)` is the app's: it sends the person to the hospital's
page and resolves with the URL the hospital redirected back to, the redirect
URI with its `code` and `state`. The hospital's page is under the app's
`/demo-hospitals/`, which the app's server answers with `demoHospitals`.

## Ask

`ask` takes a question's name, or `{ query }` with the app's own `SELECT`, and
an optional `{ lens }`. Rows come in the query's order, each plain strings by
variable name, an unbound variable absent; `entry`, `record`, `profile` and
`judgment` hold IRIs, which the calls take as they are.

An entry is what an app shows: one allergy, joining its records from every
source. Show it first: read an allergy's criticality and status from
`pod/My active allergies` (each active, or with no status stated, which it reads
"not stated"; its criticality the most severe its records give), never from `entry/What it shows`, whose fields are each
record's. Its records go beneath (`entry/Where it came from`,
`record/What each version says`). Search the entries in the views, never the
records: no view shows another person's records, or ones entered in error.

```js
const allergies = await pod.ask("pod/My active allergies");
const inView = await recordsBy("record/Which entry shows it", "entry");
const shown = (one) => ({ ...one, status: "active", from: inView(one.entry) });
await showPerson(allergies.map(shown));

async function search(word) {
  const found = await pod.ask({
    query: `PREFIX cascade: <https://ns.cascadeprotocol.org/cascade#>
      SELECT DISTINCT ?entry ?view ?field ?value WHERE {
        GRAPH ?view { ?entry cascade:entryMember [] ; ?field ?value }
        FILTER (isLiteral(?value) && CONTAINS(LCASE(STR(?value)), LCASE(${JSON.stringify(word)})))
      } ORDER BY ?entry ?field`,
  });
  if (found.length === 0) await showPerson(`Nothing found for "${word}".`);
  return found;
}
```

Show a long list a page at a time: `askPage(question, { size, after })` gives the
rows of `size` entries, after the key `after` (from the first entry without it),
and `next`, the key of the page after it, none on the last; a page never splits an
entry's rows, and the pages joined are `ask`'s rows. In Node, a question with a
`.sql` beside its `.rq`, under the app's lens, is answered from `pod.db` beside
the pod without waiting for a step that is running: it gives the pod as the last
finished step left it, so ask again once the step's promise settles. Any other
question waits for that step, so a page that shows both kinds while a step runs
mixes the pod before the step with the pod after it: ask them once the step
settles, or ask again then.

```js
const labPage = await pod.askPage("pod/My lab results", { size: 50 });
await showPerson(labPage.rows);
if (labPage.next)
  await showPerson((await pod.askPage("pod/My lab results", { size: 50, after: labPage.next })).rows);
```

### Questions

A column the vocabulary's `ro-crate-metadata.json` gives a `csvw:separator` for a question comes back as an array of
strings, split at that separator (the unit separator, U+001F, which no text a source wrote holds); where this list says
a column is a list, read it as its array. `ask` with a query of your own has no list columns.

- `entry/What it shows`: each entry's fields and its members', each with the record it came from, the lead's first, and the parts of a dose, a reference bound or a time written short of the second, each value with the `Part` it sits on.
- `entry/What needs review`: entries a person should look at, and why.
- `entry/Where it came from`: each member's arrival, import and hospital.
- `judgment/What needs review`: Same judgments a newer version may undo.
- `judgment/Whether it counts`: whether each judgment counts, and why not.
- `judgment/Who judged what`: everything each judgment says.
- `pod/How many judgments count`: counting judgments by verdict and maker.
- `pod/How many of each kind`: things of each type.
- `pod/My active allergies`: allergies a hospital gave the status active, or none gave a status
  (`?allergenName`, `?code`, `?criticality`, the most severe its records give,
  `?status`: `active` or `not stated`, `?category`: the allergy's kind, medicine, food or environment,
  `?onset`: its stated onset, the lead's, else the chosen member's), with
  what each of its records that states one says of the reaction
  (`?reactionsByRecord`: each
  record, its reaction texts, their codes in parentheses, and its severity, so a
  record other than the lead is read as much as the lead), how many records its
  `?entry` joins (`?records`), and `?sources`.
- `pod/My active conditions`: conditions whose status is active and not ruled out
  (`?condition`, `?conditionCode`, `?onset`), with the medicines, procedures and
  vaccinations a source says were given for it (`?entriesForIt`, "<entry>, <name>",
  or the entry alone when it has no name, a list, none when no record names it
  as a reason, never a medicine its source marked entered in error), how many
  records its `?entry` joins (`?records`), and the `?sources` of each.
- `pod/My condition history`: every condition whatever its status (`?condition`,
  `?conditionCode`, `?status`, `?verificationStatus`, `?onset`, `?abated`).
  `?status` is `ruled out` when its source refuted it, whatever its clinical
  status, so a condition considered and refuted is never read as resolved;
  otherwise it is the clinical status. `?verificationStatus` is as the source
  writes it. `?statuses` gives each record's own status, so a later record that
  rules out what an earlier one confirmed, or confirms what one ruled out, says
  both; `?entriesForIt` lists the medicines, procedures and vaccinations a source
  says were given for it, as in `pod/My active conditions`; `?records` is how many records its `?entry` joins, and `?sources`.
- `pod/My active medications`: medications whose status is active
  (`?medication`, `?code`, `?started`, `?written`, `?records`, `?entry`), with
  `?statuses`, each record's own status and the day it ended, so a medication
  one hospital stopped and another still lists says both, `?dosages`, each record
  that states a dosage, "<record> <text>", a list (none when no record states
  one), `?structuredDosages`, how a medicine is to be taken as the source structured it, one item
  for each dosage of each record, "<record> dosage <n>" (n the dosage's number in its source) then,
  each after ", " and in this order, "<frequency> per <period> <unit>", "from <start>", "until <end>",
  "route <code>" for each route and last "dose <comparator><number> <unit>"; these are the source's
  values with nothing computed or rounded, a part the source does not state is left out, and
  a dosage that states nothing is the record and number alone, a list (none when no
  record has one); `?prescriptionDetails`, one item for each record that states any of its
  intent, course of therapy and dispensing window, "<record> intent <intent>, course <course>,
  dispense request valid from <start>, dispense request valid until <end>", a list (none when no record states one),
  `?narrativeTexts`, the text each record's source wrote for it, such as a
  stop reason, in the same form, `?reasons`, what each record says the
  medication was given for, a list (none when no record says), each as
  "<record> for <what>". A name or a code may itself hold ", ", " for " and " in
  ", so the text after "for" never tells which form it is; the first word does.
  A handle (such as `Cbbbbbbbb`) followed by "," is a condition entry and its
  name; a handle alone is a condition entry with no name; a code alone
  (`snomed:195967001`, or a system's IRI followed by the code) is a code in a
  listed system; a system's IRI, a space, then text is a code in another
  system. And `?sources`. One
  whose status was taken from a record that stopped it is only in
  `pod/My medication history`.
- `pod/My genetic variants`: variants, a row for each code an entry states
  (`?variant`, `?gene`, `?hgvs`, `?variation`), and the `?sources` of each.
- `pod/My immunizations`: immunizations, newest first, with the sources of each.
- `pod/My lab results`: lab results, newest first (`?performed`, `?test`,
  `?code`, `?value`, `?unit`, `?status`, `?records`, `?entry`), with the flags
  the source gave each, as codes of HL7's ObservationInterpretation such as H,
  L and A (`?interpretations`), its reference range as text and each bound as
  written with its unit (`?referenceRangeText`, `?referenceRangeLow`,
  `?referenceRangeHigh`), `?narrativeTexts`, the text each record's source wrote
  for it, such as a label beside the value, "<record> <text>", a list
  (none when no record has one), and `?sources`.
- `pod/My medication history`: every medication whatever its status, with when
  it started and the day its prescription was written (`?medication`, `?code`,
  `?status`, `?lifecycle`, `?started`, `?written`, `?ended`); `?ended` is bound only when the source states a stop, `?status` is
  as the source writes it, and `?lifecycle` is its class under rule L1 (active,
  stopped, paused, unknown or entered in error), which says whether the
  medication is still taken; `?records` is how many records its `?entry` joins;
  `?statuses` gives each record's own status and end, as in
  `pod/My active medications`, `?dosages` the dosage each record states, `?structuredDosages` and `?prescriptionDetails` as in `pod/My active medications` (how the source structured each dosage, item by item with its record, its values with nothing computed, and each record's intent, course and dispensing window), `?narrativeTexts` the text each record's source wrote for it, such as a stop reason, `?reasons` what each record says the medication was given for, as in `pod/My active medications`, and `?sources` each record's source.
- `pod/My procedures`: procedures, newest first (`?performed`, `?procedure`,
  `?procedureCode`, `?status`, `?records`, `?entry`), with the text each record's
  source wrote for it, such as the finding beside a screening
  (`?narrativeTexts`, "<record> <text>", a list, none when no record has
  one), and the `?sources` of each.
- `pod/My reports, notes and documents`: one row for each report and note,
  newest first (`?date`, else `?issued`), with what it says (`?kind`, `?name`,
  `?title`, `?status`, `?contentStatus`, `?conclusion`, `?text`) and its
  `?entry`. Four columns are lists, each an array, absent when unbound: `?codes` (an IRI, or a code "in" its system);
  `?attachments` (media type and title of a file the pod keeps but does not
  read, so a report sent only as a PDF has one and no `?text`); `?results`
  (each result's lab results entry, test, value, unit, reference range and
  "flagged" with its own interpretation codes); and `?sources` (each record,
  "from" its document, when that was retrieved, and each hospital as
  "written by" or "kept by"). Every `pod/My …` question gives its sources so,
  each record of the entry with where it came from, and its other lists in the
  same form.
- `pod/The person this pod is about`: the subject (`?subject`), with what each
  profile tied to it says (`?dateOfBirth`, `?administrativeGender`,
  `?deceased`, `?dateOfDeath`), each value after the profile that states it, so
  hospitals that disagree are both shown, and the `?sources` of each profile.
  No column gives sex: no term holds it.
- `pod/What each document holds that was not carried`: for each document, a row for each place in its source's schema that its adapter does not carry (`?place`, `?count` of the nodes there, `?first` the address of the first), with `?document`, `?retrievedFrom`, `?import`, `?importLabel`, `?imported`, `?adapter` and `?adapterVersion`. An empty answer means the pod keeps no such rows (a document imported before the count existed, an adapter with no list of what it carries, or a kind of document the Bridge does not count yet), not that everything came across; a field it names is still in the kept document at the address `?first` gives.
- `pod/What each folder holds`: each folder's things by type.
- `pod/What each import brought in`: each import's or entry session's revisions.
- `pod/What each report says of a variant`: each report's ACMG classification
  of the variant it names (`?report`, `?variant`, `?classification`, `?date`),
  and the lab's organization record and its name (`?lab`, `?labName`).
- `pod/What everything is called`: every label.
- `pod/What was seen more than once`: entries with more than one record, by place.
- `pod/Which arrivals has the matcher not taken`: each import, entry session, connect and sync that brought a record
  the matcher takes and that no matcher run is informed by (`?arrival`, `?started`, `?arrivalLabel`). The pod runs a
  match for each at its next open and before its next import, connect, entry or `match()`, so an app has no need to ask.
- `pod/Which file states each thing`: where each thing is stated.
- `pod/Which files are out of place`: files the layout puts elsewhere.
- `pod/Which reference versions are current`: the matcher's tables in use.
- `pod/Which view lists each kind`: the views and their entry counts.
- `profile/What needs review`: the profiles no one has answered, and those held back, by hospital; `saidAbout` and `saidNotAbout` are lists of the people on each side.
- `profile/Which judgments name it`: the About judgments on each profile.
- `profile/Which records name it`: the records naming each profile.
- `profile/Whose it is counted as`: whose each profile is, by hospital.
- `record/Its revisions, in the order they arrived`: each record's arrivals.
- `record/What each version says`: each version's statements.
- `record/What needs review`: records whose current state no source change time
  decided, with the state shown, one not shown and why; one Before fixes each.
- `record/Where each record a statement names is now`: for each record a
  statement names, in one entry, spread over several, hidden, held but in no
  entry or not in the pod, with what its entry grew by and the statements
  merged into it.
- `record/Which entry shows it`: the entry each record is in.
- `record/Which judgments name it`: the judgments on each record.
- `record/Why it is in no view`: why a hidden record is hidden.

### Lenses

- `everyday`: the default; a judgment counts unless replaced, retracted or
  made under a table since replaced.
- `export`: for sharing; a matcher's join counts only on a code, or code and day.

## Enter what the person wrote

The app names each entry session once, a new `urn:uuid:` kept in its Turtle, so
its records keep their names on every replay; `enter` refuses
`<urn:cascade:this-entry>`. The record is `<urn:cascade:output-0>` and its content
`<urn:cascade:output-0-version>`.
One template per kind; every value typed goes in through `text()`.

```js
const PREFIXES = `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> .
@prefix dct: <http://purl.org/dc/terms/> .
@prefix prov: <http://www.w3.org/ns/prov#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
`;
const text = (value) => JSON.stringify(String(value));
const day = (value) => `${text(value)}^^xsd:date`;
function iri(value) {
  if (/^[a-z][a-z\d+.-]*:[^\s<>"{}|\\^`]+$/i.test(value)) return `<${value}>`;
  throw new Error(`${text(value)} is no IRI`);
}

function entrySession(pod, type, statements) {
  const session = `urn:uuid:${crypto.randomUUID()}`;
  return `${PREFIXES}
<${session}> a prov:Activity ; rdfs:label "entered by the person" ;
  prov:qualifiedAssociation [ prov:agent <${pod.owner}> ; prov:hadRole cascade:PatientRole ] .
<urn:cascade:output-0> a ${type} .
<urn:cascade:output-0-version> prov:specializationOf <urn:cascade:output-0> ;
  ${statements.filter(Boolean).join(" ;\n  ")} ;
  cascade:patient <${pod.subject}> .
`;
}

const allergy = (pod, { allergen, code, criticality, reaction }) =>
  entrySession(pod, "cascade:AllergyOrIntolerance", [
    `cascade:allergenName ${text(allergen)}`,
    code && `cascade:allergenCode ${iri(code)}`,
    criticality && `cascade:allergyCriticality ${text(criticality)}`,
    reaction && `cascade:reactionManifestationText ${text(reaction)}`,
  ]);
const condition = (pod, name, status, onset) =>
  entrySession(pod, "cascade:ProblemOrDiagnosis", [
    `cascade:conditionName ${text(name)}`,
    `cascade:clinicalStatus ${text(status)}`,
    onset && `cascade:onsetDate ${day(onset)}`,
  ]);
const immunization = (pod, vaccine, code, given) =>
  entrySession(pod, "cascade:Vaccination", [
    `cascade:vaccineName ${text(vaccine)}`,
    `cascade:vaccineCode ${iri(code)}`,
    `cascade:vaccinationOccurrenceTime ${day(given)}`,
  ]);
const procedure = (pod, name, snomed, performed) =>
  entrySession(pod, "cascade:MedicalProcedure", [
    `cascade:procedureName ${text(name)}`,
    `cascade:procedureCode ${iri(snomed)}`,
    `cascade:procedureDate ${day(performed)}`,
  ]);

async function saved(step) {
  const done = await step;
  if (done.refused) await showPerson(`Not saved: ${done.refused}`);
  return done.judgment;
}
const entered = (turtle) => saved(pod.enter(turtle));

const reaction = 'Hives, then "my throat closed"\nwithin minutes';
await entered(allergy(pod, { allergen: "Peanuts", reaction }));
await entered(condition(pod, "High blood pressure", "active", "2021-03-01"));
await entered(
  immunization(
    pod,
    "Hepatitis B",
    "https://ns.cascadeprotocol.org/codes/cvx/08",
    "2004-06-01",
  ),
);
await entered(
  procedure(pod, "Appendectomy", "http://snomed.info/id/80146002", "2012-07-15"),
);
```

`criticality` is `low`, `high` or `unable-to-assess`; a condition's `status` is
`active`, `recurrence`, `relapse`, `inactive`, `remission` or `resolved`; an
allergen or condition name is never blank, else `enter` refuses it; an allergen
code, a vaccine code and a procedure's SNOMED code are each an absolute IRI in
their system, else `iri()` throws. `enter` runs the matcher. Only a
hospital's record gives an entry a status: an entered allergy joined to none has
none, and `pod/My active allergies` lists it with the status `not stated`.

## Judge

A judgment is `<urn:cascade:this-judgment>`, by the owner as the patient, on
records, never entries. The package names it, adds its time, and to a Same, Different or
Erroneous each member's current version as `prov:wasDerivedFrom`. A retraction is named
so too: no judgment, but an activity that `prov:invalidated` one. An app that may retry
names the judgment itself, with a lowercase `urn:uuid:` it mints once and nothing else in
the pod has, and may state its time (`prov:generatedAtTime`, a retraction's
`prov:startedAtTime`): an `xsd:dateTime` with seconds and an offset, `Z` or one from -14:00 to +14:00 (a time with neither is refused), and end of day is
`00:00:00` of the next day, never `24:00:00`. The pod files it under that name, with that
time and that author, and the same name again states the same and writes nothing. A name
that is no lowercase `urn:uuid:`, or that the pod has for something else, throws. A judgment of a record the pod does not hold
is kept, not refused.

```js
function judgment(pod, reason, statements) {
  return `${PREFIXES}
<urn:cascade:this-judgment> a cascade:Judgment ;
  ${[...statements, reason && `dct:description ${text(reason)}`].filter(Boolean).join(" ;\n  ")} ;
  prov:wasAttributedTo <${pod.owner}> ;
  prov:wasGeneratedBy [ prov:qualifiedAssociation [ prov:agent <${pod.owner}> ; prov:hadRole cascade:PatientRole ] ] .
<${pod.owner}> a prov:Person .
`;
}
const members = (records) => records.map((one) => `prov:hadMember <${one}>`);

const about = (pod, profile) =>
  judgment(pod, undefined, [
    "cascade:verdict cascade:About",
    `cascade:subject <${pod.subject}>`,
    "cascade:basis cascade:OwnerStatement",
    `prov:hadMember <${profile}>`,
  ]);
const same = (pod, records, reason) =>
  judgment(pod, reason, ["cascade:verdict cascade:Same", ...members(records)]);
const different = (pod, records, reason) =>
  judgment(pod, reason, ["cascade:verdict cascade:Different", ...members(records)]);
const erroneous = (pod, record, reason) =>
  judgment(pod, reason, ["cascade:verdict cascade:Erroneous", ...members([record])]);
const retraction = (pod, earlier, reason) => `${PREFIXES}
<urn:cascade:this-judgment> a prov:Activity ;
  ${[`prov:invalidated <${earlier}>`, reason && `dct:description ${text(reason)}`].filter(Boolean).join(" ;\n  ")} ;
  prov:wasAssociatedWith <${pod.owner}> ;
  prov:qualifiedAssociation [ a prov:Association ; prov:agent <${pod.owner}> ; prov:hadRole cascade:PatientRole ] .
<${pod.owner}> a prov:Person .
`;
const before = (pod, earlier, later, reason) =>
  judgment(pod, reason, [
    "cascade:verdict cascade:Before",
    ...members([earlier, later]),
    `cascade:earlierMember <${earlier}>`,
  ]);

const judged = (turtle) => saved(pod.judge(turtle));
const inEntry = await recordsBy("record/Which entry shows it", "entry");
const oneAllergy = inEntry(allergies.find((row) => row.records > 1)?.entry);
async function machineJoins() {
  const counts = await pod.ask("judgment/Whether it counts");
  const said = await pod.ask("judgment/Who judged what");
  const joins = new Map();
  for (const { judgment: j, author, verdict, member } of said)
    if (author !== pod.owner && verdict?.endsWith("#Same"))
      if (counts.some((c) => c.judgment === j && c.counts === "true"))
        joins.set(j, [...(joins.get(j) ?? []), member]);
  return joins;
}
for (const records of (await machineJoins()).values())
  if (records.some((one) => oneAllergy.includes(one)))
    await judged(same(pod, oneAllergy, "confirmed"));

async function sameAs(word, other, reason) {
  const [[mine], [theirs]] = [await search(word), await search(other)];
  if (!mine || !theirs) return undefined;
  const pair = [...inEntry(mine.entry), ...inEntry(theirs.entry)];
  return judged(same(pod, pair, reason));
}
const joined = await sameAs("high blood pressure", "hypertension", "same");
if (joined) await judged(retraction(pod, joined, "my doctor disagrees"));
await sameAs("bronchitis", "asthma", "the chest problem was my asthma");

const neverHad = inEntry((await search("back pain"))[0]?.entry);
for (const one of neverHad) await judged(erroneous(pod, one, "never had it"));
```

A Same or Different names the records the person means, typically two: "the new
asthma record is not the same as the old one". Offer it per record or pair
inside an entry, never one Different over a whole group, which overrides the
person's own Sames. A Different wins over a Same, though a later record can
rejoin them. A Same over the records the matcher joined rests the join on the person, who never replaces or retracts the matcher's judgment. An Erroneous
record leaves every view; one over a revision only stops it being current. A
`before` names two revisions, of one record or of two an entry joins, as
`record/Its revisions, in the order they arrived` or `record/What needs review`
gives them, the earlier first: it outranks every clock, so it is how the person
fixes a pick `record/What needs review` lists, and picks which member of an
entry leads. A retraction takes a judgment back; none is edited.
`cascade:OwnerStatement` is the one basis a person states.

When a newer rule list stops joining pairs the matcher joined, its first run
files one finding naming those matcher judgments, and `entry/What needs review` lists it
as rows sharing one `finding`, one per pair now apart, each with its `record` and
`otherRecord`. Show it as one line the person answers once, by the records of each
pair, never by the finding, whose name the pod derives and which a judgment
cannot name: a Same over a pair's two records joins it, or one
`cascade:Acknowledged` of kind `cascade:MatcherJudgmentsNoLongerReached`
(`cascade:answersWarningOfKind`) for each pair, whose members are exactly that
pair's two records, takes that row off and changes nothing else. File one for each
row to take the line off: a longer list of records answers no pair.

## When an export holds someone else's records

An export can carry another person's records, a child's, under a hospital the
look lists as holding the subject's records (`holdsSubjectsRecords`), and `bringIn` claims that profile too. Only `claimedProfiles`, shown
to the person, catches it: retract the About of any profile not theirs.

```js
const isMine = (profile, naming) =>
  askPerson("Are these your records?", { profile, records: naming(profile) });
async function confirmClaims(imported) {
  const naming = await recordsBy("profile/Which records name it", "profile");
  for (const { profile, judgment: claim } of imported?.claimedProfiles ?? [])
    if (!(await isMine(profile, naming)))
      await judged(retraction(pod, claim, "these are someone else's records"));
}

await confirmClaims(await bringIn(pickExport()));
```

## The steps run separately

After the yes, `import` with `{ match: false }` and no `claimProfiles` only files, and claims nothing
(`claimProfiles` names the profiles the person confirmed beforehand, as a list or as a function of the profiles the import names), so each profile is asked about alone: claim each
`unclaimedProfiles` one with an About, then `match` the import's `activity`. A stop
between the import and its `match` is made good by the pod: the next open, and the next
`import`, `connect`, `enter` or `match()`, first match each arrival no matcher run took. `match()`
with no argument is a recheck of the joins the pod holds: it takes no record of an arrival by itself,
and it is the pod, before it, that matches the arrivals no run took. Then offer each counting join of the matcher's, a pair at a
time, filing a Different over a pair the person says no to.

```js
const fileOnly = { claim: false, match: false };
const filed = await bringIn(pickExport(), fileOnly);
const naming = await recordsBy("profile/Which records name it", "profile");
for (const profile of filed?.unclaimedProfiles ?? [])
  if (await isMine(profile, naming)) await judged(about(pod, profile));
if (filed?.activity) await pod.match(filed.activity);
for (const records of (await machineJoins()).values())
  for (const [i, one] of records.entries())
    for (const other of records.slice(i + 1))
      if (!(await askPerson("Are these the same?", [one, other])))
        await judged(different(pod, [one, other], "not the same"));
await pod.close();
```

## Sample people

`cascade-runtime/samples`, in Node, carries the made-up people the package ships, for a first run, a demo
or a test of an app. `await samplePeople()` lists them: each `person`'s name (`alex-rivera`), their own name
(`title`) and the `exports` their story brings in, in its order, each by the name of its download in the person's kit
(`harbourline-2022`, `st-columba-2024`).
`await sampleExport(person, name)` is the path of one export, which `look` and `import` take: the folder of an Apple
Health export, a C-CDA file or the folder of a saved pull, as a person's phone or portal handed it out.
`await loadSample(person, folder, { through })` makes the person's pod in a missing or empty folder on the tables
of the folder it is in, performing their story to its end or through the step `through` names, as the starter's
`npm run reset` does; it returns the steps performed. A person or an export the package does not carry is a
`Refusal` naming those it does, and so is a folder that is not empty or absent. `cascade-runtime/fixtures` is for tests only: what a test of the package builds
on, which an app does not import.

```js
import { loadSample, sampleExport } from "cascade-runtime/samples";
const firstExport = await sampleExport("alex-rivera", "x-e2");
await loadSample("alex-rivera", "pods/alex-rivera", { through: "J1" });
const her = await openPod("pods/alex-rivera");
await showPerson(await her.ask("pod/My active allergies", { lens: "export" }));
await showPerson(await her.look(firstExport));
await her.close();
```

## The app's core

`cascade-runtime/app` is this runtime's own aid to app builders; a conforming runtime need not provide it. It is what
every screen of an app reads and writes through, with no framework: `podApi(host)`
gives each operation of the starter's app (`pods`, `answers`, `ask`, `makePod`, `unlock`, `connect`, `bring` and
the rest), each taking and giving plain JSON and refusing bad input with a `Refusal`, which it exports. In Node, `nodeHost({ folder })`
is the host whose pods are the folders in `folder`, with the reference tables beside them. In a browser the same import
gives `browserHost({ samples })`, whose pods are the IndexedDB databases and whose samples are the pods published at
`samples.at`, and `popupSignIns()`, which signs in at a hospital in a popup. A page that runs pods loads it from the
package's browser build, which shares its modules with `cascade-runtime`, so serve both from the one `dist/browser/`
(`cascadeRuntime()` of `cascade-runtime/vite` maps both; a bundler with no plugin resolves both to those same files).
Each entry
is a short file that imports shared chunks: `cascadeRuntime()` preloads them, and a page without it lists the files of
each entry it imports from `dist/browser/preloads.json` as `<link rel="modulepreload">`.
`remoteApi(base)` calls the
same operations at a server's `POST /api/<operation>`, `INPUT_SCHEMAS` are what each operation may be sent, and `TOOLS`
are the tools a model reaches the app by, each at its consent tier. Close it once, as a pod is closed. A page whose
pods are at its server bundles `cascade-runtime/app` itself (`cascadeRuntime({ browser: false })`), and carries only
what it imports of it: `remoteApi`, the wording and the page's functions below, never the engine. However a page
resolves the package, it has one runtime: the plugin's build, the plugin's development server and a bundler with no
plugin each give the page that runs pods one copy, and the page that talks to a server none.

```js
import { nodeHost, podApi } from "cascade-runtime/app";
const api = podApi(nodeHost({ folder: "pods" }));
const { rows } = await api.ask({
  pod: "alex-rivera",
  question: "pod/My active allergies",
});
await showPerson(rows);
await api.close();
```

The same import says what a pod holds the way every app says it: a row of "What needs review" as a sentence
(`worthALook`), an entry's page (`entryOf`), a day (`day`, `dayOrAsWritten`), a change after a medication
(`changeSaid`), a pull (`pullSaid`), a person's or a pod's name (`personName`), a connection that failed
(`failureSaid`). The tiles a pod's page shows are the app's own, each a `Section`: the question it shows, the column
of a row's name, its code columns and its table's columns. Give them as `podApi(host, { sections })`, and to each
function that takes `sections`: `answers` then asks their questions, and an entry is named as its tile calls it.

**A server for the app, in Node.** `appHandler({ api, own, launch, address, back })` is one handler any server mounts: it
takes a `Request` and gives a `Response` (`handle(request, pages)`, `pages` answering any address a person opens: the
built app's files and page, or in development Vite's). It answers `POST /api/<operation>` over `podApi`, checked against
`INPUT_SCHEMAS`; `GET /tools` and `POST /tools/<name>`, the reads of `TOOLS`; `/chat` when the app gives a `chat`;
`/callback`, where a hospital's redirect comes back (`back(url)`, from `signIns()`); and `/world-date`. It refuses a
request whose `Host` is not the server's own (`own()`), a method that is not GET or POST, and a POST from another site,
and it asks every route that reads a pod for the launch cookie: the server prints one address, `/?launch=<token>`
(`newLaunch()`), the first request to carry the token is given the cookie (`launchCookie(url)` names it for the port) and
the token is spent, so no other program on the machine reads the pods. With `pagesNeedLaunch` the pages ask for it too,
as development's do. Mount it in your server's catch-all route: for Hono, `app.all("*", (c) => handle(c.req.raw, pages))`.

**The page's side, with no framework.** The same import, in the page, says what the page is doing in `data-state` on the
body (`pageBusy`, `pageReady`, `pageFailed`, `pageSettled`, and `watchRouter(router)` for a data router such as React
Router's, with `pageCommitted` told by the commit that draws what the router read), warms the engine once the first
screen is drawn (`warmEngine(host)`, `whenNamed(read, unsaid, what)`), counts the calls a person caused for the idle lock
(`idleCounted(api)`, `revalidateWhenIdle(revalidate)`), and offers a model the app's tools through the page's model
context, where the browser has one (`offerTools`).

**The build.** `cascadeRuntime({ app: true })` of `cascade-runtime/vite` adds to the one plugin what an app needs beside
its bundle: the About box's attributes on the body (`CASCADE_NAME`, `CASCADE_VERSION`, `CASCADE_CODE`, `CASCADE_HUB`, and
for a browser build `CASCADE_SAMPLES`) and, in the browser build, the demo hospitals' service worker with their data, the
demo people and the page a sign-in returns to; it needs the `@the-cascade-protocol/sandbox` package the app depends on.
`devOptions(root, pods)` gives development's Vite options with the pods folder never served or watched, and `looks` is
what `samplesToPublish({ lookups: looks })` keeps for a first visit's first paint; an app with its own tiles gives
them as `podApi` takes them, `lookups: (pod, tables) => looks(pod, tables, { sections })`.

## In a browser

In a browser, the same import, served with the package's `components/` beside
its `dist/`, runs every call. A pod's name names
its IndexedDB database, `cascade-pod:<name>`; `openPod(name, { from })` starts
an empty one as a copy of the pod published at the URL `from`: from its pack,
`<folder>.pack.json`, when one is published beside it, else as its `files.json`
lists it, with the `answers.json` and `pod.json` published beside it. Its
answers are kept in `cascade-answers:<name>`, `podTitle(name)` reads the title typed when
it was made (undefined where none is kept), and `deletePod(name)` deletes both. Its address is a name, never the page's. A browser may clear its storage,
and the pod with it. A pod with kept answers opens and answers its questions
without the engine, a 4 MB module; the first call that computes loads it, and
`warm()` loads it and compiles the Bridge ahead, so both are ready when a
record arrives.
A browser has no path, so `look` and `import` take the files the person picked,
each by its path: `new Map([...input.files].map((file) => [file.webkitRelativePath || file.name, file]))`
from an `<input type="file">`, with `webkitdirectory` for an export's folder.
Node takes such a map too. The first `import` loads the Bridge, about 4.5 MB.
A browser keeps its tables in one IndexedDB database for the app,
`<name>:cascade-tables`, `name` the page's folder unless
`configureTables({ name, fetch })` says otherwise before the first pod opens.
It reads the feeds once the engine loads, and `checkTables()` is "Check now".
`configureTables` also takes `feeds`, `preference` and `checkOnOpen`, as Node
does; a browser runs no builder and reads no file of the app's.
An empty database starts from the package's starter copies, as a folder does:
each version is copied in when first read, and `start()` copies the rest
and then lists them for search, one at a time.
A pod copied with `from` is taken as published: its first open records the
tables the browser then holds without adopting them, and a later open adopts
only tables newer than those.

An app that bundles the package, as Vite does, serves its browser files at a
base it names before the first pod opens:
``configureRuntime({ base: `${import.meta.env.BASE_URL}cascade-runtime/` })``.
The base is the folder holding the files of `dist/browser/` and, beneath them,
`components/`; the components, every worker, the Bridge and the engine's module
are read from there, and without a base from beside the module, as the package
lays them out. Of `components/` a page reads `cascade-runtime.json`,
`packed.json`, and for `tables/` and each component `packed.json` names
(`<repository name>/<commit>`) its pack `<folder>.json` and the files its
`files.json` lists; never the tables' listings, which a page makes itself.
A pod's answers are kept under `browserBuildVersion()`, fixed when the package was
packed, as `browserBuildVersion()` of `cascade-runtime/published` gives it in Node, so
answers published from Node are read in the page without the engine.
A browser app's TypeScript reads the browser build's types only with
`"customConditions": ["browser"]` in its `tsconfig.json`; without it, it is
given Node's. A Vite app's `vite.config.ts` copies those files into
`public/cascade-runtime/`, and needs nothing else:

```ts
import { cp, readFile, rm } from "node:fs/promises";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const RUNTIME = "node_modules/cascade-runtime/";
const BASE = "public/cascade-runtime/";

/** What a page reads of the installed package's components, by its path under the package. */
async function served(): Promise<string[]> {
  const json = async (path: string) =>
    JSON.parse(await readFile(RUNTIME + path, "utf8"));
  const packed: { components: { repository: string; commit: string }[] } =
    await json("components/packed.json");
  const folders = [
    "components/tables",
    ...packed.components.map(
      ({ repository, commit }) =>
        `components/${repository.split("/").at(-1)}/${commit}`,
    ),
  ];
  const paths = ["components/cascade-runtime.json", "components/packed.json"];
  for (const folder of folders) {
    const listed: string[] = await json(`${folder}/files.json`);
    paths.push(
      `${folder}.json`,
      `${folder}/files.json`,
      ...listed.map((path) => `${folder}/${path}`),
    );
  }
  return paths;
}

/** The browser build and what it reads, at the base the page names, before Vite serves or builds. */
function cascadeRuntime(): Plugin {
  return {
    name: "cascade-runtime",
    async buildStart() {
      await rm(BASE, { recursive: true, force: true });
      await cp(`${RUNTIME}dist/browser`, BASE, { recursive: true });
      for (const path of await served()) await cp(RUNTIME + path, BASE + path);
    },
  };
}

export default defineConfig({ plugins: [react(), cascadeRuntime()] });
```

## The reference tables

The matcher's reference tables come from the feeds `cascade-runtime.json`
names. The pods in a folder share `.tables/` in it: the first `openPod` in a
process reads the feeds, unless `tables.checkOnOpen` is `false`, and keeps each
newer version that verifies, however long the downloads take in all; a feed or
download that has not answered in 10 s is left for a later check. `(await tablesBeside("pods")).check({ cache: "no-cache" })`
checks again ("Check now"); a feed that cannot be read now says `later`, and
nothing is thrown. Opening a pod after its tables changed gives it them, in
the background: `openPod` returns first, and that starts once the pod has no
call waiting, so a question asked as it returns, or from those answers, is
answered over the pod as it was (calls that keep it busy hold it back 2 s at
most); one asked while that runs is answered with the
rows kept for the pod as it was, or else once it is done; `pod.unheldTableVersions()`
answers over the pod as it was, and any other call, `close()` too, waits for
it. `await pod.opened` settles
once that is done, saying what it wrote, and `unheld`, the versions the pod
names that the app does not hold, which it is matched without; an app asks
again then to show the newer answers. It rejects if that failed, and the pod
stays open; the next open runs it again. A browser's pod drawn from its kept
answers settles `opened` once a call opens it with the engine, or at `close()`.
It waits on a timer, so under `mock.timers` it never settles until the timers
are ticked. Whatever the tables, that step also matches each arrival no matcher run
was informed by, which a stop between an import and its `match` leaves (an import
whose profiles no About claims has none to take, and waits for the claim): `opened`
then settles with the files it wrote. With the tables unchanged and nothing owed
it is settled undefined before the first call returns, the one question of what is
owed having been asked of the pod's database ahead of the calls (a first `ask` waits
for it as it waits for the database), so a page need not show "taking something in"
for it. A pod with no database that holds the pod as it stands (a browser's, or a
folder's whose `pod.db` is missing or stale) builds nothing to ask it when the tables
did not change: `opened` is settled undefined at once, and the arrivals are matched at
the pod's next write or the first call that reads the pod's build (a question,
`agreement`, `medicationClasses`, `panelResults`, `joinedBy`), which waits for them;
a session that only looks (`look` never makes them), checks an entry, retitles or is
answered from kept answers never pays for them. A match that fails there is made again
by the next write or `await pod.match()`, never by a read, and the call that triggered it
and the reads after it are answered over the pod as it stands; one the rules refuse is
made no more by a read and does not stop the other arrivals owed. A later `await pod.match()`
(or the next import, connect or entry that matches; `match: false` tells nothing) tells of it as its `refused` only if
the rules refuse it again, so a session that only reads is not told. A pod closed before
the step started is left as it was, and the next open takes them. A pod in memory gets the package's starter copies.

What a page shows of the tables, the same `Tables` answers, in Node and in a
browser (`appTables()`), as plain values: `held()`, each series with its
source, licence, credit, versions and how fresh its feed is; `uses()`, the
pods last opened with each version, by name; `search(series, text, page)`, the
codes of its current version, or of several series' (a source's), that are
`text` or whose name holds it, 50 a page (`total` of them, the page after
`offset`), each with what `about(codes)` says of it (its `notation`, the code as
written; its name, status and `ingredients`: the codes it maps to in the first
product ingredients table that maps it) and the codes it maps to; `codeNamed(series, notation)`, the code written so that
they list or map to, from the first series that holds one; and `facts(code)`,
what every held table says of a code, each fact with its series and version,
a variation's classification among them (`classifications`), and the code's own
page at its publisher (`page: { href, system }`) where its code system has one; and
`variantClassification({ gene, hgvs, variations })`, what the app's current
version of the first held variant classifications series that covers the gene
says of a variant: `rows` with its one row (found by its ClinVar IDs when it has
any, by its HGVS expressions only when it has none), `not found`, `not covered`
with the genes the series covers, or `no series`; and `labels(concepts)`, each
concept's name in the vocabulary. `pod.agreement()` says how each report of a
variant stands to that row (`report`, `row`, `origin`, `verdict`: `agrees`,
`differs`, `labs disagree` or `as ClinVar writes it`; no row for a report with
none), over the app's current version of the series; it writes nothing to the
pod but, as the first read of its build, the matches it is owed. A pod's page shows each variant's reports beside what ClinVar says today,
from these, and the series' credit. A pod's own page names a record by its code's name, else by the record's own
text, from its question's code columns in this order: `code` of
`pod/My active allergies`, `pod/My active medications`, `pod/My lab results`
and `pod/My immunizations`; `conditionCode` of
`pod/My active conditions`; `procedureCode` of `pod/My procedures`. Each holds a
code's IRI in its system, which `about` takes as it is. Its "Worth a look"
lists each entry that needs review, each report that differs from ClinVar today
and each pair of medications in two entries that have an ingredient in common,
every line linking to its entry, with one tag (`Needs review`, `Differs`,
`Retired code`) shared by a line, a row and an entry. Both medications of a pair
say it on their entries, with the table and version it came from. The pair is a
hint from the tables, not a review item of the pod, which cannot read them: a
combination maps to its own multiple-ingredient concept (RxNorm's MIN),
never to each of its ingredients, so lisinopril and lisinopril with
hydrochlorothiazide share none.

A LOINC code a pod's lab result states is named by LOINC's long common name where
the app holds the LOINC names. `facts(code)` gives, beside the rest, `panels`: for
a LOINC panel its `members` by their sequence, each with whether the panel
requires it (`required`), and for a member the panels that hold it (`heldBy`, a
page of them); and `classes`: for an RxNorm code the classes of its ingredient,
each `in` list a `relation` (`cascade:establishedPharmacologicClass`,
`cascade:mechanismOfActionClass`, `cascade:physiologicEffectClass` or `cascade:chemicalStructureClass`), the
`class` with its name, and `through`, the code FDA gave the class to when it is
not the code asked of (FDA classes estradiol, not a tablet of it). A class is
joined only on exact evidence, relation by relation, as the vocabulary's
`tables/medication-classes-through-precise-ingredients.rq` says: a row on the
code itself, else the rows of the code's own precise ingredients
(`cascade:hasPreciseIngredient`), else, in a product ingredients version that states
precise ingredients, its ingredient's own rows (an estradiol tablet takes
estradiol's). Each relation is decided apart, so one product can take some from
its precise ingredient and others from its ingredient: Recorlev takes the
established class and the mechanisms of levoketoconazole, and its chemical
structure (Azoles) of ketoconazole, which levoketoconazole has no row for; the
`through` of each class says which. Never a different form's: a lisinopril
tablet gets none of the classes FDA gives lisinopril anhydrous, and `withheld`
names the relation and the ingredient whose other form is classed, only from a
version that states precise ingredients (one that states none cannot say
RxNorm does not tie the product to the form, so it withholds nothing and the
page gives its general reason).
`tables.classedElsewhere(codes)` gives those ingredients for codes in no class.
`pod.medicationClasses()` says which of the pod's active medications are in
which class (`entry`, `medication`, `class`, `relation`, `origin`, `through`,
`stated`: whether the class is on a code the entry states), by the app's current
tables. It writes nothing but, as the first read of the pod's build, the matches it
is owed. A combination of ingredients is in no class, since
MED-RT classes none, and the starter's page says so; it says too which medicine
is in none because FDA classes a different form of its ingredient. A code's
ingredients (`about().ingredients`) are its ingredient rows (`obo:RO_0002248`),
never its precise ingredient rows.
`pod.joinedBy()` says which table versions joined each entry's records
(`entry`, `used`): those a counting machine Same cited, never the rule list or a
record's version.
`pod.unheldTableVersions()` names the pod's current table versions this
device's tables lack, of series a machine Same used another version of: such a
Same does not count here (M7), so an app says so. `(await pod.opened).unheld` names them
only at the open that changed the tables; this answers on every read, and is
undefined, not known yet, while a page draws a copied pod before the engine
loads.

An app sets its own tables in a `cascade-runtime.json` of its own, in the
folder it runs in, naming `tables` and nothing else, or in code with
`configureTables({ ... })` before the first pod opens; each field given replaces
the package's, and code wins over the file. `feeds` lists every feed the app
reads, the package's among them if it keeps it; `preference` gives each table
kind's IRI the series a person reads it from, first first; `checkOnOpen: false`
leaves only "Check now". `(await tablesBeside("pods")).about([codeIri])` gives
each code asked, with its notation (the code as written) and its name, status
and ingredients from the first series in that order that holds it; a code no
table holds has its notation alone.
In Node only, `builders` names sources whose builders run on this machine in
each check, a name under cascade-reference-tables' `builders/` or a path from
the file; what one builds is kept as a feed's versions are, from
`pods/.builds/<name>/`. A version that does not descend from the one held of
its series is never kept. A builder runs through cascade-reference-tables,
which the app installs itself, at the build the package was tested with, which
its release's notes name:

<!-- TABLES -->

## What it cannot do yet

- The feed is a draft: until it publishes a series, a rule reading its kind
  joins nothing.
- Alex's story runs into 2027: a record entered today orders before hers.
- Node 24 or later, the pod in a folder or in memory; each call rebuilds its views.
- Sign-in reaches only the test directory: the demo hospitals and the SMART
  launcher, no real hospital. A sign-in lasts one pull: no refresh, no staying
  signed in.
- No server or sharing.
