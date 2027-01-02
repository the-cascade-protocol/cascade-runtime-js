# Building an app on a Cascade pod

## What this is

A pod holds one person's health records, from their hospitals and what they
entered themselves, with their judgments on them, read and written only through the calls
of `cascade-runtime` below: <https://reference.cascadeprotocol.org/>.

## What a pod holds

- **Allergies**: allergen, criticality, reactions, when it resolved.
- **Conditions**: name, status, onset.
- **Immunizations**: vaccine, the day given, or the day it is planned for.
- **Procedures**: name, the day done, or the day it is planned for.
- **Medications**: drug, RxNorm code, prescribed or on the person's list, the
  prescription's details, how it is to be taken; the form, ingredients, batch and
  package, and whether a substitute is allowed.
- **Medication dispenses**: a pharmacy's fill: drug, RxNorm and NDC codes, when it
  was handed over or, where its source states only that, prepared, the prescription
  it fills, whether it was picked up.
- **Lab results**: test, LOINC code, value, unit, the time taken; the method, the
  body site and the specimen, where a source states them.
- **Specimens**: what was sampled, the time it was collected, its status.
- **Observations**, once a source supplies them: what anyone measured or
  noticed: name, code, value (a number or words, or a coded answer's text), unit, flag, reference range, the time.
  An observation's row reads as a lab result's does. A blood pressure as FHIR sends it is one observation whose
  `components` are a systolic and a diastolic; one a C-CDA Vital Signs Organizer sends is a panel, an observation whose
  `members` are the records it names. A systolic is shown beside a diastolic (`pairedDiastolic`) only inside one
  observation or one panel (rule C6d); the pod stores no pair.
- **Variants**: gene, HGVS expression, ClinVar variation ID.
- **Variant interpretations**: a report's ACMG classification of a variant, the
  day the report was issued and the day its results are about, two dates.
- **Reports**: a report's name, code, conclusion and text, the results it
  names, the time its results are about, the order it answers and its key images.
- **Notes and documents**: a note's type, title, description, text and the day it
  was written, or else the day its source's index filed it; its title, and the
  documents it says it replaces or adds to.
- **Family history**: what a source says of a relative: the relationship, the
  name it wrote, ages, death and their conditions. A relative's condition is
  never the person's.
- **Visits**: a visit's class and types, when it started and ended or when it is planned for, its diagnoses, who took
  part and at which organization.
- **Practitioners**: the clinicians a record, the profile or a document names: name and identifiers. A clinician's
  work address and phone are not in the pod.
- **Patient profile**: how each hospital names the person, and the identifiers it has for them, which no read gives
  unless asked for by name.

Nothing else. A daily measurement is an observation, which no template below
enters, so tell the person and build none. Records come from two formats: FHIR R4, in an
Apple Health export, unzipped, or a Bundle or NDJSON file a portal hands out, and C-CDA, a summary of care as a file
or a zip of them (IHE XDM).

## What an app never does

It never writes a pod's files, and reads them only through `pod.store`. It never parses Turtle. It never names a
thing: it uses the templates' placeholders and the IRIs a call returned. It never imports or claims what the person
has not said is theirs. It opens a folder once, awaits each call, and passes no address.

A result with `refused` is the rules turning the person's data down: nothing was written, so show them the reason. The JSON writes (`judge`, `annotate`, `retract`, and `import` and `connect` on a session) say it as `{ written: false, refused }`, or `{ written: false, invalid }` for references that name nothing, each with the key of the body it was in (below). A
thrown error is the app's mistake: an unknown kind, a member that names no record, a folder holding files but no pod,
a call after `close`. Only `look` of a folder or file that is no export is the
person's doing, caught below.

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
const pod = await openPod("pods/mine", {
  title: "My records",
  app: { name: "my-health-app", version: "1.0.0" },
});
const session = await pod.session({ requestingPerson: pod.subject });
```

(`pod.session` is async: it reads the store for the people the pod holds.)

`app` is the app, by the `name` and `version` of its package.json: every write is made through it. A pod opened with
none reads, and writes nothing. Each write is made on a session, `pod.session({ requestingPerson })`, for the person
using the app: the pod's subject, or a related person the pod holds, by IRI or `person:` reference, or `null`, given so
on purpose, for no one. Nothing defaults, and nothing is authenticated: the app says who the person is. A session never
changes; another person is another session. Every write leaves an audit record, refused or not, naming the person, the
app and the call: `pod.store.audit()` lists them, newest first.

Every pod keeps a store beside it: `pod.store` gives the calls that read it (see [Read](#read)), and the store is kept
between sessions.

A pod opened with an `app` reads, as it opens, what its first write needs, so that the first write costs what a later
one does. `await pod.warm()` settles when that is done; an app that shows a screen first can call it and wait before it
offers a button that writes.

A missing or empty folder is a new pod, the only time `title` is read;
`openPod()` is one in memory. A pod made with no `title` has `pod.titled` false and
is named for its folder; `await pod.retitle(name)` titles it, in its manifest and
its `pod.json`, for every later open, and changes no kept answer. `subject` is whom the records are about, `owner`
the same IRI, under which the person acts in the pod, `address` a random base its names are made from: no identity
is registered under either.
A pod's store is kept beside it, never in it: in `.answers/<name>/` beside its folder. Removing a pod's folder,
remove its `.answers/<name>` too.

To seal a pod, give `openPod` a `secret`: a new pod is made encrypted under it,
and an encrypted pod opens only with it. Make one with `sixWords()` (six words
the person writes down), and pass what they type back as it is: `openPod` also
tries it as `typedWords(text)` cleans it. A wrong secret, or a secret for a
pod that is not sealed, throws `Unopened`. `await checkSecret(folder, secret)`
answers `true` or `false` without opening the pod or writing anything.

When a sealed pod is refused as `changed outside the runtime`, the error's `harmed` lists every harmed file, each with its
`path`, its `kind` and `why` it is harmed, so the person knows what to restore. `await checkPod(folder, { secret })`, or
`{ key }`, gives the same list at any time and writes nothing. It reads the whole pod, so let the person start it: it
finds a changed file while the pod still opens, when a good copy may still exist. A whole pod gives `[]`. In a folder that
is still syncing, files that have not arrived yet are listed as `missing`: let it finish, then check again before telling
the person that anything is lost.

When `harmed` is one file of the kind `mark` that is `missing`, every record there is can be read, and only the file that
shows whether the newest changes were taken away is gone. Tell the person that the newest changes may be missing, and to
let a synced folder finish syncing first. If they choose to go on, open with `acceptMissingMark: true`: the mark is
written again once the pod is open, and `pod.newestMayBeMissing` is true, for this opening alone; an opening that fails
leaves the mark missing, so the next one is refused again. `pod.newerFilesFound` is then true when the pod also holds
sealed files that nothing in it names, which suggests that newer changes were there. Never give the option unasked.

An app that keeps a key of its own, not words a person types, gives `openPod`
a `key` in place of the secret: 32 random bytes in a `Uint8Array`, made once
with `newPodKey()` and kept where the app keeps
its secrets. A pod sealed under a key opens without the Argon2id stretch that
words pay on every opening, and opens with that key alone.
A string, or bytes that are not 32 or read as text, throws a `TypeError`:
words or a passphrase are always the `secret`.

A sealed pod can open more than one way: six words on paper beside an app's key, say. Each is an unlock method, and
changing one writes the pod's header alone, whatever the pod's size. `opening` is what opens the pod now, `{ secret }` or
`{ key }`, and so is what is added. Words are kept in one form, so they open however they are typed.

- `await unlockMethods(folder)` lists them, each with its `id`, kind, label and time, asking for no secret. A method of a
  kind this runtime does not know has no `id`, cannot be changed, and is kept as JSON values, not byte for byte.
- `await addUnlockMethod(folder, opening, adding, { label })` adds one and gives it. The label is optional and in the
  clear, such as `keyring` or `passkey`: never a person's name.
- `await replaceUnlockMethod(folder, opening, id, replacement, { label })` is how a person's words are changed; with no
  label, it keeps the one there was.
- `await removeUnlockMethod(folder, opening, id)` takes one away, opened with one that stays, so the last is never removed.
  It gives `true`, or `false` when the pod holds no method of that `id`, as when the call is made again.
- `await clearUnlockMethodsLock(folder, opening)` clears the lock of a change that did not finish.

Close the pod first: one still open refuses its next write, saying to open it again, though it still closes. Neither a
replacement nor a removal shuts out an earlier copy of the pod, which still opens as it did. Two methods of one `id`, as a
header edited by hand can hold, can be neither replaced nor removed. These five are in Node alone.

What an app does around a change:

- Store the new secret before calling, and give up the old one only once the call returns.
- On any error, show the person its `code` and log its `diagnostics`: they hold no path, secret, label or part of the
  header. Do not log the error's `stack`, which names the app's own folders.
- On `change-in-progress`, offer to try again. If it persists, ask whether another app or device is changing the pod, and
  if none is, `clearUnlockMethodsLock`. The runtime clears by itself only the lock of a process it knows has ended, never
  one that is only old. The person clears what is left on a shared drive or in a synced copy, and on Linux what is left
  after a restart.
- On `unconfirmed`, or after a crash, make the same call again: a change that is in the pod already changes nothing.

The lock is a file beside the pod, `.answers/<name>/unlock-methods.lock`. It keeps apart the processes that see it at
once, on one computer or on a drive they share. A sync service copies files later, so on a synced folder change a pod's
methods from one computer at a time. A sealed pod copied to a disk with no hard links, as an exFAT or FAT32 stick is,
opens there, and can neither be written nor have its methods changed: `unsupported-disk`. None of these calls starts a program or opens a connection.

In a browser, `openPod(name, { from })` and the rest differ: see [In a browser](#in-a-browser). The reference tables an app shows, and how it sets its own, are under [The reference tables](#the-reference-tables).

## Bring in an export

On each export or downloaded file the person picks (a C-CDA file, a FHIR Bundle or NDJSON file, or a zip of them as a
portal hands it out, read as it is; a zip holding both C-CDA and FHIR files, or an Apple Health export's zip, is
refused, naming why), `look` reads its index
and writes nothing: one source per hospital server, or per document's custodian,
with its `name`, a FHIR source's `server`, the `system` a C-CDA's header says made it, `records` by kind (a C-CDA's
as the C-CDA adapter makes them), a C-CDA's entries per `sections` title, the times `received`, and
`holdsSubjectsRecords`. Asked with `{ unread: true }`, a file the import would not read is answered as
`{ file, unread }` in place of a refusal: `ends-partway` for one cut off before its end (a download that did not
finish), `read-by-no-importer` for one no importer reads. Asked with `{ patients: true }`,
each source also lists its `patients`, each with its `name` and `birthDate` as the import would write them and
`matches`, whether it is the subject (below). Ask the person
whether the export is theirs; `session.import` it only after a yes. On a no, call nothing: the pod keeps none of it.
An import is a write like the others: an app brings in with `session.import`, which leaves an audit record, done
or refused, naming the person, the app, the import and each document it kept, never a record. A refused import answers
`{ written: false, refused }`. A FHIR file names no source and no time it was received: pass what the app kept with
it as `sourceName` and `receivedAt`; its records are named by the server its `fullUrl`s name, as a pull's are. The pod has no `import` or `connect` of its own: both are the session's, and a pod API whose host gives no session
refuses a bring-in and a connect, saying the host gives no session, so nothing is written.

```js
async function bringIn(folder, { claim = true, ...options } = {}) {
  const sources = await pod.look(folder, { patients: true }).catch(async (error) => {
    if (!/^no importer .* reads |^\S+ cannot read /.test(error.message))
      throw error;
    await showPerson(
      "That is no health record export this app reads.",
    );
  });
  if (sources === undefined) return undefined;
  if (!(await askPerson("Are these records yours?", sources))) return undefined;
  // An import claims no profile. The yes above is for every patient the export names, so an About is filed for each
  // it names that nothing answers yet; the matcher runs once after them, not at the import.
  const filed = await session.import(folder, { ...options, match: false });
  if (filed.written === false) {
    await showPerson(`Not brought in: ${filed.refused}`);
    return filed;
  }
  if (claim)
    for (const item of await pod.store.review())
      if (
        item.kind === "profile-unanswered" &&
        filed.unclaimedProfiles.includes(item.about) &&
        item.answers !== undefined
      ) {
        const said = await session.write.judge({
          id: `urn:uuid:${crypto.randomUUID()}`,
          ...item.answers.isMe,
        });
        if (said.written === false)
          await showPerson(`Not claimed: ${said.refused ?? said.invalid.map(({ key, ref }) => `${key} ${ref}`).join(", ")}`);
      }
  if (options.match !== false && filed.activity) await pod.match(filed.activity);
  const { unclaimedProfiles, disclaimedProfiles, heldBackProfiles } = filed;
  if (filed.wrote.length === 0) await showPerson("Nothing new");
  await showPerson({ unclaimedProfiles, disclaimedProfiles, heldBackProfiles });
  return filed;
}

const twiceBroughtIn = pickExport();
await bringIn(twiceBroughtIn);
await bringIn(twiceBroughtIn);
await bringIn(pickExport());
```

A patient's `matches` holds it against the profiles counted as the subject's (the vocabulary's rule M2b): `same` when
one agrees in name (compared without case, accents or punctuation) and in date of birth, written to one precision;
`different` when the date of birth differs from that of every counted profile that gives one; `unknown` otherwise,
which is what a pod with no profile claimed yet answers, and what a name alone answers. Ask the person as before
whatever it says: on `same`, say the export looks like theirs; on `different`, say whose name it gives and ask before
anything else whether it is someone else's (see When an export holds someone else's records); on `unknown`, ask as
if nothing were known. It is a hint for the question, never a yes: `import` claims nothing because of it.
`holdsSubjectsRecords` means the pod holds the subject's records
from that server, or from a document that custodian wrote, not that this
export's are theirs; a second server is a source of its own, and so is a
hospital's custodian beside its server. `import` with `for: { id, subject }` names the person the files are for: a record whose patient the import does not hold is then theirs, as `judge`'s `importedFor` says below. `import` claims no profile: `bringIn` files the export with `match: false`, then a `judge` About for
each profile the import names that nothing answers yet and whose review item carries `answers` (the review lists no item for a related person), then runs the matcher once for both (call no `match`), and writes nothing of an
export already in. An import takes no `claimProfiles`, and no About can be filed before it: a profile is claimed after the import that names it, as the About is over a profile the pod holds.

`import` with `{ sourceSchema: true }` also checks each document against the schema its format publishes (HL7's JSON
Schema for FHIR R4, the CDA schema for C-CDA). What a document breaks is listed in the result's `schemaRulesBroken`,
each with its document, its file, the place and what the checker says; the import goes on. Left out, the check is not
made and costs nothing.

The three lists are of the profiles of the versions this import wrote:

- `unclaimedProfiles`: no counting About or NotAbout answers them.
- `disclaimedProfiles`: a counting NotAbout answers them. The person already said they are not theirs.
- `heldBackProfiles`: a person's About stands against a counting NotAbout.

Show the person all three. An export the pod already holds wrote no version, so a second `bringIn` of it lists
nothing and claims nothing. If a `bringIn` stopped before it claimed a profile, do not import again.
`pod.store.review()` lists each profile a record names that no one has answered (`profile-unanswered`, with how many
records name it), and each held back one (`profile-held-back`): claim from there, with the item's `answers`.

When `wrote` is empty, nothing new arrived: show "Nothing new".

## Connect to a hospital

The same calls run in Node and in a browser:

- `connect(row, registration, { signIn })` signs the person in to the hospital a
  directory row names, as a SMART patient launch, and gives a `Connection`;
- `session.connect(connectFiles(await serverReport(connection), name))` keeps what
  the server reports of itself, its `CapabilityStatement` and the SMART
  configuration the sign-in read, and the client id, as a version of the
  server's record: the pod's record of the connect, which leaves an audit record
  as every write on a session does;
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
const hospitalPod = await openPod("pods/hospital", {
  app: { name: "my-health-app", version: "1.0.0" },
});
const hospitalSession = await hospitalPod.session({
  requestingPerson: hospitalPod.subject,
});
const files = pullFiles(record, "cascade-north-1");
if (
  await askPerson("Are these records yours?", await hospitalPod.look(files))
) {
  const brought = await hospitalSession.import(files, { match: false });
  if (brought.written === false)
    await showPerson(`Not brought in: ${brought.refused}`);
  else {
    for (const profile of brought.unclaimedProfiles)
      await hospitalSession.write.judge({
        id: `urn:uuid:${crypto.randomUUID()}`,
        verdict: "about",
        subject: hospitalPod.refs.of(hospitalPod.subject),
        members: [hospitalPod.refs.of(profile)],
      });
    if (brought.activity) await hospitalPod.match(brought.activity);
  }
}
await hospitalPod.close();
```

`openBrowser(authorize)` is the app's: it sends the person to the hospital's
page and resolves with the URL the hospital redirected back to, the redirect
URI with its `code` and `state`. The hospital's page is under the app's
`/demo-hospitals/`, which the app's server answers with `demoHospitals`.

A script with no browser has no person to press Allow. A demo hospital's page is a form that posts `decision=allow` and
`patient=<the patient's id>` to the authorize address, and `answerSignIn` of `@the-cascade-protocol/sandbox/testing`
does it: `answerSignIn(fetch, authorize, patient)` fetches the page through the `fetch` that answers the demo hospitals
(here `demoHospitals`), posts the form, and resolves with the redirect's URL, so it is the `signIn` of a demo hospital:

```js
import { answerSignIn } from "@the-cascade-protocol/sandbox/testing";

const signInAsPatient = (authorize) =>
  answerSignIn(demoHospitals, authorize, "pt-1001");
```

Pass `signIn: signInAsPatient` to `connect` as above. `"cancel"` as a fourth argument answers the page as a person who
says no. A real hospital's page needs a person, so this is for demo hospitals and tests.

## Read

`pod.store` reads the pod. Each call answers at once, from the store as the last finished step left it. Await it all
the same: an app that reads another pod's store over a server waits for its answer.

An entry is what an app shows: one allergy, joining its records from every source. Show it first, from
`entries`. Its records go beneath, from `entry` and `record`. Search the entries, never the records: no entry shows
another person's records, or ones entered in error.

```js
const activeAllergies = (await pod.store.entries({ kind: "allergy", status: "active", fields: ["sources"] })).items;
await showPerson(activeAllergies);

/** The records an entry joins, its lead's first. */
async function recordsIn(entry) {
  if (entry === undefined) return [];
  const shown = await pod.store.entry(entry);
  return shown?.members.map(({ record }) => record) ?? [];
}

async function search(word) {
  const { items: entries } = await pod.store.entries({ q: word });
  if (entries.length === 0) await showPerson(`Nothing found for "${word}".`);
  return entries;
}
```

Show a long list a page at a time. Every list call (`entries`, `imports`, `activity`) answers `{ items, next }`: at most
`limit` items, 50 if not given and never more than 500, and `next` when there are more. Pass `next` back as `cursor`,
with the same filters and sort, for the page after it; a cursor given for another query is refused. `entries` also refuses a cursor read after the pod changed (an answer, an import, any write), with "cursor is stale": a reader starts again from the first page after any change, since a write can move a row across the page it left.

```js
const labs = await pod.store.entries({ kind: "lab-result", sort: "date", order: "desc" });
await showPerson(labs.items);
if (labs.next)
  await showPerson((await pod.store.entries({ kind: "lab-result", sort: "date", order: "desc", cursor: labs.next })).items);
```

### The store's calls

- `entries({ kind, status, notStatus, q, answered, entered, hasText, noneKnown, class, conditionStatus, test, sort, order, limit, cursor, fields, include })`: the entries, each a short row: its `ref`, its
  `name` and the one or two fields that make its kind useful (`status`, `criticality`, `severity` and `severityNotRanked` for an allergy, `status` for a
  condition, `status`, `takingAnswer` and `directionsDiffer` for a medication, `status` and `date` for a dispense, `date`, `flagWords`, `flaggedComponents` and `notKnown` for a lab
  result or an observation, `status` and `date` for an immunization and a procedure (it was given or done only where `status` is `completed`: `stopped`,
  `on-hold` and `in-progress` say that it was begun and not completed), `date` for a report, a note or a variant interpretation, `codes` for a
  variant). A row's `date` is what its record states of when: `dateBasis` comes with it for a medication, an
  immunization, a procedure and a note, saying which date it is, and a date is worded by it: `use-start` when use
  started, `use-time` a time the statement is about (which may be one to come), `written-date` the day it was written,
  `indexed-date` the day a note's source filed it (show it as "indexed", never as written) and `planned-time` the day
  the thing is planned for (show it as "planned for", never as done or given). `fields` adds
  more to each row, each under the word it is asked by: `id`, `kind`, `status`, `criticality`, `severity`, `severityNotRanked`, `directionsDiffer`, `disagreements`, `date`, `abatement`,
  `sources` (how many records it joins), `codes` and `takingAnswer` (a person's answer to "are you taking this?",
  `{ answer, saidBy, at, judgment }`, the newest of those that stand over any of the entry's records, and left out when
  none does; `at` is when they said it, left out when it was put in as said on a day no one knows; `status` stays what the sources say); for a result `value`, `unit` and `flag` (the
  interpretation codes of the members that state that value, and of a member that states none each that does not mean normal, joined: one code as a string, several as a list, sorted); for a lab result its row range, `rangeLow`, `rangeLowUnit`, `rangeHigh`, `rangeHighUnit` and
  `rangeText`, as `labResults` gives them (each bound as written, a unit as written else its UCUM one, the range's text as the source wrote it, a field the range
  does not state left out): the one range its lead's current version states that is normal for everyone (no type, or a normal type, and no population and no age; rule C6c),
  when it states exactly one, and else none of those and `rangeCount`, how many ranges it states (a lone range typed H, or one for a
  population or an age, has no row range and a count of one); the page that lists them all is `include: members`'s `ranges`. Its `test`, the key of the test it is of (below); for a report `results`, the ids of the entries of the result records it links (left out
  when it links none), read in one query for the page (with `include: results`, a result or a report that says no, one stated absent for example, keeps its value and has `negative: true` and its `status` beside it: never show it as a result the person has); for a medication `ingredientName` (its product's RxNorm
  ingredient by name, each as the RxNorm names table writes it (lower case), as the current product ingredients tables map the lead's RxNorm codes, `RO_0002248`, and the
  current names tables name it: a salt form gives its base, "hydroxyzine" for a hydroxyzine pamoate capsule; two
  ingredients a list of their names; a combination that RxNorm maps to one concept naming its ingredients together,
  that concept's name, "amlodipine / benazepril"; left out when the lead states no RxNorm code, no current table maps
  it, or a table names none of an ingredient, so nothing is guessed; as many queries for a page as for one row, and given by
  `entry(ref)` without asking); or the name of any term its lead's current version states, such as `onsetDate`, a
  single value as it is and several as a list. A field an entry does not have is left out of its row. `kind` is a word: `allergy`,
  `condition`, `medication`, `lab-result`, `observation`, `immunization`, `procedure`, `variant`,
  `variant-interpretation`, `report`, `note`, `dispense`, `specimen`, `family-history`, `encounter`, `practitioner`. Left out, every kind.
  Any row's `disagreements` lists what its records disagree on, and is there, asked for or not, only
  when there is something (a row of `medicationHistory` has it too): `do-not-take` (one record says do not take: a source asks that the medicine not be taken, in this entry or in
  another with the same RxNorm code or NDC or that asks it of an ingredient of this one, and another record does not) and `says-no` (one record says it was ruled out, not
  observed or not done, or that none is known, and another does not; the status may be either's). Three more are of a medication whose
  records do not settle whether it is taken, so it stays among what the person takes until they answer: `one-stopped` (one record says it
  is taken or prescribed now, and another, at times in an entry of its own with the same RxNorm code or NDC, says it was stopped or put on hold and is not known to have been over before the first began), `one-not-taken` (a
  list, mostly in an entry of its own, says it is not taken, which is no order stopped) and `no-stop-date`
  (its source gave a start, no stop and no status: its `status` is `unknown`, and no source said `active`, so never word it as active). `status-not-known` is of one whose source gave the day its use ends, or a month or a year, and no status that says whether
  it is taken: it is among what the person takes from the day the use starts up to and on that day, by the day where the person is, and leaves the list by itself when the day is past, with this word and with `one-stopped` and `one-not-taken`, so
  read the list again on a new day. Its `status` stays what it is, `unknown`, or another record's `stopped`, and the word alone asks nothing. One is of an allergy or a condition:
  `still-active` (one record says it is active and another that it is over, `resolved` or `inactive`, or of a condition `remission`, and no later date of the sources' own
  settles which stands; its `status` may read either, so never say that the person no longer has it). Such a condition is in the `conditionStatus` `current` and not in `past`, and nothing is asked of it: it is in no `review()`. It has the word too where the other record gives no status, as a visit's diagnosis, and a day that would tell the two apart is missing. Two episodes
  whose dates tell them apart have no such word, and read as the later one says, with no status where it gives none, nor has a condition that the source which said it is active has since said itself is over.
  What the person entered as active is such a record too, of an allergy as of a condition: a clinic's later `resolved` leaves it listed, with the word, and where theirs alone says it nothing is asked. A condition they entered as `resolved` is over with no word while the pod held the records that say it is active; one that comes in later brings it back to `current`, with the word, and entering it again with `enter` takes the word away.
  Five are of a result, whose row shows one record's value, the flags of the records that give that value, and, of a record that gives none, each flag that does not mean normal:
  `different-result-values` (another record gives another value), `different-result-units` (another gives it in another unit),
  `critical-value-not-shown` (a record gives a value that is not the one shown, and its source flags it critical: HL7's `AA`, `HH`
  or `LL`, also where that record says the test was cancelled; say so on the row itself, where no one has to open the record), `flag-not-shown` (another flags a value that cannot be compared with the
  one shown, or the row shows no value, or another gives no value and a flag such as `POS`) and `flag-words-not-shown` (another gives another value, or
  none, and its source wrote words for its flag; nothing says what they mean, and each member's `interpretationTexts` has them).
  A laboratory may write a flag in words with no code. The row, a report's included result, `labResults` and `entry(ref)` then have `flagWords`, a list, asked for or
  not. **Show them as the laboratory's own words**: `7.1, the laboratory wrote "Critical high"`. They are never read as a code, so `flag` and `flagMeaning` say nothing of
  them. Words that only repeat the code beside them, or its name, are left out.
  A trend says the same as the row: each of `labResults`, and each point of `labSeriesIn`, has the row's `flag`, `flagWords` and `disagreements`, and `before`, `after` and
  `left` of a lab change have `flags`, `flagWords` and `disagreements`, each once over their results. **Mark the point on the chart**: a 4.1 beside which another record gives 7.1 is no quiet 4.1.
  A result of several parts, such as a blood pressure, has its flags on the parts. Its row, a report's included result and `entry(ref)` then have
  `flaggedComponents`, asked for or not: each part that its source flagged other than normal, `{ name, codes, codesInOtherSystem, value, unit, flag, flagMeaning }`,
  each left out when there is none but `flag`. **Show it on the row, with the part it is of**: a 210 over 80 reads "systolic 210: critical high".
  It is never a flag of the whole, and `flag` never holds it. `labResults` has it too, and so has the point of `labSeriesIn` the result is drawn at; one whose whole has
  no number, as a blood pressure, has no point, and its flagged parts are in `left.flaggedComponents`, each with the `date` and `entry` of its result.
  **A result flagged critical (HL7's `AA`, `HH` or `LL`) after a medicine's day is always among the lab changes** of `findChanges` and `changesIn`, whatever the averages are and
  whether or not there is anything to compare it with. The change then has `critical`, `{ count, results, findingsLeftOut }`: each such result with its `date`, its `entry`, and its `value`,
  `unit` and `flag`, or the `flaggedComponents` that are critical; one with `disagreements` `critical-value-not-shown` is another record's value, which the entry's `members` give. One of the medicine's own
  day is there too, unless the times of both say it came first. One with `mayBeBefore` may be from before the medicine, since it is of the same day or a date is missing or has no day: **say so**.
  A medicine with only a month or a year is there for its critical results alone: its `medication.date` is then that month or year, and `left.noMedicationDay` counts the results not compared. **Show them first.** Where the averages say nothing the `direction` is `no clear change`, or `not enough results`: an app that hides those must still
  show a change that has `critical`. The list may be longer than `limit`, since a critical result is never cut; `findingsLeftOut` counts the changes of the same test that were, whose critical results those given name.
  A test with no LOINC or SNOMED CT code is there for its critical results alone, with an empty `test.code`. Words with no code bring nothing into the list.
  A result with no value whose laboratory said why has `notKnown` in the same places, asked for or not: `[{ property, reasons, words, labels, component }]`,
  the `words` as the laboratory wrote them, and `labels`, what HL7 calls the codes in `reasons`. **Show the words where the number would be**, and
  the labels where there are none: "Sample spoiled, please repeat", not an empty row. `component` names the part that has none, such as
  a blood pressure's diastolic; without it the reason is the whole's alone, and its parts may still have numbers, as of a 120 over 80 whose whole is "Not Applicable":
  **show those numbers beside the reason**, from the `components` of each of its `members` (`include: ["members"]`). "trace" and "positive infinity" or "negative infinity" are what
  the laboratory found: show them as the result, never as a missing one. `reasons` is empty for a reason in words alone, here and in every
  `notKnown`. A row that shows another record's number has no reason beside it. `entry(ref).members` have each record's own, and so do their `components`.
  `include: ["members"]` and `entry(ref).members` give each record's own value and flag. A report's included
  `results` carry the words too.
  One is of a vaccine, a procedure or a visit: `same-number-plan` (its source says it was done or begun and gave the same number to a plan too,
  that one is planned or is not to be done, so it keeps its own status and day, and another may be still to come. Say that it was done only where
  its `status` is `completed`, or a visit's `finished`. No read gives the
  plan's own day: it is in the source document, one of the `documents` of the plan's revision in `record(ref, { history: true })`). **Show the word beside the status wherever you show the status**: a medicine that reads `active` with
  `do-not-take` beside it is never shown as simply active. It says what a record states, never which record is right, so neither do you.
  Show a word you do not know as written. `review()` lists the same words as kinds, but `same-number-plan`, which asks nothing, and those of a result (it lists two results that differ under a kind of its own), with the records on both sides, until the person has
  seen it: `judge({ id, verdict: "acknowledged", warning: "do-not-take", members })`, its `members` the records the item names, all of them.
  It leaves the review, stays on the row, and is listed again when one of those records changes or another says it too. `one-stopped`, `one-not-taken` and `no-stop-date` ask "are you taking this?", so a `taking`,
  a `stoppedTaking` or a `notSureIfTaking` answers them, and no `acknowledged`. `one-stopped` and `one-not-taken` are one item for each medication (one with both
  words has the first alone, which names the records of both), and where a list says it is not taken, or a record of another entry that it was stopped, that covers each entry of the medication that the list or the record
  stands beside. The question is whether the person takes the medicine: an answer over all the records it names settles it, and so does one over the records of any one of
  those entries, as on the row you show: every one of them then leaves the review, and after a `stoppedTaking` the list of what is taken, until a source says something new. Only the entry whose records the answer names has a `takingAnswer`. `no-stop-date` is one item for each source's whole list, so that one question covers it ("This list gives
  no stop date for 14 medicines. Which do you still take?"): it is `about` the source (the organization that keeps the document, else its server's
  address, else the document, or the entry of a medicine the person entered), and `names` the records not answered yet. Group those by their entry
  (`record(ref).entry`) and write **one `judge` for each medicine**, over that entry's records, whether the person answers one at a time
  or all at once; the item names those left, and goes with the last. The same hospital's next document asks nothing again while it says
  exactly the same of a medicine, under its id or a new one, with a date or without, and whichever entry the answer named; anything else it says (another strength, dose, refill or note, or a stop and then the same again) is asked about. A medicine with either word leaves what `status: "active"` lists once the person's newest answer is `stoppedTaking`, and
  comes back when a source says something new; one that is plainly `active` stays, with the answer beside it.
  `still-active` asks "do you still have this allergy?", one item for each allergy: a `stillPresent`, a `noLongerPresent` or a
  `notSureIfPresent` over all the records it names answers it, and no `acknowledged`. The allergy stays in what `status: "active"`
  lists and counts, whatever its `status` reads, until the person's newest answer is `noLongerPresent`, and comes back when a source
  says something new. In
  `include: ["members"]` and `entry(ref).members`, `negative` is `true` on each record that says no.
  A medication's `directionsDiffer` is `true` when its records do not all say to take the same amount at the same times: one
  tablet a day on one and two on another. Its row shows one record's directions, so when the flag is there say that there are
  others, never the one dose as the only one, and open `entry(ref)` to show each member's `dosages` with where it came from.
  It does not say which is right, or that either is wrong: one tablet in the morning and one at noon differ and may both be
  meant. It is left out, never `false`, when they do not differ. The records compared are the active ones (prescriptions, lists of what the
  person takes and what the person entered) and the first record when its own status says neither that it is active nor
  that it is over; the same directions in other words are not a difference where both give the amount and the timing as numbers and codes.
  Of a medicine's prescriptions, the active one written last comes first and gives the row its `status` and `date`, but for one the person
  entered or placed after it with a `before`; a list of what the person takes is no prescription, so an older one can still come first.
  A medicine or a dispense its source marked entered in error is still a member, listed last, and gives the row none of its
  name, status or dates while another member is not in error.
  An allergy's `abatement`, asked in `fields`, is when its source says it resolved. An allergy whose source states that date, and no status or `active` (a concern's `active` is about the concern), has `status` `resolved`: show "resolved" with the date and never show it as going on. A date later than the time its source recorded or said it does not say it has resolved: the status stays as stated, and the date is shown. `date unknown` means the source says it resolved and does not know when (a C-CDA null flavor `UNK`; no other reason for a missing end says so): its `status` is then `resolved`, so show "resolved, date unknown". A status of `refuted`, `stated-absent` or `inactive` stays as it is. An allergy one document states both as `active` with no end and as ended is `active`. A resolved allergy stays listed: its source did not say the person may still react. An immunization row says `subpotent: true` when a record of it says the dose was subpotent, and has no `subpotent` otherwise.
  A lab result or an observation says whether a laboratory made it, `laboratory`, on its row and on each of its members, as
  `{ answer, table }`: `stated` (its source says so), `no` (its source gives it another code of HL7's observation-category
  system, a vital sign for example), and otherwise, a hospital's own category included, by the LOINC class of its test in
  the pod's table, the version `table` names: `by-table` (a laboratory's), `no` with the `table` (another class) or
  `unknown` (the pod has no table of LOINC classes, or the table has no class for the test). `unknown` is not no: say "not known to be a
  lab result", never "not a lab result". An entry takes the first answer its members give, in the order `stated`, `by-table`,
  `unknown`, `no`. `kind: "lab-result"` lists every entry whose answer is not `no`, however its records are stored, and
  `kind: "observation"` those answered `no` or `unknown`: an `unknown` one is in both, and once in a list of both kinds, so
  never add the two counts up. A pod that imported a C-CDA with a runtime that gave no `laboratory` holds its
  results as lab results, and they stay `stated` unless a later document gives them another of HL7's categories: import the
  documents into a new pod for these answers. The answer is worked out from the table the pod holds now and written on no record, so a new
  table version can change it. `status` keeps the entries with that
  status. `active` asks for what is taken now, so it also keeps a medication that reads `unknown` with `no-stop-date` or `status-not-known`; `unknown` keeps that
  one too, so never add the two up. It leaves out one with `no-stop-date`, `one-stopped`, `one-not-taken` or `status-not-known` that the person's newest answer says they stopped taking, but for the days on which a course that a source gave since may still run: on those it is listed and, where it asked before, asked about again. `active` also keeps an allergy with `still-active` that reads `resolved` or `inactive`, which its own status keeps too, until the person's newest answer is `noLongerPresent`, and a condition with `still-active` whatever its `status`, while it has the word. `q` keeps those whose name holds it, in any case. `answered` (`true` or `false`, for `kind: "medication"`, the kind whose rows carry `takingAnswer`) keeps the entries a person's answer to "are you taking this?" stands over, or those none stands over: read from a column of the entry, not worked out per row, so a page of 50 costs the same as without it; any other kind, none, or a word that is not `true` or `false` is refused. `status` may be a list of statuses, with `null` for an entry that states none (`["active", null]`), and `notStatus` keeps the entries that are none of the statuses it names, one that states none being kept unless `null` is named (`["ruled out", "refuted", "stated-absent", "entered-in-error"]`). `entered` (`true` or `false`) keeps the entries every record of which a person's entry session wrote (an entry session with a person among its authors or enterers: one a model filed in its own name, with no person, is not), which is what a family entered by hand, or those that hold a record from anywhere else. `hasText` (`kind: "report"` or `"note"`) keeps those whose lead states some text, a text of spaces alone being none. `noneKnown` (`kind: "allergy"`) keeps the allergies whose lead's current version states none were known by its code (`cascade:noneKnownCode`) and says no in no other way, or the others: one that states the code and is refuted or entered in error is among the others, not the none known, and so is one joined to a record of an allergy, which is that allergy, with `says-no` in its `disagreements`. Such a row's `name` is `null` where its version names nothing, as an entered one does, so word it from the filter; a name never says it ("No known allergies" typed as a name is an allergen's name). Each entry row says `negative: true` when no member's current version is positive (each states a negative statement of the vocabulary's cascade:NegativeStatements, such as refuted, stated absent, not done or none known, or is a medication proposal only), and has no `negative` otherwise: `counts` counts no negative entry unless a filter names it: under a `status` it counts those `entries` lists under that status, so `counts({ status: "unknown" })` includes the negative medications that read `unknown`, and `counts({ status: "do-not-take" })` counts only negative ones. `entries` under a `status` or `conditionStatus` lists one only when a status property of its records says no, or it is a medication (whose `active` is never a negative one's: a `do-not-take`, or `unknown` once that was withdrawn, and a proposal as `unknown`), and the filter names its status (`notStatus` alone lists none); with no `status`, or `status: "all"`, every entry is listed, a negative one with `negative: true`, so a screen that lists with no status shows the negative ones apart. A `counts` split `by` `noneKnown` keeps a negative entry only under `true`, and one `by` `conditionStatus` only in the group its own negative status falls under. An entry whose status is `stated-absent` is one whose source says the thing it names is absent: show it as absent, never as present, and never as a mistake that was taken back. `notSupplement` (`kind: "medication"`) keeps the medications whose lead version does not say it is a supplement (`cascade:supplement`, which an `enter` of a medication may state as `supplement: true`), or, as `false`, the supplements; a medication row says `supplement: true` when its lead does, and has no `supplement` otherwise. `class` (one kind, `"report"`, `"note"` or `"lab-result"`, and one word or a list) keeps the entries of a class, which the LOINC codes the entry's records state decide, and a lab result's value, never a name: a report is an `ecg`, else `imaging`, else `pathology` (a report whose category is `SP`, `PAT` or `CP` of HL7's table 0074 or LOINC `LP7839-6`, whatever its code; a pathology panel or study, a surgical pathology study, bone marrow, a genetic analysis by its code; or, with none of those, a report that names a result that is a pathology report's section), else `other`, so a report named "ECG 12 lead" with no code is `other`; a note is an `ecg` or `imaging` (by a report's codes), else a `questionnaire` (the form of a PHQ-9, a PHQ-9 for teens, a PHQ-2 or a GAD-7), or `other`; a lab result is an `ecg` (an ECG measurement's own code, or one an ECG report names), else a `pathology-section` (a pathology report's section's code: a surgical report's final diagnosis, comments, site of origin, relevant history, gross and microscopic observations, addendum and supplemental reports, or a cervical cytology report's result, adequacy, comment and general category, whatever its value; or any result, whatever its code, that a report of a pathology category names, unless that report says no), else a `questionnaire` (a screen's total: PHQ-A, PHQ-9, PHQ-2 or GAD-7, with a whole number for its value), else a `question` (49541-6), else `text` (a value that does not start as a number and runs over a line or 40 characters), else `other`. The lists are the runtime's until the vocabulary holds the terms (cascade-vocabulary#753). `conditionStatus` (`kind: "condition"` alone; `current`, `past`, `says-no` or `unstated`, or a list) keeps the conditions in a group of the vocabulary's cascade:ConditionStatusGroups, read from its terms: `current` takes active, recurrence and relapse, `past` inactive, remission and resolved, `says-no` refuted, stated absent and entered in error, by the entry's `status`; `unstated` (the group whose cascade:takesTheRest is true) takes the rest: a condition that states no status, or one no other group takes, such as unknown. Each condition entry is in exactly one group. `fields: ["flagMeaning"]` (and a `results` include's) gives a lab result what its flags mean, beside `flag`: the group of HL7's hierarchy, `normal`, `abnormal`, `low`, `high`, `critical-abnormal`, `critical-low` or `critical-high` (cascade:ResultFlagMeanings, read from the vocabulary's terms), one word, or a list in order of the words when two that are not one under the other are left; left out when no flag falls under a group. `fields: ["class"]` gives each report, note and lab result the same word as `class` on its row, and nothing to a kind that has no class. `entered`, `hasText`, `noneKnown`, `notSupplement` and a class are each read from a column of the entry; a lab result's `ecg` through a report, and a report's `pathology` through a result that is a pathology report's section, are no column but a lookup, by an index, of the reports that name a result's records or the results a report names, made for each entry the page reads. `test` (`kind: "lab-result"` alone, a non-empty text) keeps the lab results of one test: those whose row's `test` is that text, exactly, the vocabulary's rule C10 (runtime/currency.feature): read from the lead's current version, its LOINC code, bare (`2093-3`), the least by string order if it states several; else `<system>|<code>` of the least of its other codes (a SNOMED CT code as `http://snomed.info/sct|<code>`, a `testCodeInOtherSystem` as its datatype and its text); else `name:` and its name made plain (NFC, lower-cased, trimmed, each run of spaces made one, trailing spaces and punctuation taken off); a result with none of these has no `test` and no filter finds it. Two LOINC codes are two tests. A lab result's history is one ask, `{ kind: "lab-result", test, sort: "date" }`, read from an index of the kind, the key and the date, so it costs its own results and no other. A page is read from the sort's index, and stops at the 50th entry that meets every filter: with a filter most entries of the kind meet, it costs what a page costs without one, and with a filter few meet it reads on through the kind's entries to find 50, all of them when fewer than 50 meet it, never more than the kind has and never in a sort of its own; `counts` reads each kind's entries once. A filter asked of a kind that does not carry it, or a word it does not take, is refused, naming what it takes. `kind` may be a list of kinds, each once, listed as one list, with one order and one cursor; a filter a kind of the list does not carry is refused, and `class` takes one kind. `sort` is `name`, `date`, `unanswered` (for `kind: "medication"`: 1 for an entry no answer to "are you taking this?" stands over, 0 for one an answer does) or `records` (how many records the entry holds, the same number as its `sources`, so `sort: "records", order: "desc"` lists the entry that joins the most records first; read from a column of the entry), or a list of them, each once, the first deciding; `order` is `asc` or `desc`, one for every key, so `sort: ["unanswered", "date"], order: "desc"` lists the medications nobody has answered for first, the newest first within each. Every order is total: ties are broken by whichever of name and date the sort did not name (a missing date or name first), then by the entry's id, each the same way round as `order`, so the same pod pages the same in every store, and a cursor holds only for the sort and the kinds it came from; any
  other word, an unknown kind, a limit that is no whole number above 0, or a `fields` that is no list of words
  (`value`, `onsetDate`) is refused. `include` joins more to each row, a fixed list of names, each read in one query
  for the whole page and never one per row: `lead` (`{ record, statements }`, the lead's record and each statement of its
  current version, as `{ predicate, value, literal }`), `members` (each record of the entry, as `entry(ref)` gives them,
  in order: the lead, then the one that would lead the rest without it, and so on, so a member whose document is newer but which its source changed earlier comes later, and its own `fields`, each `{ field, value }` with `valueLabel` where it has one, and `part` (the local names of the links to the node, each after a slash: `structuredDosage/dosageDoseQuantity` for a dose quantity under a dosage) and `node` (the IRI of the deepest node) for a value on a node the version links to, so two dosages' frequencies are two `node`s; a link to a node nested under another is no value, the nested node's own are, for a variant interpretation member its `issued`, the day the report was issued, and its `effective`, the day its results are about, each left out when not stated and neither ever standing for the other; and for a medication or a dispense member its `dosages`: each structured dosage its version states. Where every one states a `sequence` they come by it; else, where every one states a `boundsStart`, by that; else in no order the source gave. Those in no order (all of them, where neither holds; else two with the same `sequence` or `boundsStart`, or with starts where one contains the other, such as `2026` and `2026-03-02`) are never to be shown as steps, one after another. Each is `{ sequence, text, asNeeded, asNeededReasonCodes, asNeededReasonText, dose, doseLow, doseHigh, rate, rateNumerator, rateDenominator, rateLow, rateHigh, maxPerPeriodNumerator, maxPerPeriodDenominator, maxPerAdministration, maxPerLifetime, doseRateTypeCodes, timingCodes, timingCodeText, frequency, frequencyMax, period, periodMax, periodUnit, whens, offset, timesOfDay, daysOfWeek, count, countMax, duration, durationMax, durationUnit, events, boundsStart, boundsEnd, boundsDuration, boundsLow, boundsHigh, routeCodes, siteText, siteCodes, methodText, methodCodes, additionalInstructionTexts, additionalInstructionCodes, patientInstructionText }`: a number as written; a quantity (`dose` to `maxPerLifetime`, and `boundsDuration` to `boundsHigh`) with its UCUM unit, its unit text and, where it can carry one, its comparator under its key then `Unit`, `UnitText` and `Comparator` (`doseUnit`, `doseUnitText`, `doseComparator` such as `<=`); codes as IRIs, and those in a system with no IRI form as `{ system, code }` under the key then `InOtherSystem` (`routeCodesInOtherSystem`). `doseLow` and `doseHigh` are both ends of a range, never to be averaged; `frequency` times in each `period` of `periodUnit`; any `asNeededReason*` key (`asNeededReasonCodes`, `asNeededReasonCodesInOtherSystem`, `asNeededReasonText`) means the dose is as needed, and no `asNeeded` is written for it; with no such key `asNeeded` is as stated, so left out means not stated, never "no"; `boundsStart`, `boundsEnd` and `events` may be in the source's own characters, where it wrote a time short of the second, so not always `YYYY-MM-DD`: a C-CDA time reads in CDA form (`202603020900`, with an offset `202603020900-0500`); `boundsEnd` is the planned end, "planned through" that day, never a stop date; a maximum in another unit than the dose is shown as written. Each key is left out when the dosage does not state it, and no `dosages` for a member with none; with `fields`, `dosages` is there only when `structuredDosage` is asked; for a medication member its `exposure`, `{ start, startBasis, end, endBasis, ongoing }`, the span the dates and supply of its own current version cover (`medicationExposureStart`, `medicationExposureEnd`, `medicationExposureOngoing`), never a claim that it was taken: show it as that span, never as "taken" or "stopped". Its first day is the stated start of use, else a time the statement is about, else the dosage's planned start, else the day the prescription was written, never a dispensing window; its last day is the stated end of use, else the last day the first fill (its `initialFillDuration` where stated, else one supply: its quantity is not read) and each repeat cover, else the dosage's planned end. `startBasis` (`use-start`, `use-time`, `planned-start`, `written-date`) and `endBasis` (`use-end`, `supply-end`, `planned-end`, there exactly when `end` is) say which, and a date is worded by its basis: a `use-start` "started", a `use-time` "a time the statement is about" (which may be one to come, so never "taken" or "started"), a `planned-start` "planned from", a `written-date` start "estimated from the written date", a `use-end` "use ended", a `supply-end` "supply through" and a `planned-end` "planned through", never "stopped"; `ongoing: true` when it has no end and its own lifecycle is active; each day `YYYY-MM-DD`; `end` and `ongoing` are left out when not known, and `exposure` itself when the start is not known and for a negative member, a proposal or a medication not taken (`not-taken`); with `fields`, only when one of the three terms is asked; for a medication, dispense, immunization or procedure member its `statusReason`, `{ texts, codes, codesInOtherSystem }`, the reason its version states for its status; for a dispense member its `dispenseType`, `{ text, codes, codesInOtherSystem }`, and its `performer`, the full name of the organization record that performed it; each left out when not stated, and with `fields` only when a term of it is asked (`statusReasonText`, `statusReasonCode`, `dispenseTypeText`, `dispenseTypeCode`, `http://www.w3.org/ns/prov#wasAttributedTo`); for a lab result or an observation member its `ranges`, one for each reference range its version states (`cascade:referenceRange`), whatever its type, in the order of the nodes' names, as `{ node, row, text, low, lowUnit, high, highUnit, typeCodes, typeCodesInOtherSystem, typeText, appliesToCodes, appliesToCodesInOtherSystem, appliesToTexts, ageLow, ageLowUnit, ageHigh, ageHighUnit }` (a bound or an age as written, its unit as written else UCUM, the codes as IRIs, and a code in a system with no IRI form as `{ system, code }`; `row` is `true` of the one range that is the entry's row range and is left out of the others; every other key is left out when the range states none, and no `ranges` for a member with none; the runtime never picks a range for the person); with `fields`, `ranges` is there only when `referenceRange` is asked; for a lab result or an observation member its `components`, one for each component its version states (`cascade:component`), in the order of the nodes' names, as `{ node, name, codes, codesInOtherSystem, value, unit, valueCodes, flag, ranges, pairedDiastolic }` (the value and unit as a row's are, `valueCodes` the IRIs of a coded value's answer, `flag` one interpretation code or a list of them, `ranges` the component's own, none of them a row range, and `pairedDiastolic` on a systolic component (LOINC 8480-6) the full name of the diastolic component (8462-4) shown beside it: only when its version holds exactly one of each, rule C6d); every key is left out when the component states none, and no `components` for a member with none; with `fields`, `components` is there only when `component` is asked; for a lab result or an observation member, and each of its `components`, a value of a kind that is no quantity or text: `valueBoolean` (`true` or `false`), `valueDateTime` and `valueTimeOfDay` (as stated), `valuePeriod` (`{ start, end }`, a value and never the time of the result) and `sampledData` (`{ node, origin, originUnit, originUnitText, intervalMilliseconds, factor, lowerLimit, upperLimit, dimensions, values }`: call it "a sampled series" and `intervalMilliseconds` the time between its samples, never its period, and draw no trace from it; `traceNotSent: true` in place of `values` when its source did not send the samples: say "the trace was not sent"), and `interpretationTexts`, the words its source gave its flags (a row's `value` is `true` or `false` for a boolean, a date-time or a time of day as stated, and is left out for a period and a sampled series); for a lab result or an observation member its `method` and its `bodySite`, and for a specimen its `specimenType`, each `{ text, codes, codesInOtherSystem }`, and a specimen's `specimenCollected`; `specimens`, the specimens a member's version names, each `{ record, ref, type, collected, status, negative }`, `ref` and what follows it left out where the pod holds no such record, and for a result that names none those of the reports that name it, each with that `report`: say it is the report's; `basedOn`, the orders a member answers, each `{ record, ref }`; for a report member its `media`, its key images, each `{ node, comment, link }`; each left out when not stated, and with `fields` only when a term of it is asked; for a lab result or an observation member that names members by `obo:RO_0002351`, a panel, its `members`, one for each record it names, in the order of their names, as `{ record, ref, pairedDiastolic }` (the record's full name and short reference, `ref` left out where the pod holds no such record; `pairedDiastolic` the diastolic record shown beside a systolic one, only when the panel holds exactly one of each, or when it holds more and they are the only systolic and diastolic with the same time, written to the same precision, and the record is in no other panel); each member is an entry of its own, so a panel's row shows no value of its own unless its source gave one; with `fields`, `members` is there only when `http://purl.obolibrary.org/obo/RO_0002351` is asked; for an allergy member its `reactions`, one for each reaction node its version links to (`cascade:reaction`), in the order of the nodes' names, as `{ node, manifestationTexts, manifestationCodes, manifestationCodesInOtherSystem, severity, severityCode, onset, description, notes, substance, exposureRoute, abatement }` (`substance` and `exposureRoute` each `{ text, codes, codesInOtherSystem }`, and `abatement` when the reaction ended, or `date unknown`), each key left out when the reaction states none, each reaction holding only what it states itself (no reaction is given another's severity, nor the allergy's), and `severityStatedForAllergy` and `severityCodeStatedForAllergy`, the severity the source stated of the allergy itself and its code (a code with no word beside it is a severity not ranked); with `fields`, these are there only when `reaction`, `severityStatedForAllergy` or `severityCodeStatedForAllergy` is asked),
  A medication's `status` is its class by rule L1: `active`, `do-not-take` (its source asks that it not be taken: show it as a warning, never among what the person takes; where the source's own status is unknown or not stated, it does not say that the request still stands; one on hold, in draft, completed, stopped or cancelled does not, and is `unknown`: its source withdrew what it asked, and says nothing of whether the medicine was taken), `stopped`, `not-taken` (not taken, with no claim that taking it ever began: show it as not taken, never as "never taken" or stopped), `paused`, `unknown` or `entered-in-error`; a prescription's `completed` and `expired` are `unknown`, since the medicine may still be taken, a proposal is `unknown`, stopped or not, a suggestion being no evidence either way, and a list's `completed` is `stopped`. Where a version states `statusChangedTime`, show the status "as of" that date; never work one out, and never read a dosage's bounds end as a stop date: it is "planned through" that day.
  A member also says the rest of what its record states, each in the source's words with its code beside it and left out when not stated. A thing said once is `{ text, codes, codesInOtherSystem }`; things said several times are pooled as `{ texts, codes, codesInOtherSystem }`, and which code goes with which words is not kept; a record named is `{ record, ref }`, `ref` left out where the pod holds no such record. A record of any kind has `identifiers`, each `{ system, value }` (no `system` where a result's source stated none), and `addedNoteTexts`, the notes added to it. A medication, a procedure or an immunization has `reason`, pooled, with `conditions`, the records it names as why. A result, a condition, a procedure or an immunization says where on the body: `bodySite`, said once, on a result or an immunization, and `bodySites`, pooled, on a condition or a procedure. A condition has `conditionSeverity`, `conditionType`, `stages` (each `{ node, summary, type, assessments }`) and `evidence` (each `{ node, code, details }`, `code` pooled); every category it states is in `conditionCategory`, and none is picked. A condition or an allergy whose source gave when it began or ended as something other than a date has `statedOnset` or `statedAbatement`, `{ age, ageRange, period, text }`: an age is `{ value, unit, unitText, comparator }`, an age range `{ low, high }`, a period `{ start, end }` and `text` the source's words. Show them as written ("at age 12", "childhood"): never work a date out of one, and never sort by one; an entry with only these has no `date`. An immunization has `vaccineExpirationDate`, `route`, `subpotent` (`true` or `false`; missing means the source did not say, never that the dose was full), `subpotentReason` (pooled), `reportOrigin`, `occurrenceText` (when it was given, in words), `protocolsApplied` (each `{ node, doseNumber, series, seriesDoses, targetDisease }`; a `doseNumber` or `seriesDoses` in words, such as "booster", is shown as written) and `vaccinationReactions` (each `{ node, date, detail, reported, manifestationTexts, manifestationCodes, manifestationCodesInOtherSystem }`): a reaction to a vaccination is no allergy, so never list it as one or join it to one. A negative immunization, one not given, shows its `statusReason` with that status. A procedure has `outcome`, `complication` (pooled), `complicationConditions`, `followUp`, `procedureMethod` and `usedItems` (each pooled), `procedureCategories` (each `{ system, code }`), `focalDevices` (each `{ node, action, text, link }`, `link` the source's own reference, which names no record of the pod's), `reports` (a report the source named and did not send has no `ref`, and its value in `fields` has the `valueLabel` "a report the source named and did not send") and `statedPerformed`, `{ age, ageRange, text }`. With `fields`, each of these is there only when a term of it is asked, such as `conditionSeverityText`, `stage`, `vaccinationRouteText` or `identifier`.
  A medication and a dispense member also say their product: `medicationForm`, `ingredients` (each `{ node, item, isActive, strength }`, `strength` a ratio `{ numerator, denominator }` of `{ value, unit, unitText, comparator }`; they need not be all of them), `batch` (`{ node, lotNumber, expirationDate }`), `packageAmount` (a ratio) and `medicationCategories` (each `{ system, code }`). A medication has `requestPriority` (`routine`, `urgent`, `asap`, `stat`), `dispenseInterval`, `initialFill` (`{ node, duration, quantity }`, the first fill where stated apart from the later ones) and `requestedSubstitution` (`{ node, allowed, allowedAs, reason }`), what the prescriber allows; a dispense has `dispensedSubstitution` (`{ node, wasSubstituted, type, reason }`), what was done. Never show the two as one line: "the prescriber allows a substitute" says nothing of whether one was dispensed.
  A note or a document member has `noteCategories` (each `{ system, code }`), `documentedActs` (pooled), `facilityType`, `practiceSetting`, and `replaces` and `appends`: the documents its source says it replaces or adds to, each `{ record, ref }` or, where the source gave an identifier alone, `{ identifier: { system, value }, ref }`. `ref` is that of the one other held document or note with that identifier. A `record` with no `ref` is one the pod does not have, so say "replaces a document this pod does not have" (the value in `fields` has that `valueLabel`), unless it is the member's own record, which gets no `ref` to itself. An `identifier` with no `ref` means only that the pod does not say which document it is (it may hold none, or several), so say "replaces the document identified" with its value. It is the source's statement, never a judgment: the replaced document is still listed, so show it as replaced. A document that only appends is incomplete on its own (FHIR R4): say it adds to another, and show the other with it. Each of `from`'s `documents` says what its own header does: `title`, `language`, `identifiers`, `setIdentifier`, `version`, `type`, `documentedActs`, `replaces` and `appends`.
  A family history member (kind `family-history`, one per relative) has `familyHistoryStatus` (`partial`, `completed`, `health-unknown`), `relationship`, `relativeName`, `birthSex`, `administrativeGender`, `born` (`{ date, asWritten, periodStart, periodEnd }`), `relativeAge` (`{ age, ageRange, text, estimated }`, when the history was recorded, never their age today), `deceased`, `dateOfDeath`, `ageAtDeath`, `deceasedText`, `conditions` (each `{ node, condition, outcome, contributedToDeath, onset, addedNoteTexts }`) and `notKnown` (each `{ property, reasons }`). The row's `name` is the relationship and it has no `date`. Every value is the relative's: never show, count or say a relative's condition, age, death or name as the person's, and show the name with that relative alone. `health-unknown` means the source does not know the relative's health, and `partial` that it gave only some of it: neither says the relative was well. A history with no `conditions` and no status or `notKnown` that says why is "no conditions stated", never "none". A condition with no `contributedToDeath` says nothing about the death. A history its source marks entered in error is in no entry, and `leftOut()` lists it. In a reply, a `name` fact of a family history is the relationship, each held item carries `relative`, and `heldInWords` begins each line with it. A family-history list backs no absence: it gives no conditions.
  Who did what is on each member, under the part its source named them in: `performers`, `resultPerformers` (who
  answers for a result, not who ran the test), `reportIssuers`, `resultsInterpreters`, `requesters` and
  `dispenseRequesters`, `intendedPerformers` and `intendedDispensers`, `recorder`, `asserter`, `informationSources`,
  `authors`, `authenticators`, `legalAuthenticator`, `custodian`, `dataEnterer`, `intendedRecipients`,
  `documentedServicePerformers`, `medicationReceivers`, `manufacturer`, `encounterParticipants` and
  `dispensedSubstitution.responsibleParties`. Each is `{ node, name, practitioner, organization, organizationName,
types, specialty, periodStart, periodEnd, notKnown }`, each part left out when not stated; `practitioner` and
  `organization` are `{ record, ref }`, and a participant with a `name` and no record is shown as written, with no
  link. An `organizationName` is an organization's, never a person's name. Word each part as itself and never one as
  another: an intended performer or dispenser is "to be done by", never "done by"; an intended recipient is "addressed
  to", never "received by"; a performer of an act that was not done is whom its source lists. On a medication,
  `requesters` is who prescribed it and `informationSources` who told of it, apart. `documentedServicePerformers` may
  be the care team rather than who did one act. A document's own header gives the same under each of `from`'s
  `documents`, and a patient profile gives `generalPractitioners` (whom the person named as their care provider) and
  `managingOrganization`. Two records of one clinician, one from a server and one from a document, are not joined:
  each is its own practitioner entry, even with one NPI.
  Each member also gives `encounters`, the visits its source ties it to (a note may name several), and
  `locationNames`, where it took place; records of one visit that disagree on its place each keep their own. A visit
  member has `encounterClass`, `encounterTypes`, `encounterPeriod` (`{ start, end }`), `dischargeDisposition`,
  `encounterDiagnoses`, `encounterParticipants`, `serviceProvider`, `partOf` (the stay it is part of),
  `recordsOfVisit` and `partsOfVisit`. A `planned` visit is "planned for" its date (`dateBasis` `planned-time`), a
  `cancelled` one is listed with its status, and both are `negative`: never show either as having happened, and
  never cite a cancelled visit's period as when anything took place. One its source marks entered in error is in no
  entry. A visit with a period and no status has its dates and "status not stated". "The last visit" is the newest
  dated visit that is not `negative` and states no `partOf`: a visit inside a stay is listed under the stay, never
  named as the last visit. An entry's date, `dateBasis` and name come from the records that do not say no where it has
  any (its name from one that does only when no other has a name), and it has no date when none of those states one.
  `status: "planned"` lists the visits whose source states the status `planned`. The first page of `entries` whose
  `kind` names `encounter`, with no `q`, no `notStatus` and no `status` but `all`, also gives `visitsNotSent`, the
  visits that records name and no source sent, each `{ record, records, earliest, latest }`: say a record names a
  visit, never that the visit took place; its dates are those of the entries of those records that are not negative,
  worked out on read. A model's `list_entries` gives at most 20 of them, each with the number of its records, and
  `moreVisitsNotSent`.
  `history` (what `medicationHistory` gives of a medication, but `disagreements`, which the row has: `medication`, `code`, `status`, the same as its entry's and never its
  source's own word, which is a member's `workflowStatus` in `fields`, `lifecycle`, `listedAsTaken` (`true` when it is among what is taken now, as `status: "active"` lists it: a check of
  what the person takes reads this, and not `lifecycle`, which misses one with `no-stop-date` or `status-not-known`), `started`,
  `written`, `ended`, `lead`; `started` is the start of the member the entry's date comes from, else the earliest start
  any member states, so a newer prescription that states none does not hide a list's start; `written` likewise is the
  written day of that member, else the latest any member states, so a list that states none does not hide a
  prescription's; a member marked entered in error lends neither while another is not), `judgments` (each member of the entry, its lead's first, `{ record, ref, judgments }`,
  with the judgments that name it or one of its revisions and stand, as `record(ref).judgments` lists them, oldest
  first: a Same, Different, Separate, Before, a taking answer, whoever made it, the matcher's included, so `by` says
  whose; a member none names has an empty list; one query for the page however many members), and `from` (what `recordFrom` gives of the lead, or, with `members`, of each member: put
  on each member's `from`, which also lists the `sessions` that wrote the revision, each `{ id, kind, label }` with `kind` `import` or `entry` (a family member's entry session), as `imports` gives them); on a lab result `report` (the newest report that names one of its records, by the report's date and then its entry's id: `{ id, date, ref, name }`, and none when no report does) and on a report `results` (the entries of the records it names, by id, each `{ ref, name, id, kind, value, unit, flag, code, rangeLow, rangeLowUnit, rangeHigh, rangeHighUnit }` as the result's row and `labResults` give them, a record the pod does not hold left out, and none when it names none; it replaces `results` in `fields`, which is refused beside it). `lead`, `members`, `report`, `results` and `notes` may be given with the fields they carry, `{ name: "members", fields: ["value", "unit", "flag", "date"] }`, each a short word as `fields` takes it (`value`, `unit`, `flag` and `date` read the terms a result's value, unit, interpretation codes and date are stated by, and `identifier` a record's identifiers) or the name of a term: a member's `fields` (or the lead's `statements`) then hold only the statements of those terms, and of the nodes they link to, the same as the full include's with the others left out, and are read from the store in fewer rows; with no `fields`, every one. `report` and `results` take the words of their own fields, `id`, `status` and `date`, and for `results` `kind` (`lab-result`, `observation`: a report's results are every entry its records name, not only labs), `value`, `unit`, `flag`, `code` and the four `range` words: `ref` and `name` are always there, and with no `fields` `report` gives `id` and `date` and `results` every word but `status` and `date`. `notes` is the notes that stand about the entry's records (a note about any record of it, not one about a document a record came from; one taken back left out; in the order they were said, by the instant each states, read in UTC whatever zone it is written in, a note that states none first, then by its name): each `{ ref, text, purpose, saidBy, at, draftedByModel }` with `purpose` `comment` or `question`, `saidBy` the person's reference (or their full name where the pod's name for them has none), `at` as the note states it, and `draftedByModel` the model's `{ id, label, version }` when one drafted it; a field the note has none of is left out, and so is `notes` for an entry with none. It takes a `fields` list of `id`, `text`, `purpose`, `saidBy`, `at` and `draftedByModel`, `ref` always there. `from` takes a `fields` list of its own keys, `label`, `from`, `arrived`, `writers`, `documents`, `activities` and `sessions`: `{ name: "from", fields: ["writers", "arrived", "documents", "sessions"] }` gives each `from`, on the row and on each member, those keys alone, the same as the full one's, and runs only the queries they need (the label's two for `label`, one for `arrived`, the sources' one for the other five), so a list that shows who wrote a record and when it arrived reads and sends less. An `include` that names none of the eight, a `fields` on `history`, a `fields` that is no list of words, or one include named twice when one has `fields`, is refused. Only `pod.store` takes `include`: `/api`, `PodApi` and the model's tools do not, since the vocabulary's request and answer schemas do not name it yet.
- `personFacts({ identifiers })`: what the pod says of whom it is about, one `{ entry, field, value, record, version }` for
  each statement of each profile counted as theirs, `entry` the subject; a statement on one of its nodes (a name, an
  address, a contact party) has `part` and `node` too, and a `part` of `contactParty` or under it is that other person's,
  never the patient's. A profile judged erroneous gives none. Their identifiers, one of which can be a social
  security number, are left out unless `identifiers: true` asks for them: a profile with some then has one fact of
  `http://purl.org/dc/terms/identifier` with `leftOut: true` and an empty `value`, so say they were left out, never that
  there are none. Asked for, each identifier's fact has its `system`. Ask only when the person asks for an identifier.
  Only `pod.store` has it.
- `record(id, { history, include })`: of a patient profile or an organization, `profile` or `organization`, what its
  current version says (the vocabulary's `record.schema.json`), and neither for one judged erroneous. Each profile is one
  hospital's description, so show each beside its source and never merge two into one. Everything is as the source wrote
  it: nothing is derived, grouped or rolled up. `name` is the one name that is the person's, left out where there is none;
  `names` has every one, a previous name (`use` `old`, or with a `periodEnd`) included. `administrativeGender`, `sex`,
  `birthSex` and `genderIdentity` are four statements: never read one as another. A `birthSex` of `OTH` reads "other",
  never "unknown"; a null flavor `ASKU`, and the reason `asked-unknown`, read "asked, not found", never "declined"; `notKnown` names a property and why
  its source did not give it, by a code in `reasons`, in its own `words`, or both. A contact party is someone the hospital lists, under `contactParties` only: they are no
  related person of the pod's, and nothing of theirs is the patient's. `identifiersHeld` counts the identifiers;
  `include: ["identifiers"]` gives each that names its system, so ask only when the person asks for one. The model's
  tools never give them.
- `entry(ref, { include })`: one entry with its `ref`, as `entries` lists it with every field, with its `members` (each record, its
  `ref` and its current version's `versionRef`, its current revision, and the documents it came from (`documents`, and
  `documentRefs` in the same order), the lead's first) and its `fields` (every value it shows, each with the record and version that state it). One that says no has `negative: true`, as its row does. It takes the entry's
  full name too. Where answers to "are you taking this?" stand it also has `takingAnswer` and `takingAnswers`, every
  answer that stands, the newest first. The newest is picked before anything else, so where its person or judgment has no
  reference, neither key is there, and an older answer is never shown in its place. Undefined for an entry the pod does not hold. `include` is as `entries` takes it, and gives each member its own `fields` and `from`.
- `record(ref, { history })`: one record: its `ref`, `kind`, its `current` revision (`revisionRef`) and version (`versionRef`), the
  `entry` it is in (`entryRef`), and the `judgments` naming it or one of its revisions, each with its `ref`, `verdict`,
  who made it (`by`), when (`at`), whether it `stands` and its `members`, every record, revision or profile it names, each as a reference. With `history: true`, every revision in the order the pod wrote them, which is the order its documents were imported in and not newest first (the newest is `revisionRef`, whatever its place), each with
  its `ref` and its version's `versionRef`, and `observedAsOfBasis`, what the time its source is taken to have said it rests on, the first there is of these: `document-created`, `source-changed`, `answered`, `gathered` (the day the source says it put the records together), `retrieved` (a pull's day), `received` (the day the person got the file) and `import-started`; or `entry-session-started` or `connect-started`. A revision in the running for current has `lastObservedAsOf` and `lastObservedAsOfBasis` too, when a source was last seen to give its state, which a later document that says the same moves on; `current` is the one seen last, one known only by the day its file was received or imported coming after any with a date of its source's or a pull's. A member of an entry has both, of its current revision. `lastObservedAsOf` is left out where a person discounted every such time. `observedAsOf` beside it, like `lastObservedAsOf`, only ranks revisions: never show it as a time a source said, since a document made in a year, a month or a day ranks at its start, in the zone furthest west, and one made at a time with no zone ranks as in UTC. For `document-created`, show the document's own time as written: `createdAsWritten` of its document in `from` where it has one (the source wrote the time to the hour or the minute, and `created` pads it with zeros, so its seconds say nothing), else `created`. A `null` `observedAsOfBasis` is a revision written before the basis existed: its `observedAsOf` was not read in this order, and such a pod needs a fresh import into a new pod for its records to rank by their documents' times. It takes the record's full name too.
- `counts({ kind, status, notStatus, q, answered, entered, hasText, noneKnown, notSupplement, class, conditionStatus })`: for each kind, how many records, how many with a current version, and how many entries, one query. The entries
  are those `entries` lists. Given `status`, `notStatus`, `q`, `answered`, `entered`, `hasText`, `noneKnown`, `notSupplement`, `class` or `conditionStatus`, as `entries` takes them, they are those it lists with the same filters, and the records
  and those with a current version are the records in them; without them, a kind's records are those of its own class, whichever list their
  entries are in, so a `lab-result` row can say more entries than records. An `unknown` result is an entry of the `lab-result` row and of the `observation` row: never add the two up. `kind` keeps that kind's row alone, and is one kind's word, never a list. `by`, a list of
  `class`, `conditionStatus`, `entered` and `noneKnown`, splits each kind's row into one for each value its entries have, still one query: `class` splits
  reports, notes, lab results and observations, `conditionStatus` conditions, `noneKnown` allergies, `entered` every kind, and a kind a word is not of keeps one row
  (with `kind`, such a word is refused). A split row carries the value under the word's name and counts the records of its entries, so
  `counts({ by: ["class"] })` gives, in one ask, every kind's entries and each class's, what one ask a class gave before. `pod.store` and
  `/api` take the filters and `by`; the model's tools do not.
- `entriesOf(records)`: the entry of each record named, one query for all, as `record(ref).entry` and `entryRef` give it:
  `[{ record, entry, entryRef }]` in the order asked, with no row for a record in no entry or one the pod does not hold. Only
  `pod.store` has it.
- `candidates({ entry })`: for a medication entry, or a list of them (each by its reference or full name), the other
  medication entries offered as the same medicine, one list for all, each as `entries` lists its row with its default
  fields alone, with `for` (the asked entry's full name) and `reason`: `same-code` (a member's current version states
  a code one of the asked entry's states that is no product code: an ingredient's RxNorm code, or an NDC, one no current drug products table lists with a term type),
  `prior-prescription` (a member's says it follows one of the other's, `cascade:priorPrescription`, either way) or
  `same-product-code` (the code they share is a product code, one a current drug products table lists with a term type); one reason is given: the first of these that holds. Never the asked entry, and never one a counting Different or Separate keeps apart from it (a judgment with a
  `from` keeps apart only the pairs with that member). Ordered by reason, then name, then reference; an entry offered
  for two asked is listed for each. As many queries for a list as for one. An entry the pod does not hold, one that is
  no medication, an empty list or any key but `entry` is refused. Only `pod.store` has it.
- `notes({ limit, cursor })`: the notes that stand, newest first, a page at a time, for a list of what a person wrote. Each is as `include: notes` gives a note, with every field (`ref`, `id`, `text`, `purpose`, `saidBy`, `at`, `draftedByModel`; a field the note has none of is left out), and `about`: each record of an entry the note targets, `{ record, recordRef, entry, entryRef }` in order of `record`, so a note about two entries is about both. A note stands when nothing has taken it back (an edit is a note taken back and another annotated, so only the new text is listed) and it is about a record some entry holds, the notes `include: notes` gives, so each entry's notes are the rows whose `about` names it; a note about a document or about another note is not listed. By the instant each note states, read in UTC whatever zone it is written in, a note that states none last, equal instants by the note's name. It is read from the index on what a note targets, not from the entries of each kind: on a pod of 2,300 entries with 1,000 noted a page of 50 takes about 11 ms. A limit that is no whole number above 0, or a cursor that is none or was given for another read, is refused. Only `pod.store` has it.
- `review()`: what waits on the person, one list with a `kind` on each item, the records, revisions or profiles it `names`
  (a record and a profile each have a `ref`) and what it is `about` (`aboutRef`): a profile no one has answered, a writer's clock found behind, a source that went back to older
  states, a person's judgment someone else withdrew or replaced, a pair the matcher no longer joins, a medicine whose records give different directions
  (`directions-differ`: it names each record whose directions differ from another's, says of none that it is the one to follow, and stays as long as they differ), two answers of one person to "are you taking this?" over the same
  records that differ, one of them of an unknown day (`taking-answers-differ`: it is about the medicine and names the records answered; ask which holds now,
  and an answer said now over those records replaces both). Records of one thing that disagree (`do-not-take`, `says-no`: see `disagreements` above), and a medication whose records do not settle whether it is taken (`one-stopped` or `one-not-taken`, one item a medication, and `no-stop-date`, one item for all a source lists: the same place), and an allergy one record says is over and another says is active (`still-active`, one item an allergy). A `profile-unanswered`
  item of a patient profile carries `answers`: `isMe` and `notMe`, each the body of a `judge` (an About and a NotAbout
  of the pod's subject over that profile) but for its `id`. Send one with an `id` of your own, `{ id, ...item.answers.isMe }`.
  A related person that a record names as its patient is no patient profile and is not listed.
- `leftOut()`: the records no entry holds, each with its `ref`, its `reason` and, when that reason rests on one, the
  judgment or patient profile it is `because` of (`becauseRef`, for a judgment).
- `imports({ since, order, limit, cursor })`: the pod's imports and entry sessions, oldest first, or newest first with
  `order: "desc"`, a page at a time; `since` keeps those put into the pod at or after it, an entry with an earlier or unknown `saidAt` too, so poll from your own clock and not from the last `started` you saw: when, by which adapter, from which documents (`documents`, and `documentRefs`, their references in the same order), and how many
  records each began or changed, and whom it is for (`importedFor`: the standing naming's `{ judgment, person }`, each
  a reference, the latest made of several, what `retract` takes back; `null` when none stands).
- `activity({ limit, cursor })`: every act that changed the pod, oldest first, a page at a time: each import, entry
  session, connect, sync, matcher run and migration, and each judgment, note, question and retraction, with when, its
  `kind`, who said it (`saidBy`) and who wrote it down (`writtenDownBy`), whether a model proposed it
  (`proposedByModel`) and which (`proposedBy`: its `id`, `label` and `version`, or `null`), how many `records` it touched
  and a matcher run's `cause`. `started` is when a person said it, also where that was before it was put into this pod,
  and `null` for what was said on a day no one knows, which comes before every act with a time.
- `import(id)`: one import: each record it wrote (with its `ref`), the revision it wrote (`revisionRef`), as added or changed, what its documents held that
  the adapter did not carry (`notCarried`: the places no rule of the adapter reads, counted), what the adapter reported
  as it read (`adapterGaps`), and the matcher's findings (`findings`). `adapterGaps` has one item for each document:
  its `gaps`, each with its `kind` (an IRI; the last part is its name, as `doseAndRateNotCarried`), its place `at`, its
  `value` or `null`, and the `record` it is about or `null`. `[]` says the adapter reported nothing; `null` says the
  pod does not know, as the document came in before the pod kept these, so never show it as none; importing the
  same file again does not fill it in, as a document the pod holds is not converted again.
  `record(id, { include: ["adapterGaps"] })` gives the same of one record. The reads of acts, `imports` and `activity`, carry no `ref`.
- `subjects()`: whom the pod is about, each subject (with its `ref`) with each patient profile (with its `ref`) a judgment ties to
  them or unties, counted as theirs or not. A profile's `name` is its `official` name, else its `usual` one, else one with
  no use, else another, never a previous (`old`, or ended) or `anonymous` one. Where there is none, or two of the best
  rank differ, `name` is null and `names` lists each name the source gave: say each, never pick one.
- `audit({ limit, cursor })`: each write made on a session, newest first: the call (`enter`, `judge`, `annotate`,
  `retract`), whether it was refused and why, the person it was made for, the app, the runtime that recorded it and
  what it wrote.

A read that takes the full name of a record, an entry or an import takes its short reference too (`entry("lab-result@e:...")`).

To write, an app calls the pod's `match`, and brings in, connects and makes a person's entries and judgments on a
session. Each settles once the store holds what it wrote, so a read after it sees it.

### Reads by name, and whether an answer is current

An app that reads the store from another process, or keeps answers between screens, asks for a read by its name.
`readStore(pod.store, ask)` answers `{ read: "entries", kind: "allergy" }` as `pod.store.entries({ kind: "allergy" })`
does, with the store's own value: `ask` names one of nine reads, `entries`, `entry` and `record` (with their `id`),
`counts`, `imports`, `import` (with its `id`), `entriesOf` (with its `records`), `candidates` (with its `entry`) and `notes`, and carries the arguments of
the store's call of that name, which go to it as they came. An entry, a record or an import the pod does not hold is
`null`. An ask the store refuses, and a read that is none of the nine, is `{ refused }` with the refusal's words; any
other error is thrown.

`cascade-runtime/reads` holds only types: each read's ask (`ReadAsk`, keyed by `read`) and answer (`ReadAnswer<A>`),
`Refused`, and the store's types they are made of (`Page`, `EntrySummary`, `EntriesAsked` and the rest). Its declaration
file imports nothing, so an app on the far side of a process boundary may keep a copy of it, and see a change to a read
as a change to that file when it moves to a newer runtime.

`pod.revision()` names the pod's files: a step that writes changes it, and a read or a `retitle` does not. Keep the
revision an answer was read at beside it, and read again once `pod.revision()` differs. It waits for the calls made
before it (a long import holds it back). It is kept until the next step this process makes that writes: the first call
after one lists the pod's files, and the next ones are answered from memory, so a file written by anything else, a
second opener or a sync tool, is not seen until then.

`readPod(pod, asks)` answers `{ revision, matchOwed, answers }`: the revision and every ask are taken in one queued call, behind every call made before it,
and so no answer is older than the revision it carries, and a write queued behind the
call is in neither. `answers` is one `readStore` answer for each ask, in order. `pod.onRevision(listener)` calls
`listener(revision)` after each call that changed the revision, and after none that only read; it returns the function
that removes it. A listener's throw, or its rejected promise, is ignored, and it is not waited for, so it may call
`readPod`. A write a session refuses, and an import that adds nothing (the same file again), leave an audit record, so they change
the revision too and are heard: the revision moves, not the content, and a listener that must tell the two apart reads
again and compares.

`matchOwed` is true while the matching of something brought in is still owed: after an import with `match: false` and
its claims, until `pod.match`, and after a session that stopped in between, until the next open has matched it. It is
true too on a pod opened with newer reference tables than it last had, until the open's step has given it them and what
they join, and still if that step fails. **No answer
is final while it is true, and a screen that shows one says so.** One thing from two sources is still two rows, so counts may fall and `review()` may gain items, and one source's "do not take" stands apart from
another's active order of the same medicine. The matcher run or the open's step that ends it changes the
revision, so `onRevision` tells when to read again. It is true again once a person claims a profile, or names an
import for herself, after that import was matched: those records were not hers when the matcher ran. So it is when she takes an answer back and then
changes her mind again: other records may have come in between. `pod.match()` then
matches them, and takes none of the others again; so does the next import, entry or connect that matches, or the next open. So call
`pod.match()` after every claim made later, and until then show the records as not final. It covers what the matcher has yet to take, and only what is the subject's: records whose profile no one has
claimed are in no entry. `pod.readAtRevision(read)` gives it for any reads of the store. A call made on `pod.store`
answers its bare value: ask `pod.store.matchOwed()` beside it, with nothing awaited between. In a browser it says true for a
pod drawn from its kept store until a call, `readPod` among them, has opened the pod with the engine, which is when the
tables are compared. The app server's HTTP routes and page tools, `pod.agreement()`, `medicationClasses()`,
`panelResults()` and `joinedBy()` carry no mark. To show records before a long
match, read them after the claims and before calling `pod.match`: a `readPod` made during a match waits for it to end.

```js
import { readPod } from "cascade-runtime";

const labsAsked = { read: "entries", kind: "lab-result", sort: "date", order: "desc" };
let screen = await readPod(pod, [labsAsked]);
await showPerson(screen.answers[0].items);
const stop = pod.onRevision(async () => {
  screen = await readPod(pod, [labsAsked]);
});
```

### Short references

A thing in a pod is named in full (`urn:uuid:...`, `ni:///sha-256;...`), which costs a model tokens. Its short reference is
written `kind@marker:id`: the kind word, a marker for a clinical record's kinds (`r` the record, `v` a version, `e` an
entry) and the first 12 hex characters of the thing's own name, as in `allergy@r:25a4876c740b`, `doc:2bde9d43b34c`,
`person:7c2d9e415a8b`, and for a patient profile, an organization and a revision, which take no marker,
`patient-profile:428ff61055f5`, `organization:7d1b8e35f9c4` and `revision:707dc95e0786`. The pod holds full names only; a reference is text an app, a prompt or an answer carries. `pod.refs`
answers four calls, each also the operation of the same name under `POST /api/` (`refOf`, `refResolve`, `refFind`,
`refCheck`):

- `of(name)`: the reference of a full name, or undefined for a name the pod holds nothing under, and for a thing whose
  reference two things of its kind share: it points at neither.
- `resolve(reference)` or `resolve(references)`: for each, `{ iri, kind, is }` (`is` is `record`, `version`, `entry`,
  `document`, `judgment`, `annotation`, `person`, `profile` or `revision`, and a version also gives its `record`), or undefined. A retracted
  thing, or a record judged entered in error, still resolves.
- `find(text)`: each `[reference]` the text cites, with `start` and `end`, the offsets of its brackets. A bracket
  written as a citation is found whether it is valid or not.
- `check(references)`: `{ invalid }`, those that are badly written, name nothing in the pod, name the wrong kind (`@v`
  for a record, a condition's id under `lab-result`) or are a full name; each once, in the order given.

### The model's tools

A model reads a pod through tools on the same calls. `STORE_TOOLS` of `cascade-runtime/tools` lists them, each with a
`name`, a `description` and an `inputSchema` to offer the model. `podReads(podsIn("pods"))` of
`cascade-runtime/tools/node` reads the pods in a folder, each kept with its store. A write a model proposes needs the
app and a runner: `podReads(podsIn("pods", { app }), { runner })`, `runner` the IRI of the person who runs the pods, one
the pod holds. Without either, the write is refused, before the person is asked. Run a tool the model called with
`tool.run(reads, { pod, ...input })`, `pod` the name of a pod's folder.

The tools give what they gave before references: whole rows and full names, no `ref`, and no `fields`. A row and one entry
alone say `negative: true` of an entry its source says no of, whatever its kind: never state it as something the person
has, takes or had done.

- `list_entries`: `entries`.
- `get_entry`: `entry`.
- `get_record`: `record`.
- `counts`: `counts`.
- `review`: `review`.
- `left_out`: `leftOut`.
- `list_imports`: `imports`.
- `list_activity`: `activity`.
- `get_import`: `import`.
- `list_subjects`: `subjects`.

## Enter what the person wrote

**Writing is changing (#1279).** A session's entries, judgments, notes and retractions are JSON calls; no Turtle goes in.
`session.write.enter({ id, records, saidBy })` files what the person said as one entry session and runs the matcher on it. It
answers `{ records: [{ ref, version, entry }] }`, one item for each record in the order sent: the record's `@r`, its
version's `@v` and the entry that holds it once matched, `@e`, which the lists show by the same reference. A medication's
item also holds `dosagesMerged` when two of its `structuredDosage` values said the same in every value: `[{ node, count }]`,
each dosage node more than one value named (its full name) and how many did. Never silently on a dose: it is left out when
nothing merged.

The app names each entry session once, with the `id`: a new lowercase `urn:uuid:` it keeps, so that sending the same body
again answers the same references and writes nothing new (the same rules as [Judge](#judge)), and its records keep their
names on every replay. Each record is a `kind`, a kind word (`allergy`, `condition`, `immunization`, `procedure`,
`medication`, `lab-result`, `specimen`, `family-history`, `encounter`) or the full name of its class, and its `fields`: each key a property's local name in the
vocabulary (`conditionName`, `onsetDate`), or `name`, the one FOAF key taken, for the `foaf:name` of a related person, a family history, a participant and no other's, each value typed by the property's declared range:

- a string for text, a whole number for an integer, a number for a decimal, `true` or `false` for a boolean;
- a date or a time is a string whose form picks its type: `"2019"` a year, `"2019-04"` a month, `"2019-04-12"` a day,
  `"2019-04-12T10:00:00Z"` a moment; and a time of day (`resultValueTimeOfDay`) is `"07:30:00"`;
- a code or another record is its IRI, or a reference to the record, or `{ system, code }` with the `system` URI of a code
  system the vocabulary names (`"http://snomed.info/sct"`, `"http://www.nlm.nih.gov/research/umls/rxnorm"`); a property
  that holds any literal (a related person's `relationshipToSubject`) takes `{ system, code }` as the code typed by that
  URI; and a list of these for several values;
- for a property whose range is a node class, a nested value: an object, or a list of them, one for each node. Its keys are
  the local names of the properties of that node's class, its values typed as these are, and it may hold nodes of its own.
  These are taken: a medication's `structuredDosage` (a dosage, with its `dosageDoseQuantity` and the other
  quantities under it), a prescription's `dispenseRequest` (its `numberOfRepeatsAllowed`, `expectedSupplyDuration`, `initialFill`, `dispenseInterval`,
  validity start and end and `dispenseRequestQuantity`, which a version no longer states itself), an allergy's `reaction`, a lab result's or an observation's `referenceRange` (its
  `referenceRangeLow` and `referenceRangeHigh` are quantities under it), a lab result's or an observation's `component`
  (an observation's systolic and diastolic: its code, its value and the quantity under it) and `sampledData` (its `sampledDataOrigin` a
  quantity under it), a report's `media` (an image's `mediaComment` and `mediaLink`) and the quantities of a record (`resultQuantity`, `vaccineDoseQuantity`,
  `dispenseQuantity` and the rest of `api/enter.schema.json`'s keys). A medication's `ingredient`, `batch`,
  `requestedSubstitution` and `dispensedSubstitution`, a family history's `familyMemberCondition` and every
  participant (a procedure's `performer`, a visit's `encounterParticipant`: its `name`, `participantPractitioner`,
  `participantOrganization` and the rest) are taken the same way. A practitioner is not entered on its own, since it
  has an entry only where a record names it: give who did a thing as a participant with their `name`. The pod names each node from what it says, as an
  import of the same facts names it, so two identical values are one node, whichever order they come in; of identical
  reactions, components, ranges and quantities that is all, and of identical dosages `dosagesMerged` says it.

A key the vocabulary defines no property of, a value its range cannot hold, a code system the vocabulary gives no IRI
form, a nested value for a property whose range is no node class (or a scalar, an empty `{}` or a `{ system, code }` for
one that is), a key that is no property of its node's class (a `dosageText` on a reaction) and a kind the pod files nowhere are refused, and nothing is written;
the reason for an unknown key names the properties the vocabulary declares of the kind (a medication's `drugName`, not `medicationName`).
A medication is named by its `drugName`, and says whether it came from a prescription or a list, `prescribedOrReported`
`"prescribed"` or `"reportedUse"`. Each version of a clinical record names the pod's subject as its `patient` unless its fields name one.

A parent or a carer is a record of kind `related-person`, with the fields `name`, `relationshipToSubject` (`{ system, code }`
in HL7 v3 RoleCode, `"http://terminology.hl7.org/CodeSystem/v3-RoleCode"`, or HL7 v2 table 0131, `"http://terminology.hl7.org/CodeSystem/v2-0131"`, and no
other system), `relationshipToSubjectText` and `relationshipToSubjectSince`. It answers `{ ref }` with a `person:` reference
and no `version` or `entry`: the person has neither. That reference is a `saidBy`, or the `requestingPerson` of
`pod.session`. A person entered without a `name` is filed, and `saidBy` shows its `name` as `null`, so give each one.

```js
/** Enters one record; what the call answered, the reason shown to the person when it wrote nothing. */
async function enterOne(kind, fields) {
  const done = await session.write.enter({
    id: `urn:uuid:${crypto.randomUUID()}`,
    records: [{ kind, fields }],
  });
  if (done.written === false)
    await showPerson(`Not saved: ${done.refused ?? `${done.invalid.map(({ key, ref }) => `${key} ${ref}`).join(", ")} is no reference of this pod`}`);
  return done;
}

const note = 'Hives, then "my throat closed"\nwithin minutes';
await enterOne("allergy", { allergenName: "Peanuts", addedNoteText: note });
await enterOne("allergy", {
  allergenName: "Shellfish",
  reaction: [
    { reactionManifestationText: "Hives", reactionSeverity: "mild" },
    { reactionManifestationText: "Wheezing", reactionSeverity: "severe" },
  ],
});
// No allergy they know of: the code says it, never a name (SNOMED CT 716186003, No known allergy).
await enterOne("allergy", {
  noneKnownCode: { system: "http://snomed.info/sct", code: "716186003" },
});
await enterOne("condition", {
  conditionName: "High blood pressure",
  clinicalStatus: "active",
  onsetDate: "2021-03-01",
});
await enterOne("immunization", {
  vaccineName: "Hepatitis B",
  vaccineCode: { system: "http://hl7.org/fhir/sid/cvx", code: "08" },
  vaccinationOccurrenceTime: "2004-06-01",
});
await enterOne("procedure", {
  procedureName: "Appendectomy",
  procedureCode: { system: "http://snomed.info/sct", code: "80146002" },
  procedureDate: "2012-07-15",
});
await enterOne("medication", {
  drugName: "Lisinopril 10 mg tablet",
  prescribedOrReported: "prescribed",
  structuredDosage: {
    dosageText: "1 tablet daily",
    dosageDoseQuantity: { writtenValue: "1", decimalValue: 1, unitText: "tablet" },
  },
});
```

`criticality` (`allergyCriticality`) is `low`, `high` or `unable-to-assess`. An allergy entry's `severity` is read, never entered: the most severe of the severities (`mild`, `moderate`, `severe`) its members' current versions state, on a reaction or for the allergy itself, never one a member that says no states (refuted, stated absent or none known); `severityNotRanked` is `true` when a member states a severity code no word ranks, so a row reads "mild, and one severity not ranked", never "mild". `review` lists `severity-disagrees` for an entry whose members state severities of more than one rank, naming each member that stated less. A condition's `clinicalStatus` is `active`,
`recurrence`, `relapse`, `inactive`, `remission` or `resolved`. An allergen or condition name is never empty, else the
call is refused. Over HTTP it is `POST /api/enter`, the body beside a `pod`, and a call that wrote nothing answers 400. `enter`
runs the matcher. Only a hospital's record gives an entry a status: an entered allergy joined to none has none.

The session's `cascade:AuthorRole` association names who asserted what the entry states, with the capacity they
state it in: `cascade:PatientRole` for the subject, `cascade:RelatedPersonRole` for another person, whose record
(a `cascade:RelatedPerson` draft) names them. An entry that names no `cascade:EntererRole` association is
recorded by the session's person.

## Judge

A person's judgment, a note or a question, and a retraction are three JSON calls on the session, `session.write.judge`,
`session.write.annotate` and `session.write.retract`. Each takes one body, and answers what it wrote, or writes nothing
and says why:

- `judge({ id, verdict, members, saidBy })`: `verdict` is `same`, `different`, `separate`, `erroneous`, `agreed`, `declined`,
  `taking`, `stoppedTaking`, `notSureIfTaking`, `stillPresent`, `noLongerPresent`, `notSureIfPresent`, `about`, `notAbout`, `importedFor`, `before`, `givenForLink`, `isAboutLink` or `acknowledged`; of the first eleven, `members` are records, never
  entries or versions, and a Same or a Different names at least two. `taking`, `stoppedTaking` and `notSureIfTaking`
  take medications only, and `stillPresent`, `noLongerPresent` and `notSureIfPresent` allergies only. Answers `{ judgment: "judgment:..." }`.
- `judge({ id, verdict: "acknowledged", warning, members, saidBy })`: that the person has seen what an entry's records
  disagree on: `warning` is the kind of the review's item (`do-not-take` or `says-no`) and `members` are all the records it
  names. Another kind of item is not answered this way.
- `judge({ id, verdict: "separate", from, to, saidBy })`: one record the person says is none of the others, and the
  records it is none of: `from` and each of the `to` are kept apart, and the `to` records stay as they were, joined or
  not. One call and one judgment, retracted as one, in place of a Different over each pair; use it for a record that was
  joined to a group by mistake. It takes `from` and `to`, never `members`, and a Different takes `members`, never `from`
  or `to`. A person's answer to "are you taking this?" over the group stays with the group the `from` was parted from,
  and the `from` asks again; write `from` and `to` even for a medicine of two records, since a Different over the two
  names no side and the answer then stays with the record of the least IRI.
- `write(acts)`: a list of `{ call, body }`, each an `enter`, `judge`, `annotate` or `retract` as above, up to 64, made
  in order and committed together, so that a stop leaves the pod with all of them or none. An act may name what an
  earlier one made by its full name. Answers `{ answers }`, each act's answer in order, or the first act's refusal with
  its place as `act`, and nothing is written but that act's audit record. A list that is no list of 1 to 64 acts of those calls, or that this pod cannot commit together, is refused before any act is tried and leaves no audit record at all; an act that throws leaves the pod as it was and the error is thrown as it was. A pod needs its files sealed with a secret
  (an encrypted pod) for this: otherwise `{ written: false, refused }` says to write one at a time.
- `judge({ id, verdict, subject, members, saidBy })` with `verdict` `about` or `notAbout`: that a source's patient
  profile is, or is not, the pod's subject's. `subject` is the subject's `person:` reference (`store.subjects()` gives
  it), never a related person's; `members` is one profile, its `patient-profile:` reference as `store.review()`'s
  `profile-unanswered` item or `store.subjects()` gives it (the item's `answers` hold the whole body). A version that names a related person as its patient has no
  `profile-unanswered` item, and `judge` refuses an About over a `person:` reference. An About makes the records naming the profile the
  subject's, filed as the person's own statement; a NotAbout leaves them out (`store.leftOut()`). Answers
  `{ judgment: "judgment:..." }`.
- `judge({ id, verdict: "importedFor", subject, members, saidBy })`: that an import was made for the pod's subject, the
  person the files are for. `members` is one import, by its full name (the `activity` the import answered, or
  `store.imports()`'s `id`); it has no reference. While it stands, each record whose current revision that import brought
  is the subject's when its current version names no patient, or a patient profile the pod holds no revision of, unless
  a NotAbout over that profile stands, and the review does not ask about that profile; a record whose profile any import
  brought is not affected (an About claims it). Once the naming no longer stands, a record it gave is left out and joins
  nothing through a matcher's Same: a matcher's Same holding it joins none of its members, and the review lists no
  finding or matcher's Same that names it. A person's own Same keeps its other members joined, and still shows as changed
  since judged when a member that is the subject's changed; two records joined under the same servers stay joined.
  Nothing is written into the records: `retract` of the judgment leaves them nobody's again (`store.leftOut()`), and a
  later `importedFor` of the same import replaces the standing one, so a wrong pick is put right without importing again.
  `import`'s `for: { id, subject }` files the same judgment for the import it makes, before its matcher run, and answers
  its reference as `importedFor`; a `for` the judge call would refuse (a subject not the pod's, a session for no one, the
  import's own id, an id an earlier call carried or the pod holds) refuses the import before it writes. Where the pod
  keeps a sealed index (an encrypted pod), the import and its naming are committed together: a process that stops
  between them leaves neither, so the same import made again imports and names. An import of files the pod holds already
  writes no records (its own audit record still stands) and names nothing. Answers `{ judgment: "judgment:..." }`.
- `judge({ id, verdict, earlier, later, saidBy })` with `verdict` `before`: that one revision is a state before another,
  of one record or of two records a Same joins. `earlier` and `later` are each a `revision:` reference
  (`store.record(...).revisions[].ref`, or its `current.revisionRef`), two different revisions, never a record's or an
  entry's reference. It outranks every clock: the earlier state is not the record's current one while the later stands,
  and an entry whose members' current states a Before orders leads with the later's record. Revisions of two records no
  Same joins are filed too, and change nothing. Answers `{ judgment: "judgment:..." }`. A Before is read back in
  `store.record(...).judgments` of the record of each revision, once, its `earlier` (and `earlierRef`, a `revision:`
  reference) saying which revision is the earlier, and its `members` the two revisions it names (compare with the record's
  `current.revisionRef` or its `revisions[].ref`): the member that is not the `earlier` is the later, so two Befores of one
  revision tell apart by it. Its `ref` is what `retract` takes, and `stands` is false once retracted.
- `judge({ id, verdict, from, to, saidBy })` with `verdict` `givenForLink` or `isAboutLink`: that a medicine, test or
  procedure was given for conditions, or that a concern or question is about records. `from` is one record (an
  `isAboutLink`'s may be a note, its `annotation:` reference) and `to` is one or more records, none of them the `from`;
  never entries, versions, profiles or revisions. The link stands beside the records and changes none of them:
  `store.record(...).judgments` lists it for the `from` and for each `to`, each row's `from` (and `fromRef`) saying which
  end the record is: compare it with the record's own `id`. The pod files a link between any records: it does not check
  that a `givenForLink`'s `from` is a medicine, test or procedure, or its `to` conditions. A note's `about` and an `isAboutLink` from that
  note mean the same to a reader. Answers `{ judgment: "judgment:..." }`.
- `annotate({ id, text, about, purpose, saidBy })`: a note or a question about records, documents or notes; `purpose`
  is `"question"` or `"comment"`. Answers `{ annotation: "annotation:..." }`. A question is a Web Annotation
  (`oa:Annotation`, `oa:motivatedBy` `oa:questioning`), filed where the layout files notes.
- `retract({ id, what, saidBy })`: `what` is a person's judgment, a note or a record; a retraction of a record
  withdraws it, and it stays shown in its entry. Answers `{ retracted: "..." }`, the reference of what it took back.

`id` is a lowercase `urn:uuid:` the app mints once, the thing's own name: the answer's reference is worked out from it
(`judgment:` and the first 12 hex digits). Send the same body again, under the same `id`, and it writes nothing new
and answers what the first call wrote; the first call's time, person and app stand, whoever sends it again, and two
bodies are the same when they are the same JSON, key order and spacing aside. The same `id` with another body, or one
the pod names for something else, is refused. A call that wrote nothing leaves its `id` free. `saidBy` is who said it,
a `person:` reference or full name of the subject or a related person the pod holds; left out, it is the session's
requesting person, and with neither the call is refused. Whoever runs the pod, the session's person, is written down as
its recorder. A thing a body names, a member, a target or what is retracted, is a short reference (`allergy@r:...`)
or a full name.

Something said on an earlier day, such as an answer carried over from another pod, takes `saidAt` on `enter`, `judge`,
`annotate` and `retract`: the date and the time with its zone, as `"2026-03-01T09:00:00Z"`, or `"unknown"` when no one
knows the day. Left out, it is said now. The pod ranks by it: of two answers put in, in either order, the one said last
is the entry's `takingAnswer`, and an answer put in with an earlier day takes nothing back that was said after it. Put the
oldest in first: each then replaces the one before it, as in the first pod; put in the other way round, the earlier one
stays in `takingAnswers` beside the later. One of an unknown day replaces none and never beats one whose day is known; where
it differs from another answer of that person, both stand and `review()` asks which holds (`taking-answers-differ`).
An answer put back into a new pod may come before or after its documents. Put the files themselves into a new pod in the order they first came in, and files with no date above all: nothing in one says which is newer, so the pod goes by the order.
An answer to "are you taking this?" put in with `saidAt` takes a medicine with `no-stop-date` or `one-stopped` off what is taken now, and out of `review()`, only where the pod's files give each record it names in one state alone, of a day no later than `saidAt`: of two states no one knows which the person had seen. Otherwise, and for one of an unknown day or beside one of an unknown day that says something else, the medicine stays listed and is asked about, until the person answers in this pod. An answer to "do you still have this allergy?" is read the same way: a `noLongerPresent` put in with `saidAt` that does not stand leaves an allergy with `still-active` listed and asked about, also where its newest record is active. A Before between two states of one record, put in with `saidAt`, is then read by the dates of
the documents that give them: one whose source gave the earlier state again since orders nothing, and where the pod cannot
tell, as when the source gave that state twice and no one knows which the person had seen, it shows the active state, or else the one the person said, and `review()` asks (`no-basis`; a new Before between
the two answers it). Between two records the dates are read the same way, but `review()` does not ask. So give `saidAt` only to what was said before, never to what is said now: without it a Before counts as said,
whatever the device's clock says. A `same`, a `different`, a `separate` and an `acknowledged` put in with `saidAt` are read the same way: the records stay joined or apart
as the person said, and `review()` asks about them again, once, where a file gives a record it names in another state, or in one of a later day or of none
(`changed-since-judged`, `possibly-same-medication`, `dates-cannot-tell`, `do-not-take`, `says-no`); the answer given in this pod settles it. Where it is
the other of `same` and `different`, `retract` the older one too: two records called different stay apart while that stands. `activity`, `notes` and an entry's `takingAnswer` give it back, and give
no time for an unknown day. Never send today's time, or a guess, for a day you do not know. A time later than now, a day
with no time, or a time with no zone is refused. The audit record states when the call was made, whatever `saidAt` says.

When a model drafted what the person said yes to, every write (`enter` too) takes `draftedByModel: { iri, label, version? }`:
the app names the model by an IRI of its choosing, as the propose tools do, and the runtime mints nothing. The pod files
it as it files a proposal (a `prov:SoftwareAgent` with that label and version, the agent of an association of the act in
`cascade:ModelProposerRole`), and `activity()` reads it back as `proposedByModel: true` and `proposedBy`. The person
still said it, and the session's person still wrote it down; a body without the key names no model. The `iri` is the
model's full name and names a model and nothing else: it is no short reference, no name the call gives what it writes
(its own `id`, or on `enter` a name its records get), and not one the pod holds as a record or a person; the `label` has
a character that is no space. The pod keeps one label and one version for an `iri`, so a model that changes either is named by another `iri`;
a write naming it with another label or version is refused.

A call that wrote nothing answers `{ written: false, invalid: [...] }`, listing the references that are not valid (those
`pod.refs.check` finds), each as `{ key, ref }`: the key of the body it was written under (`subject`, `members`, `earlier`, `later`,
`from`, `to`, `about`, `what`, `saidBy`, or on `enter` the name of the record's field) and the reference as written, so a body
with a bad `subject` and a bad member says which is which; or `{ written: false, refused: "why" }`, for a body of no shape (a key the call does
not take, an `id` in capitals, an empty list or text) and for what the rules refuse. A body is held to the schema of its
call in the vocabulary (`api/<call>.schema.json`, whose words the reason gives: the key, and what it takes). Show the person
the reason.
Every call, a refused one too, leaves an audit record.

Over HTTP they are `POST /api/judge`, `/api/annotate` and `/api/retract`, the body beside a `pod`; the server's
session for the caller supplies the requesting person, and a call that wrote nothing answers 400.

```js
const newId = () => `urn:uuid:${crypto.randomUUID()}`;
/** What the call answered, the reason shown to the person when it wrote nothing. */
async function saved(call) {
  const done = await call;
  if (done.written === false)
    await showPerson(`Not saved: ${done.refused ?? `${done.invalid.map(({ key, ref }) => `${key} ${ref}`).join(", ")} is no reference of this pod`}`);
  return done;
}
const judge = (verdict, members) => saved(session.write.judge({ id: newId(), verdict, members }));
const same = (records) => judge("same", records);
const different = (records) => judge("different", records);
const erroneous = (record) => judge("erroneous", [record]);
const retract = (what) => saved(session.write.retract({ id: newId(), what }));
const ask = (about, text, purpose = "question") =>
  saved(session.write.annotate({ id: newId(), text, about, purpose }));

/** Whether a judgment that still stands, and is not the person's, joins this record to another. */
async function joinedByTheMatcher(record) {
  const { judgments } = await pod.store.record(record);
  return judgments.some(
    ({ stands, verdict, by }) => stands && /Same$/.test(verdict ?? "") && by !== pod.owner,
  );
}
const oneAllergy = await recordsIn(activeAllergies.find(({ sources }) => sources > 1)?.ref);
for (const one of oneAllergy)
  if (await joinedByTheMatcher(one)) {
    await same(oneAllergy);
    break;
  }

async function sameAs(word, other) {
  const [[mine], [theirs]] = [await search(word), await search(other)];
  if (!mine || !theirs) return undefined;
  const pair = [...(await recordsIn(mine.ref)), ...(await recordsIn(theirs.ref))];
  return same(pair);
}
const joined = await sameAs("high blood pressure", "hypertension");
if (joined?.judgment) await retract(joined.judgment);
await sameAs("bronchitis", "asthma");

const neverHad = await recordsIn((await search("back pain"))[0]?.ref);
for (const one of neverHad) await erroneous(one);

// A question for the visit, about the records of an entry the person picked from a list.
const [picked] = activeAllergies;
const question = await ask(await recordsIn(picked?.ref), "Should I carry anything for this?");
if (question.annotation) await showPerson({ question: question.annotation });
```

A Same or Different names the records the person means, typically two: "the new asthma record is not the same as
the old one". Offer it per record or pair inside an entry. Never file one Different over a whole group: it overrides
the person's own Sames (a `separate` with a `from` and `to` parts one record from the others and leaves them joined). A Different wins over a Same, though a later record can rejoin them. A Same over the records
the matcher joined rests the join on the person, who never replaces or retracts the matcher's judgment.

An Erroneous record leaves every entry; one over a revision only stops it being current. The runtime gives a Same,
Different or Erroneous each member's current version as the one it was made from. A `before` and the other verdicts,
and a judgment over an import, are no part of these calls. `pod.store.record(id, { history: true })` gives
a record's revisions in order.

A retraction takes back a statement: a judgment, a note or a record. None is edited. What it takes back
stays in the pod, and `pod.store.record(id).judgments` marks a withdrawn or replaced judgment `stands: false`.

A person answers a claim, a record, with `agreed` or `declined` over it. A decline is never an
Erroneous: nothing leaves any entry for it. Of a medication record, `taking`, `stoppedTaking` or
`notSureIfTaking` says whether they take it as of the judgment's time; of an allergy record, `stillPresent`, `noLongerPresent` or
`notSureIfPresent` says whether they still have it. A later answer of one of these families by the
same person over the same records replaces the standing one: the runtime writes that, and both stay.

## When an export holds someone else's records

An export can carry another person's records, a child's, under a hospital the look lists as holding the subject's
records (`holdsSubjectsRecords`). `bringIn` claims that profile too, as it does each the import names. To ask the person of each of
`unclaimedProfiles` before any About is filed, bring in with `claim: false` and `match: false`, then file the person's answer of each.

```js
const isMine = (profile) => askPerson("Are these your records?", { profile });
async function confirmClaims(imported) {
  for (const item of await pod.store.review())
    if (imported?.unclaimedProfiles.includes(item.about) && item.answers)
      await session.write.judge({
        id: newId(),
        ...((await isMine(item.about)) ? item.answers.isMe : item.answers.notMe),
      });
  if (imported?.activity) await pod.match(imported.activity);
}

await confirmClaims(await bringIn(pickExport(), { claim: false, match: false }));
```

## The steps run separately

After the yes, `session.import` with `{ match: false }` only files, as every import does. It claims nothing, so each profile
is asked about alone. An About, that a profile is the person's, is `judge` with `verdict:
"about"` (see [Judge](#judge)), which the review item of the profile carries ready as `answers.isMe`; `bringIn` files the same
judgment for each profile, as a call of its own with its own audit record. Then `match` the import's `activity`.

A stop between the import and its `match` is made good by the pod. The next open, and the next `import`, `connect`,
`enter` or `match()`, first match each arrival no matcher run took, and the records a person claimed after their import's run. `match()` with no argument rechecks the joins the
pod holds: it takes no record of an arrival by itself.

Then offer each entry that joins more than one record, a pair at a time. File a Different over a pair the person
says no to.

```js
const fileOnly = { claim: false, match: false };
const filed = await bringIn(pickExport(), fileOnly);
for (const item of pod.store.review())
  if (
    filed?.unclaimedProfiles.includes(item.about) &&
    item.answers !== undefined &&
    (await isMine(item.about))
  )
    await session.write.judge({ id: newId(), ...item.answers.isMe });
if (filed?.activity) await pod.match(filed.activity);
```

```js
for (const { ref } of (await pod.store.entries({ limit: 500, fields: ["sources"] })).items.filter(
  ({ sources }) => sources > 1,
)) {
  const records = await recordsIn(ref);
  for (const [i, one] of records.entries())
    for (const other of records.slice(i + 1))
      if (!(await askPerson("Are these the same?", [one, other])))
        await different([one, other]);
}
```

Close the pod once the app is done with it.

```js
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
const sameExportTwice = await sampleExport("alex-rivera", "x-e2");
await loadSample("alex-rivera", "pods/alex-rivera", { through: "J1" });
const her = await openPod("pods/alex-rivera");
await showPerson((await her.store.entries({ kind: "allergy" })).items);
await showPerson(await her.look(sameExportTwice));
await her.close();
```

## The app's core

`cascade-runtime/app` is this runtime's own aid to app builders; a conforming runtime need not provide it. It is what
every screen of an app reads and writes through, with no framework: `podApi(host)`
gives each operation of the starter's app (`pods`, `entries`, `entry`, `record`, `makePod`, `unlock`, `connect`,
`bring` and the rest), each taking and giving plain JSON and refusing bad input with a `Refusal`, which it exports. In Node, `nodeHost({ folder })`
is the host whose pods are the folders in `folder`, with the reference tables beside them; in a browser the same import
gives `browserHost({ samples })`, whose pods are the IndexedDB databases. Both take `app`, the package.json's name
and version of your app, which each pod opens with; without it the API gives no session, so it refuses a bring-in and a connect record, and its other
writes say the host gives no session, so nothing is written. `remoteApi(base)` calls the same operations
at a server's `POST /api/<operation>`. Close it once, as a pod is closed. The starter is built on it: its code shows
the server, the page and the build around it.

```js
import { nodeHost, podApi } from "cascade-runtime/app";
const api = podApi(
  nodeHost({ folder: "pods", app: { name: "my-health-app", version: "1.0.0" } }),
);
const allergies = await api.entries({
  pod: "alex-rivera",
  kind: "allergy",
});
await showPerson(allergies);
await api.close();
```

## In a browser

In a browser, the same import, served with the package's `components/` beside
its `dist/`, runs every call. A pod's name names
its IndexedDB database, `cascade-pod:<name>`; `openPod(name, { from })` starts
an empty one as a copy of the pod published at the URL `from`: from its pack,
`<folder>.pack.json`, when one is published beside it, else as its `files.json`
lists it, with the `pod.json` published beside it. A plain pod keeps its
`pod.json` in its own database, `podTitle(name)` reads the title typed when
it was made (undefined where none is kept), and `deletePod(name)` deletes the pod
and its store, `cascade-store:<name>`. Its address is a name, never the page's. A browser may clear its storage,
and the pod with it. A plain pod with a kept store opens and answers the store's calls
without the engine, a 4 MB module; the first call that computes loads it, and
`warm()` loads it ahead, so it is ready when a record arrives.
A browser has no path, so `look` and `import` take the files the person picked,
each by its path: `new Map([...input.files].map((file) => [file.webkitRelativePath || file.name, file]))`
from an `<input type="file">`, with `webkitdirectory` for an export's folder.
Node takes such a map too. The first `import` loads the adapters' modules, a few megabytes each.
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
names. The pods in a folder share `.tables/` in it, which holds only the app's
state (the versions it holds and which is current, which each pod opened with).
Each version's files are kept once for the user, in a folder every app and
pods folder on the machine shares: `%LOCALAPPDATA%\cascade-runtime\tables` on
Windows, `~/Library/Application Support/cascade-runtime/tables` on macOS (inside
the container for a sandboxed app) and `$XDG_DATA_HOME/cascade-runtime/tables`,
else `~/.local/share/cascade-runtime/tables`, on Linux; `configureTables({ store })`
or `CASCADE_TABLES_STORE` names another, a test's own. An app run under Node's `--permission` must name a store, inside a folder it allows `--allow-fs-write` and `--allow-fs-read` for: the default folder is outside them, and a write there is refused. It holds only published
reference data in files named by their content, never a person's data, so
sharing it carries nothing from one app or run to another. On Node each
version's lookups are answered from a SQLite file built from its rows the first
time any process on the machine asks (`<version>.<derivation>.sqlite`), in a
worker thread, then opened to read only and held for the life of the process;
the derivation is a hash of what the file is built from, so apps pinned to
different vocabularies each keep their own beside the same rows. The package
carries the files of the versions it ships, built when it was packed, and reads
them where it is installed, to read only, so a first use on a machine builds
and copies nothing: only a version the package does not carry (a feed's update,
or a vocabulary that builds another derivation) is built into the shared folder,
and so is one whose file in the package is found damaged. Nothing is ever written
where the package is installed, so it may be signed or read-only. A browser
reads each version's rows with a listing and an index beside them. The first `openPod` in a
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
