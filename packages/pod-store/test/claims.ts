import { randomUUID } from "node:crypto";

/**
 * The subject's About over a profile, as a step's file: they say it is theirs, as an app files it when the person
 * confirms the profiles an import names. Until one does, a record naming the profile is in no entry.
 */
export function ownerAbout(
  subject: string,
  profile: string,
  when: string,
  base: string,
) {
  const turtle = `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> . @prefix prov: <http://www.w3.org/ns/prov#> .
<urn:uuid:${randomUUID()}> a cascade:Judgment ; cascade:verdict cascade:About ; cascade:subject <${subject}> ;
  cascade:basis cascade:OwnerStatement ; prov:hadMember <${profile}> ; prov:wasAttributedTo <${subject}> ;
  prov:wasGeneratedBy [ prov:qualifiedAssociation [ prov:agent <${subject}> ; prov:hadRole cascade:PatientRole ] ] ;
  prov:generatedAtTime "${when}"^^<http://www.w3.org/2001/XMLSchema#dateTime> .
<${subject}> a prov:Person .`;
  return { bytes: new TextEncoder().encode(turtle), base, name: "about.ttl" };
}
