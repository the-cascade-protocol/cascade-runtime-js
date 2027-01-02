import {
  type FieldRow,
  type Fields,
  type Held,
  negativesOf,
  shownCode,
} from "./citations.js";
import { type Act, readsAsHad, saysNo } from "./says-no.js";

/** A field of an entry or of one of its parts, as the pod holds it. */
export interface HeldField {
  readonly name: string;
  readonly value: string;
  /** The fact's label for the value, when it has one: a code's display. */
  readonly label?: string;
  /** On a request not to do it (`doNotPerform`): what it is of, when that is no medicine. */
  readonly of?: Act;
}

/** A part of an entry as the pod holds it, with the parts beneath it. */
export interface HeldPart {
  /** The way to the part from the member's values, as the facts' `part`s write it (`facts()` gives a node nested under a node, a dose quantity under a dosage, its own rows on this way): the local name of each link from the member's values, no number, a slash between: `structuredDosage/dosageDoseQuantity`. Two dosages of one record share it; their nodes tell them apart. */
  readonly part: string;
  readonly fields: readonly HeldField[];
  readonly parts?: readonly HeldPart[];
}

/**
 * What the pod holds of one field of an entry (`fields` is that field alone), or of one part of it with the parts beneath
 * it, the way the pod holds it and never worded. Records that hold exactly the same are one item, each of them in
 * `records` and each source of them in `sources` by its record's IRI; two records that differ are two items, so one
 * record's schedule is never shown with another's dose. Items come by record, then by part, so an app groups the
 * dosages of one record by `records`.
 */
export interface HeldItem {
  /** The member records that state it, by IRI, in order; none for a value of the entry as a whole. */
  readonly records: readonly string[];
  /** The same IRIs as `records`, the reply's sources of the value; none for a value of the entry as a whole. */
  readonly sources: readonly string[];
  readonly part?: string;
  readonly fields: readonly HeldField[];
  readonly parts?: readonly HeldPart[];
  /** Whose value this is, on an item of a family history: the relative's relationship. It is never the person's. */
  readonly relative?: string;
}

type Content = Omit<HeldItem, "sources" | "records">;
type Stated = {
  content: Content;
  source: string | undefined;
  record: string | undefined;
};

const byName = (a: HeldField, b: HeldField) =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

/** Contents joined to the records and sources that state them, one item for each different content, by record and then by part. */
function joined(stated: readonly Stated[]): HeldItem[] {
  const items = new Map<
    string,
    { content: Content; sources: Set<string>; records: Set<string> }
  >();
  for (const { content, source, record } of stated) {
    const key = JSON.stringify(content);
    const item = items.get(key) ?? {
      content,
      sources: new Set<string>(),
      records: new Set<string>(),
    };
    items.set(key, item);
    if (source !== undefined) item.sources.add(source);
    if (record !== undefined) item.records.add(record);
  }
  return [...items.values()]
    .map(({ content, sources, records }) => ({
      records: [...records].sort(),
      // Sources are record IRIs, so IRI order.
      sources: [...sources].sort(),
      ...content,
    }))
    .sort(
      (a, b) =>
        (a.records[0] ?? "").localeCompare(b.records[0] ?? "") ||
        byWay(a.part ?? "", b.part ?? "") ||
        JSON.stringify(a).localeCompare(JSON.stringify(b)),
    );
}

const fieldOf = ({ name, value, label, of }: FieldRow): HeldField => ({
  name,
  value,
  ...(label === undefined ? {} : { label }),
  ...(of === undefined ? {} : { of }),
});

/**
 * The items of the rows a fact that names a `property` rests on: a row of the entry's own is an item of its own, and the
 * rows of a part are one item with the parts beneath it, for each record, so what a record states is never mixed with
 * what another does.
 */
