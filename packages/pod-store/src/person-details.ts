import {
  type Database,
  type PersonNameParts,
  pickedName,
} from "@cascade-runtime/runtime";
import { booleanValue } from "./result-value.js";
import type { CodeInOtherSystem } from "./includes.js";
import { type ParticipantShown, participantsShown } from "./participants.js";
import {
  codedOf,
  type CodedShown,
  compared,
  type LinkedRecordShown,
  nodesOf,
  type Row,
} from "./result-details.js";
import { ShortReferences } from "./short-references.js";
import { isNode, long, objectOf } from "./terms.js";

// What a patient profile's or an organization's current version says of it, as the `record` call gives it (the
// vocabulary's api/record.schema.json): each part as the version and its nodes state it, nothing derived, grouped or
// rolled up. A node is reached only by the property that links it, so a contact party's name, address or number is
// never the patient's.

/** A value its source said why it does not give. */
export interface NotKnownShown {
  readonly property: string;
  readonly reasons: readonly string[];
}

interface NodeShown {
  readonly node: string;
  readonly notKnown?: readonly NotKnownShown[];
}

export interface PersonNameShown extends NodeShown {
  readonly use?: string;
  readonly given?: string;
  readonly otherGiven?: string;
  readonly family?: string;
  readonly prefix?: string;
  readonly suffix?: string;
  readonly text?: string;
  readonly periodStart?: string;
  readonly periodEnd?: string;
}

export interface AddressShown extends NodeShown {
  readonly use?: string;
  readonly type?: string;
  readonly street?: string;
  readonly locality?: string;
  readonly district?: string;
  readonly region?: string;
  readonly postalCode?: string;
  readonly country?: string;
  readonly text?: string;
  readonly periodStart?: string;
  readonly periodEnd?: string;
}

export interface ContactPointShown extends NodeShown {
  readonly system?: string;
  readonly value?: string;
  readonly use?: string;
  readonly rank?: number;
  readonly periodStart?: string;
  readonly periodEnd?: string;
}

export interface IdentifierHeld {
  readonly system: string;
  readonly value: string;
}

export interface RaceOrEthnicityShown extends NodeShown {
  readonly codes?: readonly CodeInOtherSystem[];
  readonly text?: string;
}

export interface TribalAffiliationShown extends NodeShown {
  readonly affiliation?: CodedShown;
  readonly enrolled?: boolean;
}

export interface CommunicationShown extends NodeShown {
  readonly language?: string;
  readonly preferred?: boolean;
}

export interface ContactPartyShown extends NodeShown {
  readonly relationships?: readonly CodeInOtherSystem[];
  readonly relationshipTexts?: readonly string[];
  readonly names?: readonly PersonNameShown[];
  readonly addresses?: readonly AddressShown[];
  readonly contactPoints?: readonly ContactPointShown[];
  readonly periodStart?: string;
  readonly periodEnd?: string;
}

export interface ProfileShown {
  readonly name?: string;
  readonly names?: readonly PersonNameShown[];
  readonly addresses?: readonly AddressShown[];
  readonly contactPoints?: readonly ContactPointShown[];
  readonly identifiersHeld?: number;
  readonly identifiers?: readonly IdentifierHeld[];
  readonly birthDate?: string;
  readonly administrativeGender?: string;
  readonly sex?: readonly CodeInOtherSystem[];
  readonly birthSex?: readonly CodeInOtherSystem[];
  readonly genderIdentity?: {
    readonly codes?: readonly CodeInOtherSystem[];
    readonly texts?: readonly string[];
  };
  readonly race?: readonly RaceOrEthnicityShown[];
  readonly ethnicity?: readonly RaceOrEthnicityShown[];
  readonly tribalAffiliations?: readonly TribalAffiliationShown[];
  readonly communications?: readonly CommunicationShown[];
  readonly maritalStatus?: CodedShown;
  readonly multipleBirth?: boolean;
  readonly birthOrder?: number;
  readonly deceased?: boolean;
  readonly dateOfDeath?: string;
  readonly contactParties?: readonly ContactPartyShown[];
  /** Whom the person named as their care provider. */
  readonly generalPractitioners?: readonly ParticipantShown[];
  /** The organization that keeps the patient record the profile was read from. */
  readonly managingOrganization?: LinkedRecordShown;
  readonly notKnown?: readonly NotKnownShown[];
}

