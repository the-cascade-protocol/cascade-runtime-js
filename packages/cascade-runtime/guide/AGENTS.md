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
- **Medications**: drug, RxNorm code, prescribed or on the person's list, the
  prescription's details, how it is to be taken.
- **Medication dispenses**: a pharmacy's fill: drug, RxNorm and NDC codes, when it
  was handed over, the prescription it fills, whether it was picked up.
- **Lab results**: test, LOINC code, value, unit, the time taken.
- **Observations**, once a source supplies them: what anyone measured or
  noticed: name, code, value (a number or words), unit, the time.
- **Variants**: gene, HGVS expression, ClinVar variation ID.
- **Variant interpretations**: a report's ACMG classification of a variant, and
  the day it was issued.
- **Reports**: a report's name, code, conclusion and text, the results it
  names, the time its results are about.
- **Notes and documents**: a note's type, title, date and text.
- **Patient profile**: how each hospital names the person.

Nothing else. A daily measurement is an observation, which no template below
enters, so tell the person and build none. Records come from two formats: an Apple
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
the same IRI, under which the person acts in the pod, `address` a random base its names are made from: no identity
is registered under either.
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
  origin, in the folder of the page, and calls `useDemoHospitals(scriptUrl)`
  with that file's address before connecting.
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
strings, split at that separator (the unit separator, U+001F, which no text a source wrote holds). `ask` with a query of
your own has no list columns. Each question's columns, and how to read a list's items, are written at the top of its
`.rq` file, under `components/cascade-vocabulary/<commit>/queries/questions/` in the installed package.

A claim its maker withdrew stays in every list. Each `pod/My ...` question and `entry/What a person made or agreed to`
have a `withdrawn` column saying who withdrew it and when, empty when no one did: filter on it, no second question.

- `entry/What it shows`: each entry's fields and its members', each with the record it came from, the lead's first, and the parts of a dose, a reference bound or a time written short of the second, each value with the `Part` it sits on.
- `entry/What needs review`: entries a person should look at, and why.
- `entry/Where it came from`: each member's arrival, import and hospital, who asserted it and how they know it, and who recorded it.
- `entry/What a person made or agreed to`: each claim a person made or agreed to, and which.
- `judgment/What needs review`: Same judgments a newer version may undo.
- `judgment/Whether it counts`: whether each judgment counts, and why not.
- `judgment/Who judged what`: everything each judgment says, a link's `fromMember` included; a note or a question as well, with what it targets as `about`.
- `pod/How many judgments count`: counting judgments by verdict and maker.
- `pod/How many of each kind`: things of each type.
- `pod/Every record, who said it and how it arrived`: every record, hidden or not, with its kind, `category`, each maker
  and recorder of the act that said its current revision, when and by which act and channel it first arrived, how many
  versions it has, the entry that shows it and the judgments about it.
- `pod/Every entry, by view`: each entry of each view, with the view's title, how many records it joins, its `category`,
  `status` (a literal or an IRI), `onsetOrDate` and who said it.
- `pod/Who said what, by maker`: a row for each maker (the patient, a related person, a model, an organisation, the matcher) counting the claims it said, the judgments it agreed with or declined, the links, notes and joins it made, what it withdrew and what it wrote down for another.
- `pod/My active allergies`: allergies a hospital gave the status active, or none gave a status (`not stated`), each
  with its most severe criticality and what each record says of the reaction.
- `pod/My active conditions`: conditions whose status is active and not ruled out, with what was given for each.
- `pod/My condition history`: every condition whatever its status; one its source refuted is `ruled out`, never
  resolved.
- `pod/My active medications`: medications whose status is active, with each record's own status, dosages and reasons.
  One a record stopped is only in `pod/My medication history`.
- `pod/My genetic variants`: variants, a row for each code an entry states.
- `pod/My immunizations`: immunizations, newest first, with the sources of each.
- `pod/My lab results`: lab results, newest first, with their flags and reference ranges.
- `pod/My medication history`: every medication whatever its status, with its lifecycle class (whether it is still
  taken).
- `pod/My observations`: what anyone measured or noticed, newest first, with its value as a number and unit or as words.
- `pod/My procedures`: procedures, newest first.
- `pod/My reports, notes and documents`: one row for each report and note, newest first; a report sent only as a PDF
  has an attachment and no text.
- `pod/The person this pod is about`: the subject, with what each profile tied to it says, so hospitals that disagree
  are both shown. No column gives sex: no term holds it.
- `pod/What each document holds that was not carried`: for each document, each place in its source's schema its
  adapter does not carry. An empty answer means no such rows were kept, not that everything came across.
- `pod/What each folder holds`: each folder's things by type.
- `pod/What each import brought in`: each import's or entry session's revisions.
- `pod/What each matcher run filed`: each matcher run's judgments, a row for each record a judgment joins, with its
  justification and the rule list version it is asserted under. A run that joined nothing has no row.
- `pod/What each pull answered and refused`: for each document a pull brought, each class of record its source
  answered a search for or refused one for. A refusal is not an absence: the pod may hold part of that class.
- `pod/What each report says of a variant`: each report's ACMG classification of the variant it names, and its lab.
- `pod/What everything is called`: every label.
- `pod/What happened, in order`: every act that changed the pod, oldest first, with its channel, who said it, who wrote
  it down and how many records it touched; a matcher run names the act whose records it took
  and is said by the Cascade matcher.
- `pod/What was seen more than once`: entries with more than one record, by place.
- `pod/Which arrivals has the matcher not taken`: each arrival no matcher run has taken. The pod matches each at its
  next open or write, so an app has no need to ask.
