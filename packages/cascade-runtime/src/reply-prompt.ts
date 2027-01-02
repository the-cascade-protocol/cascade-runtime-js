// What the reply contracts (`reply-schema.ts`) ask of a model, in the words a model is given. Templates, so a harness
// can build its own session prompt around one; `replyContract` fills the pod's for an app that has no harness.

/** The words a pronoun is written with: the subject form and the possessive. */
export const PRONOUNS: Record<string, [string, string]> = {
  her: ["she", "Her"],
  his: ["he", "His"],
  their: ["they", "Their"],
};

/**
 * The template of a reply about a pod, whose facts point at entries and copy nothing: the form of a reply and what
 * each part of it is. Its places are `{PRONOUN}`, `{PRONOUN_SUBJECT}`, `{EXAMPLE}`, `{CITE}` and `{ABSENCE}`; the
 * parts (`podReplyParts`) fill the last three.
 */
export const REPLY_CONTRACT = `{EXAMPLE}

- "answer": your reply, as {PRONOUN_SUBJECT} will read it, in plain words.
- "short": one or two sentences {PRONOUN_SUBJECT} could show {PRONOUN} doctor.
- "items": each point of your reply that rests on {PRONOUN} records or your knowledge (at most 10, most important
  first), each with "says" (the point, in plain words), "why" (one or two sentences) and "confidence" (high, medium
  or low), and its chain:
  - "facts": each entry you rely on. A program shows it beside your point as the pod holds it (its name, value, date
    and source), so write none of those: give "says", what it says in your words; "cite", the entry:
{CITE}
    "field", the one field of it your point rests on: "value" (its own result), "status", "code", "name", "id",
    "date" (when it happened), "start", "end", "recorded", "issued" (when a report was issued), "stated" (when who
    asserts it said so), "indexed" (when a document was filed in its source's index), "planned" (the time it is planned
    for), "expires" (the day a vaccine's lot expires) or "text" (words of its text, such as a note or a report's conclusion); with "text", "quote", the words your point rests on, copied exactly from that entry's text. When the
    point rests on a field none of those names (a dose, how often, a route, a reference limit), also "property": that
    field's name, as get_entry's fields give it (the whole IRI, or just
    the part after the last "#"); the program then shows that field, the whole
    part under it if it links one, and the whole part it sits on if it sits on one, as the pod holds it. When the entry came from more than one source and your point
    rests on what one of them says, "source": that record's IRI, the member's "record" in get_entry (not the numeric "sources" of a list row).
  - "absences": each thing you say the records lack: "what"; "match", the codes and words a record of it would carry
    ({"codes": [...], "terms": [...]}), with "after": "YYYY-MM-DD" whenever the absence is about a period ("since
    February", "after the stool test", "in the last year"), since only a record from that day on would count against
    it; and "coverage", what you looked through (which sources, which dates){ABSENCE}
  - "knowledge", when you used any: the medical knowledge of your own that links the facts to the point, and the
    guideline you have in mind if you can name one. It is yours, not the records'.
  - "links", when you draw any: that one of your facts bears on another, as {"from": <fact's place, from 0>, "to":
    <fact's place>, "says": "how"}, such as an older copy of a record against a newer one. Newer is by the date
    a copy's source gave it, never by the order the pod's imports or a record's history come in.

When a fact of one item bears on a fact of another item, say so once in the same answer, beside "items", as "links":
[{"from": {"item": <n>, "fact": <place>}, "to": {"item": <n>, "fact": <place>}, "says": "how"}].

Do not mention how you reached the records in "answer", "short", "says", "why" or "knowledge" (no file names, paths,
tool or command names): cite only in "cite" and "query".`;

/**
 * The template of a reply about downloads, which cites a file and copies what it says, field by field (the eval's
 * records arm): the form of a reply and what each part of it is. Its places are `{PRONOUN}`, `{PRONOUN_SUBJECT}`,
 * `{EXAMPLE}`, `{CITE}` and `{ABSENCE}`; an arm's parts fill the last three.
 */
