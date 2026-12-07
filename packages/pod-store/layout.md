# The tables of a pod

Made from `sql/layout.sql` by `node dist/test/write-diagram.js`. Do not edit it: change the layout and run that.

A line from a table to a smaller one is a property that repeats, with one row for each value. A line from a column
to a table says the thing the column names has its row there. Nothing enforces that: a file may name what no file
states. Each table's `iri` is its subject, and every table also has a `file` column, left out here, naming the
file its row came from. Three tables are left out because every table would have a line to them: `file`, `is_a`
(every class a subject is said to be) and `other` (each statement no column holds).

```mermaid
erDiagram
  record_kind {
    TEXT class PK
    TEXT word
  }
  record {
    TEXT iri PK
    TEXT kind "the class it is a row for"
    TEXT source_record_id "cascade:sourceRecordId, xsd:string"
    TEXT source_url "cascade:sourceUrl"
  }
  revision {
    TEXT iri PK
    TEXT record "cascade:revisionOf"
    TEXT version "cascade:version"
    TEXT observed_as_of "cascade:observedAsOf, xsd:dateTime"
    TEXT observed_utc "the instant of observed_as_of"
    TEXT generated_at "prov:generatedAtTime, xsd:dateTime"
    TEXT source_changed "pav:lastUpdateOn, xsd:dateTime"
    TEXT source_changed_utc "the instant of source_changed"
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
    TEXT generated_utc "the instant of generated_at"
    TEXT activity "prov:wasGeneratedBy"
    TEXT replaces "dct:replaces"
    TEXT earlier_member "cascade:earlierMember"
    TEXT from_member "cascade:fromMember"
    TEXT subject "cascade:subject"
    TEXT basis "cascade:basis"
    TEXT matcher_rule "cascade:matcherRule"
    TEXT justification "cascade:justification"
    TEXT answers_warning_of_kind "cascade:answersWarningOfKind"
  }
  judgment_member {
    TEXT judgment PK
    TEXT member PK "prov:hadMember"
  }
  judgment_document {
    TEXT judgment PK
    TEXT document PK "prov:wasDerivedFrom"
  }
  assertion {
    TEXT iri PK
    TEXT judgment "cascade:assertedJudgment"
    TEXT rule_list_version "cascade:assertedUnderRuleListVersion"
  }
  snapshot {
    TEXT iri PK
    TEXT set_hash "cascade:setHash, xsd:string"
    TEXT activity "prov:wasGeneratedBy"
    TEXT first_parent "cascade:firstParentSnapshot"
    TEXT merged_parent "cascade:mergedParentSnapshot"
  }
  snapshot_file {
    TEXT snapshot PK
    TEXT path PK "cascade:fileAddedToSet, xsd:string"
  }
  activity {
    TEXT iri PK
    TEXT started_at "prov:startedAtTime, xsd:dateTime"
    TEXT started_utc "the instant of started_at"
    TEXT label "rdfs:label, xsd:string"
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
  invalidation {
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
  agent {
    TEXT iri PK
    TEXT label "rdfs:label, xsd:string"
    TEXT version "pav:version, xsd:string"
  }
  document {
    TEXT iri PK
    TEXT retrieved_on "pav:retrievedOn, xsd:dateTime"
    TEXT retrieved_utc "the instant of retrieved_on"
    TEXT retrieved_from "pav:retrievedFrom"
    TEXT answered_as_of "cascade:answeredAsOf, xsd:dateTime"
    TEXT activity "prov:wasGeneratedBy"
  }
  document_attributed_to {
    TEXT document PK
    TEXT agent PK "prov:wasAttributedTo"
  }
  version {
    TEXT iri PK
    TEXT record "prov:specializationOf"
  }
  record }o--|| record_kind : kind
  revision ||--o{ revision_document : "prov:wasDerivedFrom"
  revision_document }o--o| document : document
  revision ||--o{ revision_activity : "prov:wasGeneratedBy"
  revision_activity }o--o| activity : activity
  revision ||--o{ revision_follows : "prov:wasRevisionOf"
  revision_follows }o--o| revision : earlier
  revision }o--o| record : record
  revision }o--o| version : version
  revision }o--o| selector : selector
  judgment ||--o{ judgment_member : "prov:hadMember"
  judgment ||--o{ judgment_document : "prov:wasDerivedFrom"
  judgment_document }o--o| document : document
  judgment }o--o| agent : attributed_to
  judgment }o--o| activity : activity
  judgment }o--o| judgment : replaces
  assertion }o--o| judgment : judgment
  snapshot ||--o{ snapshot_file : "cascade:fileAddedToSet"
  snapshot }o--o| activity : activity
  snapshot }o--o| snapshot : first_parent
  snapshot }o--o| snapshot : merged_parent
  activity ||--o{ activity_association : "prov:qualifiedAssociation"
  activity_association }o--o| association : association
  activity ||--o{ activity_agent : "prov:wasAssociatedWith"
  activity_agent }o--o| agent : agent
  activity ||--o{ activity_used : "prov:used"
  activity ||--o{ activity_informed_by : "prov:wasInformedBy"
  activity_informed_by }o--o| activity : earlier
  activity ||--o{ invalidation : "prov:invalidated"
  association ||--o{ association_role : "prov:hadRole"
  association }o--o| agent : agent
  document ||--o{ document_attributed_to : "prov:wasAttributedTo"
  document_attributed_to }o--o| agent : agent
  document }o--o| activity : activity
  version }o--o| record : record
```
