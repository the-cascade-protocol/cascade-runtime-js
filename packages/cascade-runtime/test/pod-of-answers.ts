// A pod for the reply checks made from rows the old questions gave, as the recorded fixtures hold them: each row of
// `entry/What it shows` is a fact of its entry, from its record, and the row of `pod/The person this pod is about` the
// person's facts, each cell's values behind the record that states them.
import type { PodFacts } from "cascade-runtime";

type Rows = readonly Readonly<Record<string, string | readonly string[]>>[];

const MEMBER = /^(\S+) (.*)$/s;

export function podOfAnswers(
  ask: (question: string) => Promise<Rows> | Rows,
): PodFacts {
  return {
    async facts() {
      return (await ask("entry/What it shows")).flatMap((row) => {
        const one = (cell: string | readonly string[] | undefined) =>
          cell === undefined ? undefined : [cell].flat()[0];
        const entry = one(row["entry"]);
        const field = one(row["field"]);
        const value = one(row["value"]);
        if (entry === undefined || field === undefined || value === undefined)
          return [];
        const part = one(row["part"]);
        return [
          {
            entry,
            field,
            value,
            record: one(row["from"]) ?? "",
            version: "",
            lead: one(row["lead"]) === "true",
            ...(part === undefined || part === "" ? {} : { part }),
          },
        ];
      });
    },
    async person() {
      const [row] = await ask("pod/The person this pod is about");
      if (row === undefined) return [];
      const subject = [row["subject"]].flat()[0] ?? "";
      return Object.entries(row).flatMap(([name, cell]) =>
        name === "subject"
          ? []
          : [cell].flat().flatMap((each) => {
              const [, record = "", value = each] = MEMBER.exec(each) ?? [];
              return [
                {
                  entry: subject,
                  field: name,
                  value,
                  record,
                  version: "",
                  lead: false,
                },
              ];
            }),
      );
    },
  };
}