export function heldItems(
  rows: readonly FieldRow[],
  sourceOf: (record: string | undefined) => string | undefined,
): HeldItem[] {
  type Node = {
    part: string;
    /** The node's IRI when the facts give it, else its part: what tells a part from another of the same way. */
    id: string;
    onNode: boolean;
    fields: HeldField[];
    parts: Node[];
  };
  const nodes = new Map<string, Node>();
  const roots: { node: Node; record: string | undefined }[] = [];
  const own: Stated[] = [];
  for (const row of rows) {
    if (row.part === undefined) {
      own.push({
        content: { fields: [fieldOf(row)] },
        source: sourceOf(row.record),
        record: row.record,
      });
      continue;
    }
    const id = row.node ?? row.part;
    const key = `${row.record ?? ""}\n${id}`;
    let node = nodes.get(key);
    if (node === undefined) {
      node = {
        part: row.part,
        id,
        onNode: row.node !== undefined,
        fields: [],
        parts: [],
      };
      nodes.set(key, node);
    }
    node.fields.push(fieldOf(row));
  }
  /** The node a node hangs from: the longest other node of the record whose IRI the node's begins with (cascade:NestedNodeNamingRule, N3), else by the way. */
  const parentOf = (node: Node, record: string): Node | undefined => {
    if (node.onNode) {
      let found: Node | undefined;
      for (const [key, other] of nodes)
        if (
          other !== node &&
          other.onNode &&
          key.startsWith(`${record}\n`) &&
          node.id.startsWith(`${other.id}-`) &&
          (found === undefined || other.id.length > found.id.length)
        )
          found = other;
      return found;
    }
    const above = node.part.lastIndexOf("/");
    return above === -1
      ? undefined
      : nodes.get(`${record}\n${node.part.slice(0, above)}`);
  };
  /**
   * The node above one that nothing states a value of, which the node's name gives (N3: the parent's name, a hyphen, the
   * link's name in kebab case, a hyphen and a hash), so that a dose quantity under a dosage that states nothing but it is
   * a part of that dosage and not an item of its own.
   */
  const unstated = (node: Node, record: string): Node | undefined => {
    const above = node.part.lastIndexOf("/");
    if (above === -1 || !node.onNode) return undefined;
    const step = `-${last(node.part)
      .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
      .toLowerCase()}-`;
    const at = node.id.lastIndexOf(step);
    if (at <= 0) return undefined;
    const made: Node = {
      part: node.part.slice(0, above),
      id: node.id.slice(0, at),
      onNode: true,
      fields: [],
      parts: [],
    };
    nodes.set(`${record}\n${made.id}`, made);
    return made;
  };
  for (const [key, node] of nodes) {
    const record = key.slice(0, key.indexOf("\n"));
    const parent = parentOf(node, record) ?? unstated(node, record);
    if (parent === undefined)
      roots.push({ node, record: record === "" ? undefined : record });
    else parent.parts.push(node);
  }
  const content = ({ part, fields, parts }: Node): HeldPart => ({
    part,
    fields: [...fields].sort(byName),
    ...(parts.length === 0
      ? {}
      : {
          parts: [...parts]
            .sort((a, b) => byWay(a.part, b.part) || byWay(a.id, b.id))
            .map(content),
        }),
  });
  return joined([
    ...own,
    ...roots.map(({ node, record }) => ({
      content: content(node),
      source: sourceOf(record),
      record,
    })),
  ]);
}

const byWay = (a: string, b: string) =>
  a.localeCompare(b, "en", { numeric: true });

/** The items of what a pod holds of an entry as one kind of field, a field of the entry for each different value. */
export function heldValues(
  held: readonly Held[],
  kind: keyof Fields,
  sourceOf: (record: string | undefined) => string | undefined,
): HeldItem[] {
  return joined(
    held.flatMap(({ kind: its, name, value, label, record }) =>
      its !== kind || name === undefined
        ? []
        : [
            {
              content: { fields: [fieldOf({ name, value, label })] },
              source: sourceOf(record),
              record,
            },
          ],
    ),
  );
}

/**
 * `items`, what the pod holds of a field, with what says no before them: each statement by which a record of theirs says
 * it (every record's, when they are none's), so no field of such a record is read as something the person has. A status
 * that would say they have it is left out. `rows` are the entry's own.
 */
