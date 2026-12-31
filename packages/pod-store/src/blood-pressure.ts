import type { Database } from "@cascade-runtime/runtime";
import { sameTime } from "./instant.js";
import { statesNegative } from "./negatives.js";
import { long, short } from "./terms.js";

// A systolic and a diastolic blood pressure are shown as one only inside one observation or one panel, and the pod stores no
// pair: this is the vocabulary's queries/derivations/blood-pressure-pairs.rq (rule C6d), read for the versions a page shows.

const LOINC = "http://loinc.org/rdf/";
const SYSTOLIC = `${LOINC}8480-6`;
const DIASTOLIC = `${LOINC}8462-4`;
const HAS_MEMBER = short("http://purl.obolibrary.org/obo/RO_0002351");
/** A panel is a record whose current version states one of these: the names an observation, a lab result and no report carry. */
const PANEL_MARKERS = [
  "cascade:testName",
  "cascade:testCode",
  "cascade:testCodeInOtherSystem",
];
const CODES = [short(SYSTOLIC), short(DIASTOLIC)];

/**
 * Whether the current version `version` names (an SQL expression) says no: it is no result, so it pairs nothing, holds no
 * pair and stands in no other pair's way.
 */
const saysNo = (version: string): string =>
  statesNegative(
    version,
    `(SELECT held.kind FROM current shown JOIN record held ON held.iri = shown.record WHERE shown.version = ${version})`,
  );

/** One time a member states, as its statement gives it. */
interface Time {
  readonly value: string;
  readonly datatype: string;
}

/** What a member of a panel is, by its current version: whether its codes say systolic or diastolic, and its times. */
interface Member {
  systolic: boolean;
  diastolic: boolean;
  readonly times: Time[];
}

/** A pair, a systolic and the diastolic shown beside it, each by its name as the pod keeps it (a component node or a record). */
export interface Pair {
  readonly systolic: string;
  readonly diastolic: string;
}

/** The blood pressure pairs of versions: of the components of each, and of the members each names as a panel. */
export class BloodPressure {
  readonly #components;
  readonly #panels;
  readonly #members;
  readonly #others;
  readonly #current;

