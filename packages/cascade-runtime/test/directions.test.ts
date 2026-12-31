import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { claimingImport } from "./claiming.js";
import { openWithSession, written } from "./writing.js";

// Two prescriptions of one medicine, through the calls an app makes: of two active ones whose directions differ, the one
// written last is shown first, and the entry and the review say that the two differ; one its source marked entered in
// error gives the entry nothing while the other is not. The cases are one pod's medicines, brought in in every order, and
// with each record's name the lesser in turn, as neither may decide.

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

/** What a prescription its source marked entered in error on a day states. */
const inError = (day: string) => ({
  status: "entered-in-error",
  ...changed(day),
});

/** The issues' cases, each two prescriptions of a medicine named by the case. */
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
  "November's marked in error since": [
    { ...june, more: changed("2026-06-01") },
    { ...november, more: inError("2026-12-01") },
  ],
  "June's marked in error since": [
    { ...june, more: inError("2026-12-01") },
    { ...november, more: changed("2026-11-02") },
  ],
  "both marked in error, June's last": [
    { ...june, more: inError("2026-12-02") },
    { ...november, more: inError("2026-12-01") },
  ],
  "June's, and a list marked in error with an earlier start": [
    { ...june, more: changed("2026-06-01") },
    {
      ...november,
      more: {
        resourceType: "MedicationStatement",
        effectivePeriod: { start: "2026-05-01" },
        ...inError("2026-12-01"),
      },
    },
  ],
} satisfies Record<string, readonly [Prescription, Prescription]>;
type Case = keyof typeof CASES;
const NAMES = Object.keys(CASES) as Case[];

/** Which of each case's two a file holds. */
type Side = 0 | 1;

/** The medicine's name as one of its two prescriptions words it. */
const worded = (name: string, side: Side) =>
  `${name} · ${side === 0 ? "June" : "November"}`;

/** A file of one side of every case, or of both; `swapped` gives the second the lesser id. */
const file = (sides: readonly Side[], swapped: boolean) =>
  fileOf(
    NAMES.flatMap((name) =>
      sides.map((side) => ({ name, side, says: CASES[name][side] })),
    ),
    swapped,
  );

/** One prescription of a medicine, as a document gives it. */
interface Given {
  readonly name: string;
  readonly side: Side;
  readonly says: Prescription;
}

function fileOf(
  prescriptions: readonly Given[],
  swapped = false,
): Map<string, Uint8Array> {
  const own = (resourceType: string, id: string, more: object) => ({
    fullUrl: `${HOSPITAL}/${resourceType}/${id}`,
    resource: { resourceType, id, ...more },
  });
  const idOf = (name: string, side: Side) =>
    `rx-${name.replace(/[^A-Za-z]/g, "").slice(0, 50)}-${(side === 0) === swapped ? "b" : "a"}`;
  const bundle = {
    resourceType: "Bundle",
    type: "collection",
    entry: [
      own("Patient", "p1", {
        name: [{ family: "Example", given: ["Synthetic"] }],
        birthDate: "1980-01-01",
      }),
      ...prescriptions.map(({ name, side, says }) => {
        const { written: day, directions, more = {}, namesTheOther } = says;
        const { resourceType = "MedicationRequest", ...rest } = more;
        const dosage = [{ text: directions }];
        return own(String(resourceType), idOf(name, side), {
          medicationCodeableConcept: { text: worded(name, side) },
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
                  reference: `${HOSPITAL}/MedicationRequest/${idOf(name, 0)}`,
                },
              }),
          ...rest,
        });
      }),
    ],
  };
  return new Map([
    ["original.json", new TextEncoder().encode(JSON.stringify(bundle))],
  ]);
}

/** What an app shows of a medicine: which one names it, its lead's words, its status and days, and the words of those that differ. */
interface Shown {
  readonly name: string;
  readonly first: string;
  readonly status: string | null | undefined;
  readonly date: string | null | undefined;
  readonly started: string | undefined;
  readonly written: string | undefined;
  readonly differ: readonly string[];
}

type Opened = Awaited<ReturnType<typeof openWithSession>>;

const listed = ({ pod }: Opened) =>
  pod.store.entries({
    kind: "medication",
    status: "all",
    limit: 99,
    include: ["members", "history"],
  }).items;
const medicineOf = (name: string | null | undefined) =>
  String(name).split(" · ")[0]!;

/** What the pod shows of each case, its files imported in turn and each case's two said to be one medicine. */
async function shownAfter(
  files: readonly Map<string, Uint8Array>[],
): Promise<Map<string, Shown>> {
  const opened = await openWithSession();
  try {
    for (const each of files) await bring(opened, each);
    await join(opened);
    return shownIn(opened);
  } finally {
    await opened.pod.close();
  }
}

const bring = async (
  { pod, session }: Opened,
  given: Map<string, Uint8Array>,
) => written(await claimingImport(pod, session, given));

