// What `look` answers of an export's index (api/look.schema.json): its sources, and asked for them, each source's
// patients, each held against the profiles counted as the subject's (cascade-vocabulary runtime/matcher.feature, M2b).
import {
  type IndexEntry,
  type ListedName,
  pickedName,
} from "@cascade-runtime/runtime";

/** Whether a file's patient is the subject (M2b). */
export type PatientMatch = "same" | "different" | "unknown";

/** A patient a source's files are about, as its import would write its profile's version. */
export interface LookedPatient {
  readonly name?: string;
  /** Each name the file gives, where none of them is the person's one name. */
  readonly names?: readonly ListedName[];
  readonly birthDate?: string;
  readonly matches: PatientMatch;
}

/** A source of an export or a download: a hospital's FHIR server, or a document's custodian. */
export interface ExportSource {
  /** Where the export says the records came from: the hospital, or the document's custodian. */
  readonly name?: string;
  /** A FHIR source's server base URL, normalised as an adapter does. */
  readonly server?: string;
  /** The software the files say made the records, as the first of them that names one writes it. */
  readonly system?: string;
  /** How many of each kind, as the adapter that imports the files would make them. */
  readonly records: Readonly<Record<string, number>>;
  /** How many entries each section holds, by its title, where the source has sections. */
  readonly sections?: Readonly<Record<string, number>>;
  /** Each time a record was received, in UTC, once each, in order. */
  readonly received: readonly string[];
  /** The date each document that gives no time it was received says it was made on, once each, in order. */
  readonly created: readonly string[];
  /**
   * The pod holds the subject's records from that server or, for a source with none, from a document whose author is
   * the source.
   */
  readonly holdsSubjectsRecords: boolean;
  /** Only when patients are asked: each patient the source's files are about, once each, in the order they first name them. */
  readonly patients?: readonly LookedPatient[];
}

export interface LookOptions {
  /** Names each source's patients; left out or false, no source names any. */
  readonly patients?: boolean;
  /**
   * Answers files the import would not read as an `UnreadFile`, in place of refusing the look; left out or false, the
   * look is refused, as before.
   */
  readonly unread?: boolean;
}

/** Why the import would not read a file: it stops before its end, as a download cut off does; or no importer reads it. */
export type Unread = "ends-partway" | "read-by-no-importer";

/** What `look` answers of each source of the files, or asked for unread, of a file the import would not read. */
export type Looked = ExportSource | UnreadFile;

/** A file the import would not read, so nothing of the files comes in. */
export interface UnreadFile {
  /** Its path within the files, a file of a zip by the zip's name, a slash and its path in the zip. */
  readonly file: string;
  readonly unread: Unread;
}

/** A profile counted as a subject's, by the name and date of birth its current version holds (`subjects`). */
export interface CountedProfile {
  readonly name: string | null;
  readonly birthDate: string | null;
}

/** The profiles `subjects` counts as a subject's, of every subject of the pod. */
export function countedProfiles(
  subjects: readonly {
    readonly profiles: readonly (CountedProfile & {
      readonly counted: boolean;
    })[];
  }[],
): CountedProfile[] {
  return subjects.flatMap(({ profiles }) =>
    profiles.filter(({ counted }) => counted),
  );
}

/** A name decomposed, its combining marks dropped, case-folded, and every character not a letter or a digit dropped. */
function folded(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
}

/** A date of birth's year, month and day, as far as it is written: a time by its day, an offset dropped. */
function partsOf(birthDate: string): readonly string[] | undefined {
  const found = /^(\d{4})(?:-(\d{2})(?![\d:])(?:-(\d{2})(?![\d:]))?)?/.exec(
    birthDate,
  );
  if (found === null) return undefined;
  return found.slice(1).filter((part) => part !== undefined);
}

/**
 * Whether the patient is the subject: same where it agrees with a counted profile, in name and date of birth; different
 * where it agrees with none and its date of birth differs from that of every profile that gives one, of which there is
 * at least one; unknown otherwise. A profile that gives no date of birth is passed over.
 */