  constructor(db: Database) {
    this.#components = db.prepare(
      `SELECT wanted.value AS version, component.object AS node, code.object AS code
       FROM json_each(?) wanted
       CROSS JOIN other component INDEXED BY other_subject ON component.subject = wanted.value
         AND component.predicate = 'cascade:component'
       CROSS JOIN other code INDEXED BY other_subject ON code.subject = component.object
         AND code.predicate = 'cascade:testCode' AND code.object IN (?, ?)
       WHERE NOT ${saysNo("wanted.value")}`,
    );
    // The versions that state a panel's marker and name members, and each member.
    this.#panels = db.prepare(
      `SELECT wanted.value AS version, member.object AS member
       FROM json_each(?) wanted
       CROSS JOIN other member INDEXED BY other_subject ON member.subject = wanted.value
         AND member.predicate = '${HAS_MEMBER}'
       WHERE EXISTS (SELECT 1 FROM other marker INDEXED BY other_subject WHERE marker.subject = wanted.value
                     AND marker.predicate IN (${PANEL_MARKERS.map((each) => `'${each}'`).join(", ")}))
         AND NOT ${saysNo("wanted.value")}`,
    );
    // What each member's current version says of itself: a code that says systolic or diastolic, or a time.
    this.#members = db.prepare(
      `SELECT wanted.value AS member, said.predicate, said.object, said.datatype
       FROM json_each(?) wanted
       CROSS JOIN current ON current.record = wanted.value
       CROSS JOIN other said INDEXED BY other_subject ON said.subject = current.version
         AND ((said.predicate = 'cascade:testCode' AND said.object IN (?, ?))
              OR said.predicate = 'cascade:resultClinicallyRelevantTime')
       WHERE NOT ${saysNo("current.version")}`,
    );
    // The current versions, other than the panels asked about, that name a member and state a panel's marker.
    this.#others = db.prepare(
      `SELECT DISTINCT wanted.value AS member, link.subject AS version
       FROM json_each(?) wanted
       CROSS JOIN other link INDEXED BY other_value ON link.predicate = '${HAS_MEMBER}' AND link.object = wanted.value
       CROSS JOIN current ON current.version = link.subject
       WHERE EXISTS (SELECT 1 FROM other marker INDEXED BY other_subject WHERE marker.subject = link.subject
                     AND marker.predicate IN (${PANEL_MARKERS.map((each) => `'${each}'`).join(", ")}))
         AND NOT ${saysNo("link.subject")}`,
    );
    // The versions that are current and state a component or a member.
    this.#current = db.prepare(
      `SELECT DISTINCT current.version FROM other link
       CROSS JOIN current ON current.version = link.subject
       WHERE link.predicate IN ('cascade:component', '${HAS_MEMBER}')`,
    );
  }

  /** Every version that is current and states a component or a member: what `all` reads. */
  versions(): string[] {
    return this.#current.all().map((row) => String(row["version"]));
  }

  /** Every pair of the pod. */
  all(): Pair[] {
    return this.of(this.versions());
  }

  /**
   * The pairs among the components of each of these current versions, and among the members of each that is a panel: three
   * statements for the members, one for the components, whatever the number of versions.
   */
  of(versions: readonly string[]): Pair[] {
    if (versions.length === 0) return [];
    const wanted = JSON.stringify(versions);
    return [...this.#inVersions(wanted), ...this.#inPanels(wanted)];
  }

  /** A version's one systolic component and its one diastolic: no more, or none pairs. */
  #inVersions(wanted: string): Pair[] {
    const found = new Map<
      string,
      { systolic: string[]; diastolic: string[] }
    >();
    for (const row of this.#components.all(wanted, ...CODES)) {
      const of = found.get(String(row["version"])) ?? {
        systolic: [],
        diastolic: [],
      };
      found.set(String(row["version"]), of);
      (row["code"] === CODES[0] ? of.systolic : of.diastolic).push(
        String(row["node"]),
      );
    }
    return [...found.values()].flatMap(({ systolic, diastolic }) =>
      systolic.length === 1 &&
      diastolic.length === 1 &&
      systolic[0] !== diastolic[0]
        ? [{ systolic: systolic[0]!, diastolic: diastolic[0]! }]
        : [],
    );
  }

  #inPanels(wanted: string): Pair[] {
    const panels = new Map<string, string[]>();
    for (const row of this.#panels.all(wanted)) {
      const of = panels.get(String(row["version"])) ?? [];
      panels.set(String(row["version"]), of);
      of.push(String(row["member"]));
    }
    if (panels.size === 0) return [];
    const named = [...new Set([...panels.values()].flat())];
    const members = new Map<string, Member>();
    for (const row of this.#members.all(JSON.stringify(named), ...CODES)) {
      const member = String(row["member"]);
      const of = members.get(member) ?? {
        systolic: false,
        diastolic: false,
        times: [],
      };
      members.set(member, of);
      if (row["predicate"] === "cascade:testCode") {
        if (row["object"] === CODES[0]) of.systolic = true;
        else of.diastolic = true;
      } else
        of.times.push({
          value: String(row["object"]),
          datatype: long(String(row["datatype"])),
        });
    }
    const panelsOf = new Map<string, Set<string>>();
    for (const row of this.#others.all(JSON.stringify(named)))
      panelsOf.set(
        String(row["member"]),
        (panelsOf.get(String(row["member"])) ?? new Set()).add(
          String(row["version"]),
        ),
      );
    const pairs: Pair[] = [];
    for (const [version, listed] of panels) {
      const all = [...new Set(listed)];
      const bp = (member: string) => members.get(member);
      const systolics = all.filter((member) => bp(member)?.systolic);
      const diastolics = all.filter((member) => bp(member)?.diastolic);
      const shared = (member: string) =>
        [...(panelsOf.get(member) ?? [])].some((other) => other !== version);
      for (const systolic of systolics)
        for (const diastolic of diastolics) {
          if (systolic === diastolic || shared(systolic) || shared(diastolic))
            continue;
          // The panel's one of each pairs whatever their times; more than one of either is decided by the time.
          const only = systolics.length === 1 && diastolics.length === 1;
          const alone = (bp(systolic)?.times ?? []).some(
            (time) =>
              (bp(diastolic)?.times ?? []).some((other) =>
                sameTime(time, other),
              ) &&
              ![...systolics, ...diastolics].some(
                (other) =>
                  other !== systolic &&
                  other !== diastolic &&
                  (bp(other)?.times ?? []).some((each) => sameTime(time, each)),
              ),
          );
          if (only || alone) pairs.push({ systolic, diastolic });
        }
    }
    return pairs;
  }
}