/** Says that the two records of each medicine are one. */
async function join(opened: Opened): Promise<void> {
  const refs = new Map<string, string[]>();
  for (const { name, members } of listed(opened))
    refs.set(medicineOf(name), [
      ...(refs.get(medicineOf(name)) ?? []),
      ...(members as readonly { ref: string }[]).map(({ ref }) => ref),
    ]);
  for (const members of refs.values()) {
    assert.equal(members.length, 2);
    written(
      await opened.session.write.judge({
        id: `urn:uuid:${crypto.randomUUID()}`,
        verdict: "same",
        members,
      }),
    );
  }
}

/** What the pod shows of each medicine, by its name. */
function shownIn(opened: Opened): Map<string, Shown> {
  const { store } = opened.pod;
  const reviewed = store
    .review()
    .filter(({ kind }) => String(kind) === "directions-differ");
  return new Map(
    listed(opened).map((item) => {
      const words = (member: unknown) =>
        (member as { fields: { field: string; value: string }[] }).fields.find(
          ({ field }) => field.endsWith("#dosageText"),
        )?.value ?? "";
      const members = item.members as readonly {
        record: string;
        lead: boolean;
      }[];
      const entry = store.entry(item.ref!)!;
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
        medicineOf(item.name),
        {
          name: String(item.name).split(" · ")[1] ?? "",
          first: words(members.find(({ lead }) => lead)),
          status: item.status,
          date: entry.date,
          started: item.history?.started,
          written: item.history?.written,
          differ: (review?.names ?? [])
            .map(({ iri }) =>
              words(members.find(({ record }) => record === iri)),
            )
            .sort(),
        },
      ];
    }),
  );
}

const shows = (name: string, { directions, written: day }: Prescription) => ({
  name,
  first: directions,
  status: "active",
  date: day,
  started: undefined,
  written: day,
});
const JUNE = shows("June", june);
const NOVEMBER = shows("November", november);
const BOTH = [june.directions, november.directions];

describe("two prescriptions of one medicine · store.entries(), store.entry(), store.review()", () => {
  const shown = new Map<string, Shown[]>();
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

  it("shows nothing of a prescription, or a list, marked in error since, while the other is not", () => {
    always("November's marked in error since", { ...JUNE, differ: [] });
    always("June's marked in error since", { ...NOVEMBER, differ: [] });
    always("June's, and a list marked in error with an earlier start", {
      ...JUNE,
      differ: [],
    });
  });

  it("shows the one changed last at its source, in error, where both are", () => {
    always("both marked in error, June's last", {
      ...JUNE,
      status: "entered-in-error",
      differ: [],
    });
  });

  it("shows November's again once its source takes the mark back, in whatever order its three documents are brought in", async () => {
    const [first, marked, restored] = [
      { ...november, more: changed("2026-11-02") },
      { ...november, more: inError("2026-12-01") },
      { ...november, more: changed("2026-12-02") },
    ] as const;
    const orders = [
      [first, marked, restored],
      [first, restored, marked],
      [marked, first, restored],
      [marked, restored, first],
      [restored, first, marked],
      [restored, marked, first],
    ] as const;
    // What each medicine shows once the documents up to one are in: June's while the newest of them is the mark.
    const expected = (documents: readonly Prescription[]) =>
      documents.includes(marked) && !documents.includes(restored)
        ? { ...JUNE, differ: [] }
        : { ...NOVEMBER, differ: BOTH };
    const names = ["one", "two", "three", "four", "five", "six"];
    const opened = await openWithSession();
    try {
      for (const round of [0, 1, 2]) {
        await bring(
          opened,
          fileOf(
            names.flatMap((name, at): Given[] => [
              ...(round === 0 ? [{ name, side: 0, says: june } as const] : []),
              { name, side: 1, says: orders[at]![round]! },
            ]),
          ),
        );
        if (round === 0) await join(opened);
        assert.deepEqual(
          shownIn(opened),
          new Map(
            [...shownIn(opened).keys()].map((name) => [
              name,
              expected(orders[names.indexOf(name)]!.slice(0, round + 1)),
            ]),
          ),
        );
      }
    } finally {
      await opened.pod.close();
    }
  });

  it("shows the person's own entry beside a prescription in error, and the prescription beside an entry of theirs in error", async () => {
    const opened = await openWithSession();
    try {
      for (const [name, says, entered] of [
        ["theirs", inError("2026-12-01"), "active"],
        ["the document's", changed("2026-11-02"), "entered-in-error"],
      ] as const) {
        await bring(
          opened,
          fileOf([{ name, side: 1, says: { ...november, more: says } }]),
        );
        written(
          await opened.session.write.enter({
            id: `urn:uuid:${crypto.randomUUID()}`,
            records: [
              {
                kind: "medication",
                fields: {
                  drugName: worded(name, 0),
                  prescribedOrReported: "prescribed",
                  workflowStatus: entered,
                  prescriptionWrittenDate: june.written,
                  structuredDosage: { dosageText: june.directions },
                },
              },
            ],
          }),
        );
      }
      await join(opened);
      assert.deepEqual(
        shownIn(opened),
        new Map([
          ["the document's", { ...NOVEMBER, differ: [] }],
          ["theirs", { ...JUNE, differ: [] }],
        ]),
      );
    } finally {
      await opened.pod.close();
    }
  });
});
