# The tables of a pod

Made from `sql/layout.sql` by `node dist/test/write-diagram.js`. Do not edit it: change the layout and run that.

A line from a table to a smaller one is a property that repeats, with one row for each value. A line from a column
to a table says the thing the column names has its row there. Nothing enforces that: a file may name what no file
states. Each table's `iri` is its subject, and every table also has a `file` column, left out here, naming the
file its row came from. A subject may have a row in several tables. Four tables are left out because every table
would have a line to them: `file`, `is_a` (every class a subject is said to be), `restated` (what a later file
says again) and `other` (each statement no column holds).

```mermaid
erDiagram
  record_kind {
    TEXT class PK
    TEXT kind_word
    TEXT clinical
    TEXT status_only_from_documents
  }
  record {
    TEXT iri PK
    TEXT kind "the class it is a row for"
    TEXT source_record_id "cascade:sourceRecordId, xsd:string"
    TEXT source_url "cascade:sourceUrl"
  }
  record_base_url {
    TEXT record PK
    TEXT base_url PK "cascade:serverBaseUrl, xsd:string"
  }
  revision {
    TEXT iri PK
    TEXT record "cascade:revisionOf"
    TEXT version "cascade:version"
    TEXT observed_as_of "cascade:observedAsOf, xsd:dateTime"
    TEXT observed_as_of_instant "the instant of observed_as_of"
    TEXT generated_at "prov:generatedAtTime, xsd:dateTime"
    TEXT generated_at_instant "the instant of generated_at"
    TEXT source_changed "pav:lastUpdateOn, xsd:dateTime"
    TEXT source_changed_instant "the instant of source_changed"
    TEXT source "oa:hasSource"
    TEXT selector "oa:hasSelector"
  }
  revision_document {
    TEXT revision PK
    TEXT document PK "prov:wasDerivedFrom"
  }
  revision_activity {
    TEXT revision PK
    TEXT activity PK "prov:wasGeneratedBy"
  }
  revision_follows {
    TEXT revision PK
    TEXT earlier PK "prov:wasRevisionOf"
  }
  selector {
    TEXT iri PK
    TEXT value "rdf:value, xsd:string"
    TEXT conforms_to "dct:conformsTo"
  }
  judgment {
    TEXT iri PK
    TEXT verdict "cascade:verdict"
    TEXT attributed_to "prov:wasAttributedTo"
    TEXT generated_at "prov:generatedAtTime, xsd:dateTime"
    TEXT generated_at_instant "the instant of generated_at"
    TEXT earlier_state "cascade:earlierState"
    TEXT later_state "cascade:laterState"
    TEXT from_member "cascade:fromMember"
    TEXT about "cascade:subject"
    TEXT basis "cascade:basis"
    TEXT matcher_rule "cascade:matcherRule"
    TEXT justification "cascade:justification"
    TEXT answers_warning_of_kind "cascade:answersWarningOfKind"
    TEXT judged_entry_session "cascade:judgedEntrySession"
  }
  judgment_activity {
    TEXT judgment PK
    TEXT activity PK "prov:wasGeneratedBy"
  }
  judgment_replaces {
    TEXT judgment PK
    TEXT replaced PK "dct:replaces"
  }
  judgment_member {
    TEXT judgment PK
    TEXT member PK "prov:hadMember"
  }
  judgment_judged_state {
    TEXT judgment PK
    TEXT state PK "cascade:judgedState"
  }
  judgment_derived_from {
    TEXT judgment PK
    TEXT source PK "prov:wasDerivedFrom"
  }
  state {
    TEXT iri PK
    TEXT record "cascade:stateOfRecord"
    TEXT document "cascade:stateInDocument"
  }
  matcher_assertion {
    TEXT iri PK
    TEXT judgment "cascade:assertedJudgment"
    TEXT rule_list_version "cascade:assertedUnderRuleListVersion"
  }
  snapshot {
    TEXT iri PK
    TEXT set_hash "cascade:setHash, xsd:string"
    TEXT activity "prov:wasGeneratedBy"
    TEXT first_parent "cascade:firstParentSnapshot"
  }
  snapshot_merged_parent {
    TEXT snapshot PK
    TEXT parent PK "cascade:mergedParentSnapshot"
  }
  snapshot_file {
    TEXT snapshot PK
    TEXT path PK "cascade:fileAddedToSet, xsd:string"
  }
  activity {
    TEXT iri PK
    TEXT started_at "prov:startedAtTime, xsd:dateTime"
    TEXT started_at_instant "the instant of started_at"
    TEXT label "rdfs:label, a literal"
    TEXT label_datatype "the datatype of label"
  }
  activity_association {
    TEXT activity PK
    TEXT association PK "prov:qualifiedAssociation"
  }
  activity_agent {
    TEXT activity PK
    TEXT agent PK "prov:wasAssociatedWith"
  }
  activity_used {
    TEXT activity PK
    TEXT used PK "prov:used"
  }
  activity_informed_by {
    TEXT activity PK
    TEXT earlier PK "prov:wasInformedBy"
  }
  activity_invalidated {
    TEXT activity PK
    TEXT thing PK "prov:invalidated"
  }
  association {
    TEXT iri PK
    TEXT agent "prov:agent"
    TEXT plan "prov:hadPlan"
    TEXT basis "cascade:basis"
  }
  association_role {
    TEXT association PK
    TEXT role PK "prov:hadRole"
  }
  document {
    TEXT iri PK
    TEXT retrieved_from "pav:retrievedFrom"
    TEXT answered_as_of "cascade:answeredAsOf, xsd:dateTime"
    TEXT answered_as_of_instant "the instant of answered_as_of"
    TEXT authenticated_patient "cascade:authenticatedPatient, xsd:string"
    TEXT source_format_version "cascade:sourceFormatVersion, xsd:string"
  }
  document_retrieved_on {
    TEXT document PK
    TEXT retrieved_on PK "pav:retrievedOn, xsd:dateTime"
    TEXT retrieved_on_instant "the instant of retrieved_on"
  }
  document_activity {
    TEXT document PK
    TEXT activity PK "prov:wasGeneratedBy"
  }
  document_attributed_to {
    TEXT document PK
    TEXT agent PK "prov:wasAttributedTo"
  }
  document_base_url {
    TEXT document PK
    TEXT base_url PK "cascade:serverBaseUrl, xsd:string"
  }
  document_answers_for {
    TEXT document PK
    TEXT record_class PK "cascade:answersForRecordClass"
  }
  document_refused_for {
    TEXT document PK
    TEXT record_class PK "cascade:refusedForRecordClass"
  }
  stating_document {
    TEXT iri PK
  }
  document_states_version {
    TEXT document PK
    TEXT version PK "cascade:statesVersion"
  }
  agent {
    TEXT iri PK
    TEXT label "rdfs:label, a literal"
    TEXT label_datatype "the datatype of label"
    TEXT version "pav:version, a literal"
    TEXT version_datatype "the datatype of version"
  }
  message {
    TEXT iri PK
    TEXT conversation "dct:isPartOf"
    INTEGER position "cascade:positionInConversation, xsd:integer"
    TEXT generated_at "prov:generatedAtTime, xsd:dateTime"
    TEXT generated_at_instant "the instant of generated_at"
    TEXT said_by "prov:wasAttributedTo"
    TEXT words "rdf:value, xsd:string"
    TEXT kind "cascade:messageKind"
  }
  message_activity {
    TEXT message PK
    TEXT activity PK "prov:wasGeneratedBy"
  }
  message_reference {
    TEXT message PK
    TEXT cited PK "dct:references"
  }
  version {
    TEXT iri PK
    TEXT record "prov:specializationOf"
    TEXT patient "cascade:patient"
  }
  write_audit_record {
    TEXT iri PK
    TEXT action "cascade:auditAction"
    TEXT outcome "cascade:auditOutcome"
    TEXT refused_because "cascade:auditRefusedBecause, xsd:string"
    TEXT requesting_person "cascade:auditRequestingPerson"
    TEXT app "cascade:auditApp"
    TEXT observer "cascade:auditObserver"
    TEXT patient "cascade:auditPatient"
    TEXT recorded "cascade:auditRecorded, xsd:dateTime"
    TEXT recorded_instant "the instant of recorded"
    TEXT call_id "cascade:auditCallId"
    TEXT request_body_digest "cascade:auditRequestBodyDigest"
  }
  write_audit_entity {
    TEXT audit PK
    TEXT entity PK "cascade:auditEntity"
  }
  record }o--|| record_kind : kind
  record ||--o{ record_base_url : "cascade:serverBaseUrl"
  revision ||--o{ revision_document : "prov:wasDerivedFrom"
  revision_document }o--o| document : document
  revision ||--o{ revision_activity : "prov:wasGeneratedBy"
  revision_activity }o--o| activity : activity
  revision ||--o{ revision_follows : "prov:wasRevisionOf"
  revision_follows }o--o| revision : earlier
  revision }o--o| record : record
  revision }o--o| version : version
  revision }o--o| document : source
  revision }o--o| selector : selector
  judgment ||--o{ judgment_activity : "prov:wasGeneratedBy"
  judgment_activity }o--o| activity : activity
  judgment ||--o{ judgment_replaces : "dct:replaces"
  judgment_replaces }o--o| judgment : replaced
  judgment ||--o{ judgment_member : "prov:hadMember"
  judgment_member }o--o| record : member
  judgment_member }o--o| document : member
  judgment_member }o--o| activity : member
  judgment ||--o{ judgment_judged_state : "cascade:judgedState"
  judgment_judged_state }o--o| state : state
  judgment ||--o{ judgment_derived_from : "prov:wasDerivedFrom"
  judgment_derived_from }o--o| version : source
  judgment }o--o| agent : attributed_to
  judgment }o--o| state : earlier_state
  judgment }o--o| state : later_state
  judgment }o--o| agent : about
  judgment }o--o| activity : judged_entry_session
  state }o--o| record : record
  state }o--o| document : document
  matcher_assertion }o--o| judgment : judgment
  matcher_assertion }o--o| version : rule_list_version
  snapshot ||--o{ snapshot_merged_parent : "cascade:mergedParentSnapshot"
  snapshot_merged_parent }o--o| snapshot : parent
  snapshot ||--o{ snapshot_file : "cascade:fileAddedToSet"
  snapshot }o--o| activity : activity
  snapshot }o--o| snapshot : first_parent
  activity ||--o{ activity_association : "prov:qualifiedAssociation"
  activity_association }o--o| association : association
  activity ||--o{ activity_agent : "prov:wasAssociatedWith"
  activity_agent }o--o| agent : agent
  activity ||--o{ activity_used : "prov:used"
  activity_used }o--o| document : used
  activity_used }o--o| version : used
  activity_used }o--o| message : used
  activity ||--o{ activity_informed_by : "prov:wasInformedBy"
  activity_informed_by }o--o| activity : earlier
  activity ||--o{ activity_invalidated : "prov:invalidated"
  activity_invalidated }o--o| judgment : thing
  activity_invalidated }o--o| matcher_assertion : thing
  activity_invalidated }o--o| record : thing
  association ||--o{ association_role : "prov:hadRole"
  association }o--o| agent : agent
  document ||--o{ document_retrieved_on : "pav:retrievedOn"
  document ||--o{ document_activity : "prov:wasGeneratedBy"
  document_activity }o--o| activity : activity
  document ||--o{ document_attributed_to : "prov:wasAttributedTo"
  document_attributed_to }o--o| agent : agent
  document ||--o{ document_base_url : "cascade:serverBaseUrl"
  document ||--o{ document_answers_for : "cascade:answersForRecordClass"
  document ||--o{ document_refused_for : "cascade:refusedForRecordClass"
  stating_document ||--o{ document_states_version : "cascade:statesVersion"
  document_states_version }o--o| version : version
  message ||--o{ message_activity : "prov:wasGeneratedBy"
  message_activity }o--o| activity : activity
  message ||--o{ message_reference : "dct:references"
  message }o--o| agent : said_by
  version }o--o| record : record
  write_audit_record ||--o{ write_audit_entity : "cascade:auditEntity"
```