export function withNegatives(
  items: readonly HeldItem[],
  rows: readonly FieldRow[],
  sourceOf: (record: string | undefined) => string | undefined,
): HeldItem[] {
  const all = negativesOf(rows);
  if (all.length === 0) return [...items];
  const any =
    items.length === 0 || items.some(({ records }) => records.length === 0);
  const stating = new Set(items.flatMap(({ records }) => records));
  const negatives = heldItems(
    all.filter(
      ({ record }) => any || record === undefined || stating.has(record),
    ),
    sourceOf,
  );
  const no = new Set(all.map(({ record }) => record));
  const said = new Set(negatives.map((item) => JSON.stringify(item)));
  return [
    ...negatives,
    ...items.filter(
      (item) =>
        !said.has(JSON.stringify(item)) &&
        !(
          item.part === undefined &&
          item.fields.every(readsAsHad) &&
          item.records.every((record) => no.has(record))
        ),
    ),
  ];
}

/** Whether an item is a statement by which its records say no: do not take, none known, disproven. */
export const heldSaysNo = (item: Pick<HeldItem, "part" | "fields">): boolean =>
  item.part === undefined && item.fields.some((it) => saysNo(it) !== undefined);

/**
 * The fields a reader is told in other words than their names: a date by what it is, and no more than that. A time a
 * medication's statement is about may be one to come, so it is never worded as a time the medicine was taken.
 */
const READ_AS: Readonly<Record<string, string>> = {
  statusChangedTime: "status as of",
  plannedTime: "planned for",
  noteOrDocumentDate: "written",
  noteOrDocumentIndexedDate: "indexed",
  variantInterpretationDate: "effective",
  dispenseHandedOverTime: "handed over",
  dispensePreparedTime: "prepared",
  medicationUseTime: "statement is about",
};

/** The words of a field: `READ_AS`'s, else of its name, `dispenseDaysSupply` being "dispense days supply". */
const words = (name: string) =>
  READ_AS[name] ?? name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const last = (part: string) => part.slice(part.lastIndexOf("/") + 1);

/**
 * A value as a person reads it: by its label and then its code when it has a label, else as a code. A report a procedure
 * names, and a document one replaces or adds to, is read by its label alone, which may say the pod does not hold it.
 */
const NAMED_BY_LABEL = ["procedureReport", "replaces", "appends"];
const valueOf = ({ name, value, label }: HeldField) =>
  label === undefined
    ? (shownCode(value) ?? value)
    : NAMED_BY_LABEL.includes(name ?? "")
      ? label
      : `${label} (${shownCode(value) ?? value})`;

const COMPARATORS: Readonly<Record<string, string>> = {
  "<": "less than",
  "<=": "at most",
  ">=": "at least",
  ">": "more than",
};
const QUANTITY = [
  "writtenValue",
  "decimalValue",
  "quantityComparator",
  "unitText",
  "ucumUnit",
];

/** The fields of a part split into its quantity, worded, and what is left: the number as written, its comparator before it, its unit as the source shows it. */
function quantityOf(fields: readonly HeldField[]): {
  quantity?: string;
  rest: HeldField[];
} {
  const first = (name: string) => fields.find((it) => it.name === name);
  const used = new Set(
    QUANTITY.flatMap((name) => {
      const it = first(name);
      return it === undefined ? [] : [it];
    }),
  );
  if (used.size === 0) return { rest: [...fields] };
  const comparator = first("quantityComparator")?.value;
  const shown = [
    comparator === undefined
      ? undefined
      : (COMPARATORS[comparator] ?? comparator),
    (first("writtenValue") ?? first("decimalValue"))?.value,
    (first("unitText") ?? first("ucumUnit"))?.value,
  ].filter((it) => it !== undefined);
  return {
    quantity: shown.join(" "),
    rest: fields.filter((it) => !used.has(it)),
  };
}

const TIME = new Map([
  ["s", "second"],
  ["min", "minute"],
  ["h", "hour"],
  ["d", "day"],
  ["wk", "week"],
  ["mo", "month"],
  ["a", "year"],
]);

