import type { Database } from "@cascade-runtime/runtime";

/**
 * M2a: each profile a record's current version names, other than the subject, that no counting About or NotAbout names.
 * A related person is none: no About or NotAbout of `judge` answers a person (D4a). Nor is the profile of a record a
 * standing naming of its import makes the subject's (M2c, `imported_for`).
 */
const UNANSWERED = `
  SELECT DISTINCT version.patient AS profile FROM current
  JOIN version ON version.iri = current.version
  WHERE version.patient IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM imported_for WHERE imported_for.record = current.record)
    AND NOT EXISTS (SELECT 1 FROM is_a WHERE subject = version.patient AND class IN ('cascade:Subject', 'cascade:RelatedPerson'))
    AND NOT EXISTS (SELECT 1 FROM counting_judgment j JOIN judgment_member m ON m.judgment = j.iri
                    WHERE m.member = version.patient AND j.verdict IN ('cascade:About', 'cascade:NotAbout'))
  ORDER BY profile`;

/**
 * M2a: each profile a current version names that is held back: a counting NotAbout and a person's standing About
 * against it, unless a counting NotAbout of that About's maker was made after it.
 */
const HELD_BACK = `
  SELECT DISTINCT m.member AS profile FROM counting_judgment n
  JOIN judgment_member m ON m.judgment = n.iri
  WHERE n.verdict = 'cascade:NotAbout'
    AND EXISTS (SELECT 1 FROM current JOIN version ON version.iri = current.version WHERE version.patient = m.member)
    AND EXISTS (
      SELECT 1 FROM persons_judgment a JOIN judgment_member am ON am.judgment = a.iri AND am.member = m.member
      WHERE a.verdict = 'cascade:About' AND a.about IS n.about
        AND NOT EXISTS (SELECT 1 FROM counting_judgment later
                        JOIN judgment_member lm ON lm.judgment = later.iri AND lm.member = m.member
                        WHERE later.verdict = 'cascade:NotAbout' AND later.attributed_to = a.attributed_to
                          AND later.about IS a.about
                          AND later.generated_at_instant > coalesce(a.generated_at_instant, '')))
  ORDER BY profile`;

const profiles = (db: Database, sql: string): string[] =>
  db
    .prepare(sql)
    .all()
    .map((row) => String(row["profile"]));

/** The profiles unanswered (`profile-unanswered`), as the store names them. */
export const unansweredProfiles = (db: Database): string[] =>
  profiles(db, UNANSWERED);

/** The profiles held back (`profile-held-back`), as the store names them. */
export const heldBackProfiles = (db: Database): string[] =>
  profiles(db, HELD_BACK);