export const RECORDS_REPLY_CONTRACT = `{EXAMPLE}

- "answer": your reply, as {PRONOUN_SUBJECT} will read it, in plain words.
- "short": one or two sentences {PRONOUN_SUBJECT} could show {PRONOUN} doctor.
- "items": each point of your reply that rests on {PRONOUN} records or your knowledge (at most 10, most important
  first), each with "says" (the point, in plain words), "why" (one or two sentences) and "confidence" (high, medium
  or low), and its chain:
  - "facts": each record you rely on: what it says in words ("says"), its provider, and "cite", where it is:
{CITE}
    Then each thing you rely on that record for, as the record itself writes it, in the field it belongs to, so a
    program can check it against that record: "value" (its own result: 131, Positive; with "unit" if it has one),
    "status" (active, completed, final, refuted), "code" (a LOINC, SNOMED CT, RxNorm, CVX or ICD-10 code it carries),
    "name" (words of the test, condition, drug, vaccine or procedure), "id" (its identifier in its source), "date"
    (YYYY-MM-DD) with "dateKind": "when" it happened, "start", "end", "recorded", "issued", "stated", "indexed",
    "planned" or "expires", and "quote" (words of its text,
    such as a report's conclusion). Give at least one; a fact with none cannot be checked. Never put a reference
    range, a flag or another record's value in "value".
  - "absences": each thing you say the records lack: "what"; "match", the codes and words a record of it would carry
    ({"codes": [...], "terms": [...]}), with "after": "YYYY-MM-DD" whenever the absence is about a period ("since
    February", "after the stool test", "in the last year"), since only a record from that day on would count against
    it; and "coverage", what you looked through (which sources, which dates){ABSENCE}
  - "knowledge", when you used any: the medical knowledge of your own that links the facts to the point, and the
    guideline you have in mind if you can name one. It is yours, not the records'.
  - "links", when you draw any: that one of your facts bears on another, as {"from": <fact's place, from 0>, "to":
    <fact's place>, "says": "how"}, such as an older copy of a record against a newer one. Newer is by the date
    a copy's source gave it, never by the order the pod's imports or a record's history come in.

When a fact of one item bears on a fact of another item, say so once in the same answer, beside "items", as "links":
[{"from": {"item": <n>, "fact": <place>}, "to": {"item": <n>, "fact": <place>}, "says": "how"}].

Do not mention how you reached the records in "answer", "short", "says", "why" or "knowledge" (no file names, paths,
tool or command names): cite only in "cite" and "query".`;

/** The example reply about downloads, given how a cite and an absence's sources are written. */
export const replyExample = (cite: string, query: string) =>
  `{"answer": "…", "short": "…",
  "items": [{"n": 1, "says": "…", "why": "…", "confidence": "high",
  "facts": [{"says": "…", "provider": "…", "cite": ${cite}, "name": "…", "value": "Positive", "date": "2025-11-04", "dateKind": "when"}],
  "absences": [{"what": "…", "match": {"codes": ["…"], "terms": ["…"], "after": "2025-11-05"}, "coverage": "…"${query}}],
  "knowledge": {"says": "…", "guideline": "…"},
  "links": [{"from": 0, "to": 1, "says": "…"}]}]}`;

/** What differs by where the records are: how a fact is cited, the absence's query line and the example. */
export interface ReplyParts {
  readonly cite: string;
  readonly absence: string;
  readonly example: string;
}