/** A part's own fields as words, its quantity first. */
const fieldsIn = (fields: readonly HeldField[]): string[] => {
  const { quantity, rest } = quantityOf(fields);
  return [
    ...(quantity === undefined ? [] : [quantity]),
    ...rest.flatMap((it) =>
      // A participant's link to the pod's own record says nothing to a person: its name is written beside it.
      PARTICIPANT_RECORDS.includes(it.name ?? "") && it.label === undefined
        ? []
        : [`${words(it.name)} ${valueOf(it)}`],
    ),
  ];
};

/** The fields of a participant whose value is the name of a record. */
const PARTICIPANT_RECORDS = [
  "participantPractitioner",
  "participantOrganization",
];

/** A dosage's route as one segment: its label when a code has one, else "route", then every code it is given in. */
function routeIn(
  fields: readonly HeldField[],
  taken: Set<HeldField>,
): string[] {
  const routes = fields.filter(
    (it) =>
      it.name === "dosageRouteCode" ||
      it.name === "dosageRouteCodeInOtherSystem",
  );
  if (routes.length === 0) return [];
  for (const it of routes) taken.add(it);
  const codes = routes
    .map((it) =>
      it.name === "dosageRouteCode"
        ? (shownCode(it.value) ?? it.value)
        : `${it.value} in another code system`,
    )
    .join(" / ");
  const label = routes.find((it) => it.label !== undefined)?.label;
  return [label === undefined ? `route ${codes}` : `${label} (${codes})`];
}

