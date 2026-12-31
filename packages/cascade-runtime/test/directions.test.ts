import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { claimingImport } from "./claiming.js";
import { openWithSession, written } from "./writing.js";

// Two active prescriptions of one medicine whose directions differ, through the calls an app makes: the one written last
// is shown first, and the entry and the review say that the two differ. The cases are one pod's medicines, brought in in
// every order, and with each record's name the lesser in turn, as neither may decide.

const HOSPITAL = "https://directions.example/fhir";

interface Prescription {
  readonly written: string;
  readonly directions: string;
  /** What the resource states besides, over what every one states. */
  readonly more?: Readonly<Record<string, unknown>>;
  /** Whether it names the other as its prior prescription. */
  readonly namesTheOther?: true;
}

const june: Prescription = {
  written: "2026-06-01",
  directions: "1 tablet once a day",
};
const november: Prescription = {
  written: "2026-11-02",
  directions: "2 tablets once a day",
};
const changed = (day: string) => ({
  meta: { lastUpdated: `${day}T09:00:00Z` },
});

/** The issue's cases, each two prescriptions of a medicine named by the case. */
const CASES = {
  "written in June and in November": [june, november],
  "November's naming June's as its prior prescription": [
    june,
    { ...november, namesTheOther: true },
  ],
  "June's changed at its source in December": [
    { ...june, more: changed("2026-12-01") },
    { ...november, more: changed("2026-11-02") },
  ],
  "one in the morning and one at noon, written on one day": [
    { written: "2026-11-02", directions: "1 tablet in the morning" },
    { written: "2026-11-02", directions: "1 tablet at noon" },
  ],
  "the same directions in both": [
    june,
    { ...november, directions: june.directions },
  ],
  "June's completed at its source since": [
    { ...june, more: { status: "completed", ...changed("2026-12-01") } },
    { ...november, namesTheOther: true, more: changed("2026-11-02") },
  ],
  "a list of status unknown, and November's": [
    {
      ...june,
      more: {
        resourceType: "MedicationStatement",
        status: "unknown",
        ...changed("2026-12-01"),
      },
    },
    november,
  ],
} satisfies Record<string, readonly [Prescription, Prescription]>;
type Case = keyof typeof CASES;
const NAMES = Object.keys(CASES) as Case[];

/** Which of each case's two a file holds. */
type Side = 0 | 1;

/** A file of one side of every case, or of both; `swapped` gives the second the lesser id. */
function file(
  sides: readonly Side[],
  swapped: boolean,
): Map<string, Uint8Array> {
  const own = (resourceType: string, id: string, more: object) => ({
    fullUrl: `${HOSPITAL}/${resourceType}/${id}`,
    resource: { resourceType, id, ...more },
  });
  const idOf = (at: number, side: Side) =>
    `rx-${String(at)}-${(side === 0) === swapped ? "b" : "a"}`;
  const bundle = {
    resourceType: "Bundle",
    type: "collection",
    entry: [
      own("Patient", "p1", {
        name: [{ family: "Example", given: ["Synthetic"] }],
        birthDate: "1980-01-01",
      }),
      ...NAMES.flatMap((name, at) =>
        sides.map((side) => {
          const {
            written: day,
            directions,
            more = {},
            namesTheOther,
          }: Prescription = CASES[name][side];
          const { resourceType = "MedicationRequest", ...rest } =
            more as Record<string, unknown>;
          const dosage = [{ text: directions }];
          return own(String(resourceType), idOf(at, side), {
            medicationCodeableConcept: { text: name },
            subject: { reference: `${HOSPITAL}/Patient/p1` },
            ...(resourceType === "MedicationRequest"
              ? {
                  status: "active",
                  intent: "order",
                  authoredOn: day,
                  dosageInstruction: dosage,
                }
              : { dosage }),
            ...(namesTheOther === undefined
              ? {}
              : {
                  priorPrescription: {
                    reference: `${HOSPITAL}/MedicationRequest/${idOf(at, 0)}`,
                  },
                }),
            ...rest,
          });
        }),
      ),
    ],
  };
  return new Map([
    ["original.json", new TextEncoder().encode(JSON.stringify(bundle))],
  ]);
}

