/**
 * SQL that is true when a person's judgment that stands answers a clock finding's revision `revision` (A19, as
 * queries/reads/review.rq's clock-behind reads it): an Acknowledged of cascade:ClockBehind, or a ClockDiscounted,
 * naming the document the revision was derived from as a member, or the entry session that generated it by
 * cascade:judgedEntrySession; or, for a revision a connect generated, an Acknowledged of cascade:ClockBehind naming the
 * server's record it is of.
 */
export const clockAnswered = (revision: string): string =>
  `EXISTS (
     SELECT 1 FROM judgment answer
     JOIN is_a person ON person.subject = answer.attributed_to AND person.class = 'prov:Person'
     WHERE ((answer.verdict = 'cascade:Acknowledged' AND answer.answers_warning_of_kind = 'cascade:ClockBehind')
            OR answer.verdict = 'cascade:ClockDiscounted')
       AND (EXISTS (SELECT 1 FROM judgment_member named JOIN revision_document read ON read.document = named.member
                    WHERE named.judgment = answer.iri AND read.revision = ${revision})
            OR EXISTS (SELECT 1 FROM revision_activity made
                       JOIN is_a session ON session.subject = made.activity AND session.class = 'cascade:HandEntrySession'
                       WHERE made.revision = ${revision} AND made.activity = answer.judged_entry_session)
            OR (answer.verdict = 'cascade:Acknowledged'
                AND EXISTS (SELECT 1 FROM revision_activity made
                            JOIN is_a connect ON connect.subject = made.activity AND connect.class = 'cascade:ConnectToServer'
                            JOIN revision ON revision.iri = made.revision
                            JOIN judgment_member named ON named.judgment = answer.iri AND named.member = revision.record
                            WHERE made.revision = ${revision})))
       AND NOT EXISTS (SELECT 1 FROM activity_invalidated taken WHERE taken.thing = answer.iri)
       AND NOT EXISTS (
         SELECT 1 FROM judgment_replaces replacing WHERE replacing.replaced = answer.iri
           AND NOT EXISTS (SELECT 1 FROM activity_invalidated undone WHERE undone.thing = replacing.judgment)))`;