/** A dosage as one line: its dose, its schedule, its route, its bounds, and anything else it holds. */
function dosageIn(part: Pick<HeldPart, "fields" | "parts">): string {
  const taken = new Set<HeldField>();
  const take = (name: string) => {
    const it = part.fields.find(
      (field) => field.name === name && !taken.has(field),
    );
    if (it !== undefined) taken.add(it);
    return it;
  };
  const written = new Map<string, string>();
  const dose: string[] = [];
  const beneath: string[] = [];
  for (const child of part.parts ?? []) {
    const name = last(child.part);
    const property = child.fields.find(
      (it) => it.name === "paddedDateTimeProperty",
    );
    if (name === "dosageDoseQuantity") dose.push(...fieldsIn(child.fields));
    else if (name === "paddedDateTime" && property !== undefined) {
      // The padded time's node names the bound it pads and holds the time as the source wrote it.
      const as = child.fields.find((it) => it.name === "timeAsWritten");
      if (as !== undefined)
        written.set(property.value.split(/[#/]/).pop() ?? "", as.value);
      beneath.push(
        ...fieldsIn(child.fields.filter((it) => it !== as && it !== property)),
      );
    } else beneath.push(...heldInWords(child));
  }
  const frequency = take("dosageRepeatFrequency")?.value;
  const period = take("dosageRepeatPeriod")?.value;
  const unit = take("dosageRepeatPeriodUnit")?.value;
  const unitWords =
    unit === undefined
      ? undefined
      : `${TIME.get(unit) ?? unit}${period !== undefined && Number(period) !== 1 && TIME.has(unit) ? "s" : ""}`;
  const schedule =
    frequency !== undefined && period !== undefined && unitWords !== undefined
      ? [`${frequency} per ${period} ${unitWords}`]
      : [
          ...(frequency === undefined ? [] : [`frequency ${frequency}`]),
          ...(period === undefined
            ? []
            : [
                `period ${period}${unitWords === undefined ? "" : ` ${unitWords}`}`,
              ]),
          ...(period === undefined && unitWords !== undefined
            ? [`period unit ${unitWords}`]
            : []),
        ];
  const route = routeIn(part.fields, taken);
  const bounds = [
    // The planned start of the dosage, never a day the medicine was started.
    ["dosageBoundsPeriodStart", "planned from"],
    // The planned end of the dosage, never a day it was stopped.
    ["dosageBoundsPeriodEnd", "planned through"],
  ].flatMap(([name, say]) => {
    const it = take(name!);
    return it === undefined ? [] : [`${say} ${written.get(name!) ?? it.value}`];
  });
  const rest = fieldsIn(part.fields.filter((it) => !taken.has(it)));
  const said = [...dose, ...schedule, ...route, ...bounds, ...rest, ...beneath];
  return `Dosage: ${said.length === 0 ? "nothing stated" : said.join(" · ")}`;
}

/** A reaction as one line: its signs and symptoms, its severity, and then anything else it holds. */
function reactionIn(part: Pick<HeldPart, "fields" | "parts">): string {
  const taken = new Set<HeldField>();
  const all = (name: string) => {
    const found = part.fields.filter((field) => field.name === name);
    for (const it of found) taken.add(it);
    return found;
  };
  const texts = all("reactionManifestationText");
  const severity = all("reactionSeverity")[0];
  const coded = all("reactionSeverityCode")[0];
  const written = new Map<string, string>();
  const beneath: string[] = [];
  for (const child of part.parts ?? []) {
    const property = child.fields.find(
      (it) => it.name === "paddedDateTimeProperty",
    );
    const as = child.fields.find((it) => it.name === "timeAsWritten");
    if (
      last(child.part) === "paddedDateTime" &&
      property !== undefined &&
      as !== undefined
    ) {
      written.set(property.value.split(/[#/]/).pop() ?? "", as.value);
      beneath.push(
        ...fieldsIn(child.fields.filter((it) => it !== as && it !== property)),
      );
    } else beneath.push(...heldInWords(child));
  }
  const onset = part.fields.find((it) => it.name === "onsetDate");
  if (onset !== undefined) taken.add(onset);
  const description = all("reactionDescription").map((it) => it.value);
  const notes = all("addedNoteText").map((it) => `note ${it.value}`);
  const head = [
    ...texts.map((it) => it.value),
    ...(severity !== undefined
      ? [severity.value]
      : coded === undefined
        ? []
        : ["severity not ranked"]),
  ];
  const said = [
    ...(head.length === 0 ? [] : [head.join(", ")]),
    ...(onset === undefined
      ? []
      : [`onset ${written.get("onsetDate") ?? onset.value}`]),
    ...description.map((it) => `description ${it}`),
    ...notes,
    // A severity code is given only where no word ranks it: beside a word it is noise, and "severity not ranked" needs it.
    ...fieldsIn(
      part.fields.filter(
        (it) => !taken.has(it) || (it === coded && severity === undefined),
      ),
    ),
    ...beneath,
  ];
  return `Reaction: ${said.length === 0 ? "nothing stated" : said.join(" · ")}`;
}

/** The number and unit of a bound part, each as the source wrote it (a unit as it shows it, else its UCUM code). */
function boundOf(
  part: HeldPart | undefined,
): { at: string; unit?: string } | undefined {
  if (part === undefined) return undefined;
  const first = (name: string) =>
    part.fields.find((it) => it.name === name)?.value;
  const at = first("writtenValue") ?? first("decimalValue");
  if (at === undefined) return undefined;
  const unit = first("unitText") ?? first("ucumUnit");
  return unit === undefined ? { at } : { at, unit };
}

/**
 * A reference range as one line: its type (a code as the source gives it, else its type text), then its text when it
 * states one, else its bounds with their units, then the population and the age it is for when it states them, and
 * anything else it holds.
 */
function rangeIn(part: Pick<HeldPart, "fields" | "parts">): string {
  const taken = new Set<HeldField>();
  const all = (...names: string[]) => {
    const found = part.fields.filter((field) => names.includes(field.name));
    for (const it of found) taken.add(it);
    return found;
  };
  const codes = all("referenceRangeTypeCode").map((it) =>
    it.value.slice(it.value.lastIndexOf("/") + 1),
  );
  const others = all("referenceRangeTypeCodeInOtherSystem").map(
    (it) => it.value,
  );
  const typeText = all("referenceRangeTypeText").map((it) => it.value);
  const type = [...codes, ...others, ...typeText].join(" / ");
  const text = all("referenceRangeText")[0]?.value;
  const people = all(
    "referenceRangeAppliesToCode",
    "referenceRangeAppliesToCodeInOtherSystem",
    "referenceRangeAppliesToText",
  ).map(valueOf);
  const children = part.parts ?? [];
  const child = (name: string) => children.find((it) => last(it.part) === name);
  const low = boundOf(child("referenceRangeLow"));
  const high = boundOf(child("referenceRangeHigh"));
  const ageLow = boundOf(child("referenceRangeAgeLow"));
  const ageHigh = boundOf(child("referenceRangeAgeHigh"));
  const shown = new Set(
    [
      ["referenceRangeLow", low],
      ["referenceRangeHigh", high],
      ["referenceRangeAgeLow", ageLow],
      ["referenceRangeAgeHigh", ageHigh],
    ].flatMap(([name, it]) =>
      it === undefined ? [] : [child(name as string)],
    ),
  );
  const span = (
    from: { at: string; unit?: string } | undefined,
    to: { at: string; unit?: string } | undefined,
  ) => {
    const join = (it: { at: string; unit?: string }) =>
      it.unit === undefined ? it.at : `${it.at} ${it.unit}`;
    if (from !== undefined && to !== undefined)
      return from.unit === to.unit
        ? `${from.at} to ${join(to)}`
        : `${join(from)} to ${join(to)}`;
    if (from !== undefined) return `at least ${join(from)}`;
    return to === undefined ? undefined : `at most ${join(to)}`;
  };
  const bounds = text === undefined ? span(low, high) : undefined;
  const age = span(ageLow, ageHigh);
  const head = [type, text ?? bounds].filter(
    (it) => it !== undefined && it !== "",
  );
  const said = [
    ...(head.length === 0 ? [] : [head.join(" ")]),
    ...(people.length === 0 ? [] : [`for ${people.join(", ")}`]),
    ...(age === undefined ? [] : [`age ${age}`]),
    ...fieldsIn(part.fields.filter((it) => !taken.has(it))),
    ...children.filter((it) => !shown.has(it)).flatMap(heldInWords),
  ];
  return `Reference range: ${said.length === 0 ? "nothing stated" : said.join(" · ")}`;
}

/**
 * A component of a lab result's or an observation's version as one line: what it observed, then its value with its unit (a
 * quantity as the source wrote it, else its text), the codes of a coded value, its interpretation, and anything else it holds.
 */
function componentIn(part: Pick<HeldPart, "fields" | "parts">): string {
  const taken = new Set<HeldField>();
  const all = (...names: string[]) => {
    const found = part.fields.filter((field) => names.includes(field.name));
    for (const it of found) taken.add(it);
    return found;
  };
  const name = all("testName")[0]?.value;
  const codes = all("testCode").map(valueOf);
  const otherCodes = all("testCodeInOtherSystem").map((it) => it.value);
  const text = all("resultValueText")[0]?.value;
  const textUnit = all("resultUnitText")[0]?.value;
  const [stated] = all(
    "resultValueBoolean",
    "resultValueDateTime",
    "resultValueTimeOfDay",
  );
  const start = all("resultValuePeriodStart")[0]?.value;
  const end = all("resultValuePeriodEnd")[0]?.value;
  const answers = all("resultValueCode").map(valueOf);
  const flags = all("resultInterpretationCode").map(valueOf);
  all("resultValueKind");
  const children = part.parts ?? [];
  const quantity = children.find((it) => last(it.part) === "resultQuantity");
  const quantified =
    quantity === undefined ? undefined : quantityOf(quantity.fields);
  const shown = new Set(
    quantity === undefined || quantified?.quantity === undefined
      ? []
      : [quantity],
  );
  const period = [
    ...(start === undefined ? [] : [`from ${start}`]),
    ...(end === undefined ? [] : [`to ${end}`]),
  ].join(" ");
  const value =
    quantified?.quantity ??
    (stated === undefined ? undefined : valueOf(stated)) ??
    (period === "" ? undefined : period) ??
    (text === undefined
      ? undefined
      : textUnit === undefined
        ? text
        : `${text} ${textUnit}`);
  const said = [
    ...(value === undefined ? [] : [value]),
    ...answers.map((it) => `code ${it}`),
    ...flags.map((it) => `flag ${it}`),
    ...fieldsIn(part.fields.filter((it) => !taken.has(it))),
    ...children.filter((it) => !shown.has(it)).flatMap(heldInWords),
  ];
  const head = name ?? ([...codes, ...otherCodes].join(" / ") || "Component");
  return `${head}: ${said.length === 0 ? "nothing stated" : said.join(" · ")}`;
}

/**
 * A sampled series as one line: the time between its samples, never called its period, and the unit of its values. Its
 * trace is not drawn, and one its source did not send is said not to be there.
 */
function sampledIn(part: Pick<HeldPart, "fields" | "parts">): string {
  const first = (name: string) =>
    part.fields.find((field) => field.name === name)?.value;
  const interval = first("sampleIntervalMilliseconds");
  const lower = first("sampledDataLowerLimit");
  const upper = first("sampledDataUpperLimit");
  const children = part.parts ?? [];
  const origin = children.find((it) => last(it.part) === "sampledDataOrigin");
  const zero =
    origin === undefined ? undefined : quantityOf(origin.fields).quantity;
  const said = [
    ...(interval === undefined ? [] : [`${interval} ms between samples`]),
    ...(zero === undefined ? [] : [`measured from ${zero}`]),
    ...(lower === undefined ? [] : [`no lower than ${lower}`]),
    ...(upper === undefined ? [] : [`no higher than ${upper}`]),
    ...(first("sampledDataValues") === undefined
      ? ["the trace was not sent"]
      : []),
  ];
  return `A sampled series${said.length === 0 ? "" : `: ${said.join(" · ")}`}`;
}

/** An image or other media of a report as one line: what its source says of it, and where it is. */
function mediaIn(part: Pick<HeldPart, "fields">): string {
  const said = ["mediaComment", "mediaLink"].flatMap((name) =>
    part.fields.filter((field) => field.name === name).map(valueOf),
  );
  return `Media: ${said.length === 0 ? "nothing stated" : said.join(" · ")}`;
}

/**
 * An item as a person reads it, without its sources: the lines to show, a part with the parts beneath it. A dosage is
 * one line, its dose as the source wrote it with its comparator in words ("at most 2 tablet"), its schedule as "3 per 1
 * day", its route and its bounds; any other quantity is its number, comparator and unit together; any other field is
 * its name in words and its value, by label and then code. A field it has no wording for is shown as its name and value,
 * never dropped. Each line of a relative's item begins with the relationship. A statement by which its record says no
 * reads as that ("Do not take: …", "None known: …"). The time a status was changed reads as the day the status is as of, never as a stop date.
 */
export function heldInWords(
  item: Pick<HeldItem, "part" | "fields" | "parts" | "relative">,
): string[] {
  const { relative, ...own } = item;
  const lines = wordsOfItem(own);
  return relative === undefined ||
    item.fields.some((it) => it.name.startsWith("relationshipToSubject"))
    ? lines
    : lines.map((line) => `${relative}: ${line}`);
}

function wordsOfItem(
  item: Pick<HeldItem, "part" | "fields" | "parts">,
): string[] {
  if (item.part === undefined)
    return item.fields.map(
      (it) =>
        saysNo(it, (value) => shownCode(value) ?? value) ??
        (it.name === "RO_0002351"
          ? `Member: ${valueOf(it)}`
          : `${capital(words(it.name))}: ${valueOf(it)}`),
    );
  const name = last(item.part);
  if (name === "structuredDosage") return [dosageIn(item)];
  if (name === "reaction") return [reactionIn(item)];
  if (name === "referenceRange") return [rangeIn(item)];
  if (name === "component") return [componentIn(item)];
  if (name === "sampledData") return [sampledIn(item)];
  if (name === "media") return [mediaIn(item)];
  const own = fieldsIn(item.fields);
  // A dose quantity met alone is still what a dosage says: one wording for both.
  const label = name === "dosageDoseQuantity" ? "dosage" : words(name);
  return [
    ...(own.length === 0 ? [] : [`${capital(label)}: ${own.join(" · ")}`]),
    ...(item.parts ?? []).flatMap(heldInWords),
  ];
}