- `pod/Which file states each thing`: where each thing is stated.
- `pod/Which files are out of place`: files the layout puts elsewhere.
- `pod/Which reference versions are current`: the matcher's tables in use.
- `pod/Which view lists each kind`: the views and their entry counts.
- `profile/What needs review`: the profiles no one has answered, and those held back, by hospital.
- `profile/Which judgments name it`: the About judgments on each profile.
- `profile/Which records name it`: the records naming each profile.
- `profile/Whose it is counted as`: whose each profile is, by hospital.
- `record/Its revisions, in the order they arrived`: each record's arrivals, with the words of each version as its maker wrote them.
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

## Keep what the person says about an entry

Never store an entry's IRI. It is named from the record that sorts first, so it
changes when a source joins with a record that sorts before them all. What the
app keeps about an entry, an answer, a note, a link or a cached list, names
every record the entry held when the person said it (the `record` rows of
`record/Which entry shows it` for that `entry`), and no version: save what the
person saw, a dose or a status, in the app. Record IRIs hold still across
imports and rebuilds while the pod keeps its naming scheme and is rebuilt from
the same originals.

To show it, find the entry of each record it names through
`record/Which entry shows it`, read again after every import or rebuild, and
each time add the found entry's current records to the statement's; only ever
add, so what it names follows a source that joins. Two entries that share a
record are one thing, so a cache keyed by records tells "the same medicine,
renamed" from "one stopped and another started". A record is in at most one
entry. When a person judges two of an entry's records Different, a statement
that named records on both sides finds two entries: show it with each.

A record with no row in `record/Which entry shows it` is not necessarily gone.
If `record/Why it is in no view` gives it a row, it is only hidden: show that
reason. If neither question gives a row, the pod no longer holds it: an
original was removed and the pod rebuilt. A statement none of whose records is
held is kept and shown apart, with what the app saved of it, and the person can
say it again of an entry shown now. Why: the "view entry" row and its reason in
<https://github.com/jayostis/cascade-vocabulary/blob/main/decisions/naming.md>.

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
  prov:qualifiedAssociation [ prov:agent <${pod.owner}> ; prov:hadRole cascade:AuthorRole , cascade:PatientRole ] .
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

The session's `cascade:AuthorRole` association names who asserted what the entry states, with the capacity they
state it in: `cascade:PatientRole` for the subject, `cascade:RelatedPersonRole` for another person, whose record
(a `cascade:RelatedPerson` draft) names them. An entry that names no `cascade:EntererRole` association is
recorded by whoever runs the pod: the subject, unless `pod.enter(turtle, { recorder })` names another person's IRI.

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
entry leads. A retraction takes a statement back, a judgment, an assertion, a note or a record; none is edited,
and what it takes back stays in every view, read as withdrawn from `judgment/Who judged what`.
`cascade:OwnerStatement` is the one basis a person states.

A person answers a claim, a record, with `cascade:Agreed` or `cascade:Declined` over it, a decline never an
Erroneous: nothing leaves any view for it, and `entry/What a person made or agreed to` lists what each person made
or agreed to. Of a medication record, `cascade:Taking`, `cascade:StoppedTaking` or `cascade:NotSureIfTaking` says
whether they take it as of the judgment's time, and the next answer names the earlier by `dct:replaces`. A link,
`cascade:IsAboutLink`, `cascade:SupportsLink`, `cascade:CountsAgainstLink`, `cascade:GivenForLink` or
`cascade:AnswersLink`, names two records or more and the one it is from, as `cascade:fromMember`. A note or a visit
question is a Web Annotation (`oa:Annotation`, `oa:motivatedBy` `oa:commenting` or `oa:questioning`, an
`oa:hasTarget` of each record it is about and an `oa:hasBody` that is an `oa:TextualBody`), named and filed with
`pod.judge` as a judgment is; `judgment/Who judged what` lists them, with what each targets as `about`. A judgment, a note
or a retraction that names no `cascade:EntererRole` association is recorded by whoever runs the pod: the subject,
unless `pod.judge(turtle, { recorder })` names another person's IRI.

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
is the host whose pods are the folders in `folder`, with the reference tables beside them; in a browser the same import
gives `browserHost({ samples })`, whose pods are the IndexedDB databases. `remoteApi(base)` calls the same operations
at a server's `POST /api/<operation>`. Close it once, as a pod is closed. The starter is built on it: its code shows
the server, the page and the build around it.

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

A Vite app serves the browser build and what it reads with `cascadeRuntime()` of
`cascade-runtime/vite` in its plugins, as the starter's `app/vite.config.ts`
does. A browser app's TypeScript reads the browser build's types only with
`"customConditions": ["browser"]` in its `tsconfig.json`; without it, it is
given Node's.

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
stays open; the next open runs it again. It waits on a timer, so under
`mock.timers` it never settles until the timers are ticked.

What a page shows of the tables is the same `Tables` in Node and in a browser
(`appTables()`): what is held, a search of codes, and what each table says of
a code. A combination maps to its own multiple-ingredient concept (RxNorm's
MIN), never to each of its ingredients, so lisinopril and lisinopril with
hydrochlorothiazide share none, and a combination is in no MED-RT class.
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
- Node 24 or later.
- Sign-in reaches only the test directory: the demo hospitals and the SMART
  launcher, no real hospital. A sign-in lasts one pull: no refresh, no staying
  signed in.
- No server or sharing.