/** What an app shows of a medicine: its lead's words, its status and date, and the words of those that differ. */
interface Shown {
  readonly first: string;
  readonly status: string | null | undefined;
  readonly date: string | null | undefined;
  readonly differ: readonly string[];
}

/** What the pod shows of each case, its files imported in turn and each case's two said to be one medicine. */
async function shownAfter(
  files: readonly Map<string, Uint8Array>[],
): Promise<Map<Case, Shown>> {
  const { pod, session } = await openWithSession();
  try {
    for (const each of files) written(await claimingImport(pod, session, each));
    const listed = () =>
      pod.store.entries({
        kind: "medication",
        status: "all",
        limit: 99,
        include: ["members"],
      }).items;
    const refs = new Map<string, string[]>();
    for (const { name, members } of listed())
      refs.set(name!, [
        ...(refs.get(name!) ?? []),
        ...(members as readonly { ref: string }[]).map(({ ref }) => ref),
      ]);
    for (const members of refs.values()) {
      assert.equal(members.length, 2);
      written(
        await session.write.judge({
          id: `urn:uuid:${crypto.randomUUID()}`,
          verdict: "same",
          members,
        }),
      );
    }
    const reviewed = pod.store
      .review()
      .filter(({ kind }) => String(kind) === "directions-differ");
    return new Map(
      listed().map((item) => {
        const words = (member: unknown) =>
          (
            member as { fields: { field: string; value: string }[] }
          ).fields.find(({ field }) => field.endsWith("#dosageText"))?.value ??
          "";
        const members = item.members as readonly {
          record: string;
          lead: boolean;
        }[];
        const entry = pod.store.entry(item.ref!)!;
        const [review, ...others] = reviewed.filter(
          ({ about }) => about === entry.id,
        );
        assert.deepEqual(others, []);
        // The row, the entry and the review say one thing, and a flag is true or not there.
        const flag = review === undefined ? {} : { directionsDiffer: true };
        for (const each of [item, entry] as object[])
          assert.deepEqual(
            "directionsDiffer" in each
              ? { directionsDiffer: each.directionsDiffer }
              : {},
            flag,
          );
        return [
          item.name as Case,
          {
            first: words(members.find(({ lead }) => lead)),
            status: item.status,
            date: entry.date,
            differ: (review?.names ?? [])
              .map(({ iri }) =>
                words(members.find(({ record }) => record === iri)),
              )
              .sort(),
          },
        ];
      }),
    );
  } finally {
    await pod.close();
  }
}

const NOVEMBER = {
  first: november.directions,
  status: "active",
  date: november.written,
};
const BOTH = [june.directions, november.directions];

describe("two prescriptions of one medicine · store.entries(), store.entry(), store.review()", () => {
  const shown = new Map<Case, Shown[]>();
  before(async () => {
    for (const swapped of [false, true])
      for (const files of [[[0, 1]], [[0], [1]], [[1], [0]]] as Side[][][])
        for (const [name, each] of await shownAfter(
          files.map((sides) => file(sides, swapped)),
        ))
          shown.set(name, [...(shown.get(name) ?? []), each]);
  });
  const always = (name: Case, expected: Partial<Shown>) => {
    const given = shown.get(name) ?? [];
    assert.equal(given.length, 6);
    for (const each of given) assert.deepEqual({ ...each, ...expected }, each);
  };

  for (const name of [
    "written in June and in November",
    "November's naming June's as its prior prescription",
    "June's changed at its source in December",
  ] as const)
    it(`shows November's directions first and says that June's differ: ${name}`, () => {
      always(name, { ...NOVEMBER, differ: BOTH });
    });

  it("says that a morning and a noon one written on one day differ, whichever comes first", () => {
    always("one in the morning and one at noon, written on one day", {
      status: "active",
      differ: ["1 tablet at noon", "1 tablet in the morning"],
    });
  });

  it("shows November's and lists nothing where the two say the same", () => {
    always("the same directions in both", {
      ...NOVEMBER,
      first: june.directions,
      differ: [],
    });
  });

  it("shows November's, active, where June's was completed at its source since", () => {
    always("June's completed at its source since", { ...NOVEMBER, differ: [] });
  });

  it("says that a list of status unknown, shown first, differs from the active prescription", () => {
    always("a list of status unknown, and November's", {
      first: june.directions,
      differ: BOTH,
    });
  });
});