export interface OrganizationShown {
  readonly name?: string;
  readonly addresses?: readonly AddressShown[];
  readonly contactPoints?: readonly ContactPointShown[];
  readonly identifiersHeld?: number;
  readonly identifiers?: readonly IdentifierHeld[];
  readonly type?: {
    readonly texts?: readonly string[];
    readonly codes?: readonly string[];
    readonly codesInOtherSystem?: readonly CodeInOtherSystem[];
  };
  readonly partOf?: string;
  readonly notKnown?: readonly NotKnownShown[];
}

const VCARD = "http://www.w3.org/2006/vcard/ns#";

const NAME = {
  use: "cascade:nameUse",
  given: "foaf:givenName",
  otherGiven: "cascade:otherGivenNames",
  family: "foaf:familyName",
  prefix: "cascade:namePrefix",
  suffix: "cascade:nameSuffix",
  text: "foaf:name",
  periodStart: "cascade:namePeriodStart",
  periodEnd: "cascade:namePeriodEnd",
} as const;

const ADDRESS = {
  use: "cascade:addressUse",
  type: "cascade:addressType",
  street: `${VCARD}street-address`,
  locality: `${VCARD}locality`,
  district: "cascade:addressDistrict",
  region: `${VCARD}region`,
  postalCode: `${VCARD}postal-code`,
  country: `${VCARD}country-name`,
  text: "cascade:addressText",
  periodStart: "cascade:addressPeriodStart",
  periodEnd: "cascade:addressPeriodEnd",
} as const;

const CONTACT_POINT = {
  system: "cascade:contactPointSystem",
  value: "cascade:contactPointValue",
  use: "cascade:contactPointUse",
  periodStart: "cascade:contactPointPeriodStart",
  periodEnd: "cascade:contactPointPeriodEnd",
} as const;

const XSD_STRING = "http://www.w3.org/2001/XMLSchema#string";

const of = (rows: readonly Row[], property: string): Row[] =>
  rows.filter((row) => row["predicate"] === property);

const first = (rows: readonly Row[], property: string): string | undefined => {
  const [said] = of(rows, property);
  return said === undefined ? undefined : objectOf(said);
};

const words = (rows: readonly Row[], property: string): string[] =>
  of(rows, property).map(objectOf).sort(compared);

/** Each literal of `property` as a code, its system the literal's datatype. */
const coded = (rows: readonly Row[], property: string): CodeInOtherSystem[] =>
  of(rows, property)
    .map((row) => ({
      system: long(String(row["datatype"])),
      code: String(row["object"]),
    }))
    .sort((a, b) => compared(`${a.system} ${a.code}`, `${b.system} ${b.code}`));

const flag = (rows: readonly Row[], property: string): boolean | undefined => {
  const said = first(rows, property);
  return said === undefined ? undefined : booleanValue(said);
};

const count = (rows: readonly Row[], property: string): number | undefined => {
  const said = first(rows, property);
  return said === undefined ? undefined : Number(said);
};

/** The key left out where there is nothing to give. */
const some = <K extends string, V>(
  key: K,
  value: V | undefined,
): { [key in K]?: V } =>
  value === undefined || (Array.isArray(value) && value.length === 0)
    ? {}
    : ({ [key]: value } as { [key in K]: V });

const parts = <K extends string>(
  rows: readonly Row[],
  properties: Readonly<Record<K, string>>,
): { [key in K]?: string } =>
  Object.fromEntries(
    Object.entries<string>(properties).flatMap(([key, property]) => {
      const said = first(rows, property);
      return said === undefined ? [] : [[key, said]];
    }),
  ) as { [key in K]?: string };

const nameParts = ({
  given,
  family,
  text,
  use,
  periodEnd,
}: PersonNameShown): PersonNameParts => ({
  ...some("given", given),
  ...some("family", family),
  ...some("whole", text),
  ...some("use", use),
  ...some("end", periodEnd),
});

/** The reads of a patient profile's and an organization's version, a query by subject for it and for each of its nodes. */
export class PersonDetails {
  readonly #db;
  #prepared?: ReturnType<Database["prepare"]>;
  #references: ShortReferences | undefined;

  constructor(db: Database) {
    this.#db = db;
  }