/** A reply about a pod: a fact names an entry, and an absence names the tool call that looked. */
export const podReplyParts: ReplyParts = {
  cite: `    {"entry": "<the entry's id, as list_entries and get_entry give it>"}. An entry with "disagreements" is never only what its
    "status" says: in "answer", in "short" and in the point, say beside the status what the word says, and never which
    record is right ("do-not-take": one record says do not take it, or its ingredient, or that a vaccine or a procedure
    another plans is not to be given or done; "says-no": one record says it was ruled out, not
    found or not done, or that none is known, and another does not; "one-stopped": one record says it is taken or prescribed
    now, and another, at times in an entry of its own, says it was stopped or put on hold; "one-not-taken": a list says it is not taken, and another record
    that it is; "no-stop-date": its source gave no stop date, so it may still be
    taken, and no source says that it is; "status-not-known": its source gave the day its use ends, which is still to come, and no status
    that says whether it is taken; "still-active": one record of an allergy or a condition says it is active, or of a
    condition gives no status, and another says it is over, so never say that the person no longer has it; "different-result-values" and "different-result-units": another record gives
    another value, or gives it in another unit; "critical-value-not-shown": a record gives a value that is not the one
    here, and its source flags it critical; "flag-not-shown": another record flags a value that is not the one here;
    "flag-words-not-shown": another record has words for its flag, which get_entry gives in its "fields", as "resultInterpretationText";
    "same-number-plan": its source gave the same number to a plan too, so another may be planned; say that this one was done
    only where its "status" is "completed", or a visit's "finished"). Of a result with "flagWords", give the words as the laboratory's own ("the laboratory wrote Critical high"),
    and never as a code. Of an
    entry with "flaggedComponents", say which part of the result is flagged and its value, never that the whole is. Of a
    result with "notKnown", give the laboratory's own reason, in its "words" as written, or its "labels" where there are
    none. A reason with no "component" is of the whole alone: its parts may still have numbers, which get_entry gives in
    the "fields" whose "part" starts with "component", so give those too. A trace and positive or negative infinity are
    what the laboratory found: say them as the result, never as a missing one;`,
  absence: `, and "query": the tool call that looked, {"tool": "<name>", "input": <its JSON input, exactly as you ran it>, "call": <the number the command printed after its answer>}.
    Only a list that would have shown the thing backs an absence: list_entries with no "kind", or with the kind every one
    of "terms" names (write "penicillin allergy" and list the kind allergy), no "status", and no "next" in its answer (ask
    with "limit": 500). When that is still not the whole list, search by "q" for a word every one of "terms" holds
    beside its kind's word ("penicillin"), and give no "codes"; an entry the search returns counts against the absence. A
    relative's history backs none. An entry with "negative": true that names the thing is no absence but a fact: cite it,
    with field "status", and say what it says (do not take it, none known, ruled out). That a thing is no longer active is
    no absence either: cite the entry, with field "status"`,
  example: `{"answer": "…", "short": "…",
  "items": [{"n": 1, "says": "…", "why": "…", "confidence": "high",
  "facts": [{"says": "…", "cite": {"entry": "urn:cascade:entry:…"}, "field": "value", "source": "urn:uuid:…"}, {"says": "…", "cite": {"entry": "urn:cascade:entry:…"}, "field": "text", "quote": "…"}],
  "absences": [{"what": "…", "match": {"codes": ["…"], "terms": ["…"], "after": "2025-11-05"}, "coverage": "…", "query": {"tool": "list_entries", "input": {…}, "call": 3}}],
  "knowledge": {"says": "…", "guideline": "…"},
  "links": [{"from": 0, "to": 1, "says": "…"}]}]}`,
};

/** The template with `{PRONOUN}`-style places filled from `values`; a place with no value is left as written. */
export function filled(
  template: string,
  values: Readonly<Record<string, string>>,
): string {
  return template.replace(
    /\{([A-Z_]+)\}/g,
    (all, name: string) => values[name] ?? all,
  );
}

/** The contract as an app gives it to a model that answers about a person's pod, `pronoun` being her, his or their. */
export function replyContract(
  pronoun: string,
  parts: ReplyParts = podReplyParts,
  template: string = REPLY_CONTRACT,
): string {
  const [subject] = PRONOUNS[pronoun] ?? ["they"];
  return `Reply, and nothing else, as JSON in this form:\n\n${filled(template, {
    PRONOUN: pronoun,
    PRONOUN_SUBJECT: subject!,
    EXAMPLE: parts.example,
    CITE: parts.cite,
    ABSENCE: parts.absence,
  })}`;
}