export function matchOf(
  patient: { readonly name?: string; readonly birthDate?: string },
  profiles: readonly CountedProfile[],
): PatientMatch {
  const born =
    patient.birthDate === undefined ? undefined : partsOf(patient.birthDate);
  const name = patient.name === undefined ? undefined : folded(patient.name);
  let differing = 0;
  let left = 0;
  for (const profile of profiles) {
    const theirs =
      profile.birthDate === null ? undefined : partsOf(profile.birthDate);
    if (theirs === undefined) continue;
    left++;
    if (born === undefined) continue;
    const shorter = Math.min(born.length, theirs.length);
    if (born.slice(0, shorter).join("-") !== theirs.slice(0, shorter).join("-"))
      differing++;
    else if (
      born.length === theirs.length &&
      profile.name !== null &&
      folded(profile.name) === name
    )
      return "same";
  }
  return left > 0 && differing === left ? "different" : "unknown";
}

/** A name as a person reads it, its runs of white space one space. */
function spaced(name: string): string {
  return name.replace(/\s+/g, " ").trim();
}

function counted(counts: Map<string, number>, key?: string): void {
  if (key !== undefined) counts.set(key, (counts.get(key) ?? 0) + 1);
}

function compared(a: string | undefined, b: string | undefined): number {
  const [x, y] = [a ?? "", b ?? ""];
  return x < y ? -1 : x > y ? 1 : 0;
}

function sorted(counts: Map<string, number>): Record<string, number> {
  return Object.fromEntries([...counts].sort(([a], [b]) => compared(a, b)));
}

/** A server's base URL as an adapter normalises it: scheme and host lower-cased, every trailing slash removed. */
function normalised(server: string): string {
  const parts = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)(.*)$/i.exec(server);
  const lowered =
    parts === null
      ? server
      : `${(parts[1] ?? "").toLowerCase()}${(parts[2] ?? "").toLowerCase()}${parts[3] ?? ""}`;
  return lowered.replace(/\/+$/, "");
}

/**
 * The sources of an export's index, by its name, then its server. `held` is what the pod holds the subject's records
 * from; `profiles`, given only when patients are asked, are the profiles counted as a subject's.
 */
export function lookedSources(
  entries: readonly IndexEntry[],
  held: {
    readonly servers: readonly string[];
    readonly authors: readonly string[];
  },
  profiles?: readonly CountedProfile[],
): ExportSource[] {
  const servers = new Set(held.servers.map(normalised));
  const authors = new Set(held.authors.map(spaced));
  const sources = new Map<
    string,
    {
      name?: string;
      server?: string;
      system?: string;
      records: Map<string, number>;
      sections: Map<string, number>;
      received: Set<string>;
      created: Set<string>;
      patients: Map<string, LookedPatient>;
    }
  >();
  for (const entry of entries) {
    if (entry.patient !== undefined && profiles === undefined) continue;
    const server =
      entry.server === undefined ? undefined : normalised(entry.server);
    const key = JSON.stringify([entry.source ?? null, server ?? null]);
    let source = sources.get(key);
    if (source === undefined) {
      source = {
        ...(entry.source === undefined ? {} : { name: entry.source }),
        ...(server === undefined ? {} : { server }),
        records: new Map(),
        sections: new Map(),
        received: new Set(),
        created: new Set(),
        patients: new Map(),
      };
      sources.set(key, source);
    }
    if (entry.system !== undefined) source.system ??= entry.system;
    if (entry.patient !== undefined) {
      const { name, names } = pickedName(entry.patient.names ?? []);
      const { birthDate } = entry.patient;
      const patient = {
        ...(name === undefined ? {} : { name }),
        ...(names === undefined ? {} : { names }),
        ...(birthDate === undefined ? {} : { birthDate }),
      };
      const named = JSON.stringify([
        name === undefined ? (names ?? null) : folded(name),
        birthDate ?? null,
      ]);
      if (!source.patients.has(named))
        source.patients.set(named, {
          ...patient,
          matches: matchOf(patient, profiles ?? []),
        });
      continue;
    }
    counted(source.records, entry.kind);
    counted(source.sections, entry.section);
    if (entry.received !== undefined) source.received.add(entry.received);
    if (entry.created !== undefined) source.created.add(entry.created);
  }
  return [...sources.values()]
    .sort((a, b) => compared(a.name, b.name) || compared(a.server, b.server))
    .map(({ records, sections, received, created, patients, ...source }) => ({
      ...source,
      records: sorted(records),
      ...(sections.size === 0 ? {} : { sections: sorted(sections) }),
      received: [...received].sort(),
      created: [...created].sort(),
      holdsSubjectsRecords:
        source.server === undefined
          ? source.name !== undefined && authors.has(spaced(source.name))
          : servers.has(source.server),
      ...(profiles === undefined ? {} : { patients: [...patients.values()] }),
    }));
}