  /** What a subject states, prepared on first use: every `Reads` holds one of these, and most never read through it. */
  get #said() {
    return (this.#prepared ??= this.#db.prepare(
      `SELECT predicate, object, datatype, lang FROM other INDEXED BY other_subject WHERE subject = ?
       ORDER BY predicate, object, datatype, lang`,
    ));
  }

  /** Who the version names by `cascade:generalPractitioner`, and the organization it names as keeping its record. */
  #carers(
    rows: readonly Row[],
  ): Pick<ProfileShown, "generalPractitioners" | "managingOrganization"> {
    const practitioners = nodesOf(rows, "cascade:generalPractitioner");
    const [organization] = nodesOf(rows, "cascade:managingOrganization");
    if (practitioners.length === 0 && organization === undefined) return {};
    const references = (this.#references ??= new ShortReferences(this.#db));
    const shown = participantsShown(
      practitioners,
      (subjects) =>
        new Map(
          subjects.map((subject) => [
            subject,
            this.#said.all(subject) as Row[],
          ]),
        ),
      references,
    );
    const ref =
      organization === undefined ? undefined : references.of(organization);
    return {
      ...some(
        "generalPractitioners",
        practitioners.flatMap((node) => shown.get(node) ?? []),
      ),
      ...some(
        "managingOrganization",
        organization === undefined
          ? undefined
          : {
              record: long(organization),
              ...(ref === undefined ? {} : { ref }),
            },
      ),
    };
  }

  /** The nodes `rows` link by `property`, each with what it states, in the order of their names. */
  #nodes(rows: readonly Row[], property: string): [string, Row[]][] {
    return of(rows, property)
      .filter(isNode)
      .map((row) => String(row["object"]))
      .sort(compared)
      .map((node) => [node, this.#said.all(node)]);
  }

  #notKnown(rows: readonly Row[]): { notKnown?: NotKnownShown[] } {
    const reasons = new Map<string, Set<string>>();
    for (const [, said] of this.#nodes(rows, "cascade:valueAbsentForReason")) {
      const property = first(said, "cascade:absentValueProperty");
      if (property === undefined) continue;
      const held = reasons.get(property) ?? new Set<string>();
      reasons.set(property, held);
      for (const reason of words(said, "cascade:absentReasonCode"))
        held.add(reason);
    }
    return some(
      "notKnown",
      [...reasons]
        .sort(([a], [b]) => compared(a, b))
        .map(([property, held]) => ({
          property,
          reasons: [...held].sort(compared),
        })),
    );
  }

  #names(rows: readonly Row[]): PersonNameShown[] {
    return this.#nodes(rows, "cascade:name").map(([node, said]) => ({
      node: long(node),
      ...parts(said, NAME),
      ...this.#notKnown(said),
    }));
  }

  #addresses(rows: readonly Row[]): AddressShown[] {
    return this.#nodes(rows, "cascade:address").map(([node, said]) => ({
      node: long(node),
      ...parts(said, ADDRESS),
      ...this.#notKnown(said),
    }));
  }

  #contactPoints(rows: readonly Row[]): ContactPointShown[] {
    return this.#nodes(rows, "cascade:contactPoint").map(([node, said]) => ({
      node: long(node),
      ...parts(said, CONTACT_POINT),
      ...some("rank", count(said, "cascade:contactPointRank")),
      ...this.#notKnown(said),
    }));
  }

  /** How many identifiers `property` holds, and each that names its system only when `asked`: one can be an SSN. */
  #identifiers(
    rows: readonly Row[],
    property: string,
    asked: boolean,
  ): { identifiersHeld?: number; identifiers?: IdentifierHeld[] } {
    const held = of(rows, property);
    return {
      ...some("identifiersHeld", held.length === 0 ? undefined : held.length),
      ...some(
        "identifiers",
        asked
          ? coded(held, property)
              .filter(({ system }) => system !== "" && system !== XSD_STRING)
              .map(({ system, code }) => ({ system, value: code }))
          : undefined,
      ),
    };
  }

  #raceOrEthnicity(
    rows: readonly Row[],
    link: string,
    code: string,
    text: string,
  ): RaceOrEthnicityShown[] {
    return this.#nodes(rows, link).map(([node, said]) => ({
      node: long(node),
      ...some("codes", coded(said, code)),
      ...some("text", first(said, text)),
      ...this.#notKnown(said),
    }));
  }

  /** Each name of the version, as `pickedName` reads one. */
  namesOf(version: string): PersonNameParts[] {
    return this.#names(this.#said.all(version)).map(nameParts);
  }

  profile(version: string, identifiers: boolean): ProfileShown {
    const rows: Row[] = this.#said.all(version);
    const names = this.#names(rows);
    const { name } = pickedName(names.map(nameParts));
    const identity = {
      ...some("codes", coded(rows, "cascade:genderIdentity")),
      ...some("texts", words(rows, "cascade:genderIdentityText")),
    };
    return {
      ...some("name", name),
      ...some("names", names),
      ...some("addresses", this.#addresses(rows)),
      ...some("contactPoints", this.#contactPoints(rows)),
      ...this.#identifiers(rows, "dct:identifier", identifiers),
      ...some("birthDate", first(rows, "cascade:dateOfBirth")),
      ...some(
        "administrativeGender",
        first(rows, "cascade:administrativeGender"),
      ),
      ...some("sex", coded(rows, "cascade:sex")),
      ...some("birthSex", coded(rows, "cascade:birthSex")),
      ...some(
        "genderIdentity",
        Object.keys(identity).length === 0 ? undefined : identity,
      ),
      ...some(
        "race",
        this.#raceOrEthnicity(
          rows,
          "cascade:race",
          "cascade:raceCode",
          "cascade:raceText",
        ),
      ),
      ...some(
        "ethnicity",
        this.#raceOrEthnicity(
          rows,
          "cascade:ethnicity",
          "cascade:ethnicityCode",
          "cascade:ethnicityText",
        ),
      ),
      ...some(
        "tribalAffiliations",
        this.#nodes(rows, "cascade:tribalAffiliation").map(([node, said]) => ({
          node: long(node),
          ...some(
            "affiliation",
            codedOf(said, [
              "cascade:tribalAffiliationText",
              "cascade:tribalAffiliationCode",
              "cascade:tribalAffiliationCodeInOtherSystem",
            ]),
          ),
          ...some("enrolled", flag(said, "cascade:tribalEnrolled")),
          ...this.#notKnown(said),
        })),
      ),
      ...some(
        "communications",
        this.#nodes(rows, "cascade:communication").map(([node, said]) => ({
          node: long(node),
          ...some("language", first(said, "dct:language")),
          ...some("preferred", flag(said, "cascade:languagePreferred")),
          ...this.#notKnown(said),
        })),
      ),
      ...some(
        "maritalStatus",
        codedOf(rows, [
          "cascade:maritalStatusText",
          "cascade:maritalStatusCode",
          "cascade:maritalStatusCodeInOtherSystem",
        ]),
      ),
      ...some("multipleBirth", flag(rows, "cascade:multipleBirth")),
      ...some("birthOrder", count(rows, "cascade:birthOrder")),
      ...some("deceased", flag(rows, "cascade:deceased")),
      ...some("dateOfDeath", first(rows, "cascade:dateOfDeath")),
      ...some(
        "contactParties",
        this.#nodes(rows, "cascade:contactParty").map(([node, said]) => ({
          node: long(node),
          ...some(
            "relationships",
            coded(said, "cascade:relationshipToSubject"),
          ),
          ...some(
            "relationshipTexts",
            words(said, "cascade:relationshipToSubjectText"),
          ),
          ...some("names", this.#names(said)),
          ...some("addresses", this.#addresses(said)),
          ...some("contactPoints", this.#contactPoints(said)),
          ...parts(said, {
            periodStart: "cascade:contactPartyPeriodStart",
            periodEnd: "cascade:contactPartyPeriodEnd",
          }),
          ...this.#notKnown(said),
        })),
      ),
      ...this.#carers(rows),
      ...this.#notKnown(rows),
    };
  }

  organization(version: string, identifiers: boolean): OrganizationShown {
    const rows: Row[] = this.#said.all(version);
    const type = {
      ...some("texts", words(rows, "cascade:organizationTypeText")),
      ...some(
        "codes",
        words(rows.filter(isNode), "cascade:organizationTypeCode"),
      ),
      ...some(
        "codesInOtherSystem",
        coded(rows, "cascade:organizationTypeCodeInOtherSystem"),
      ),
    };
    return {
      ...some("name", words(rows, "foaf:name")[0]),
      ...some("addresses", this.#addresses(rows)),
      ...some("contactPoints", this.#contactPoints(rows)),
      ...this.#identifiers(
        rows,
        "http://www.w3.org/ns/org#identifier",
        identifiers,
      ),
      ...some("type", Object.keys(type).length === 0 ? undefined : type),
      ...some("partOf", words(rows, "dct:isPartOf")[0]),
      ...this.#notKnown(rows),
    };
  }
}
