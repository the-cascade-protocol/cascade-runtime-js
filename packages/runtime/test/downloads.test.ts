import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, it } from "node:test";
import { MOST_UNZIPPED, unzipped } from "../src/downloads.js";
import { Refusal } from "../src/step.js";
import { zipOf, type ZipEntry } from "./zip.js";

const bytes = (value: string): Uint8Array => new TextEncoder().encode(value);
const file = (path: string, more: Partial<ZipEntry> = {}): ZipEntry => ({
  path,
  bytes: bytes(`{"path": ${JSON.stringify(path)}}`),
  deflate: true,
  ...more,
});

/** The zip of one file, its directory naming it `count` times under other names, each entry pointing at the same data. */
function sharing(count: number): Uint8Array {
  const one = zipOf([file("f000.json")]);
  const fields = new DataView(one.buffer, one.byteOffset, one.length);
  const end = one.length - 22;
  const size = fields.getUint32(end + 12, true);
  const offset = fields.getUint32(end + 16, true);
  const central = one.slice(offset, offset + size);
  const centrals = Array.from({ length: count }, (_, n) => {
    const copy = central.slice();
    copy.set(bytes(`f${String(n).padStart(3, "0")}.json`), 46);
    return copy;
  });
  const tail = one.slice(end);
  const tailFields = new DataView(tail.buffer);
  tailFields.setUint16(8, count, true);
  tailFields.setUint16(10, count, true);
  tailFields.setUint32(12, size * count, true);
  return new Uint8Array(
    Buffer.concat([one.subarray(0, offset), ...centrals, tail]),
  );
}

/** A zip whose comment ends in an end record of no files, whose own comment length is not what follows it. */
function hidingAnEnd(): Uint8Array {
  const zip = zipOf([file("a.json")], { comment: "x".repeat(29) });
  const fake = new DataView(zip.buffer, zip.length - 29, 22);
  fake.setUint32(0, 0x06054b50, true);
  for (let at = 4; at < 20; at += 2) fake.setUint16(at, 0, true);
  fake.setUint16(20, 3, true);
  return zip;
}

/**
 * A zip a person downloaded is read by the same reader as a pod's own archives, and refused for what that reader
 * refuses: a path held twice, entries sharing their data, a path that is not UTF-8 or no path, a declared size deflate
 * cannot give, and files coming to more than an export may.
 */
describe("Reading a zip a person downloaded · unzipped()", () => {
  it("reads each file under the zip's name, passing over folders and macOS's `__MACOSX/`", async () => {
    const read = await unzipped(
      "download.zip",
      zipOf([
        { path: "records/", bytes: new Uint8Array() },
        file("records/a.json"),
        file("__MACOSX/records/._a.json"),
      ]),
    );
    assert.deepEqual([...read.keys()], ["download.zip/records/a.json"]);
  });

  it("finds the zip's end record by its comment, not an end record hidden in the comment", async () => {
    assert.deepEqual(
      [...(await unzipped("download.zip", hidingAnEnd())).keys()],
      ["download.zip/a.json"],
    );
  });

  it("reads a zip held in the zip as a folder of its files, and one held deeper as a file", async () => {
    const deeper = zipOf([file("c.json")]);
    const inner = zipOf([
      file("b/b.json"),
      { path: "deeper.zip", bytes: deeper },
    ]);
    const read = await unzipped(
      "download.zip",
      zipOf([
        file("a.json"),
        { path: "inner.zip", bytes: inner, deflate: true },
      ]),
    );
    assert.deepEqual([...read.keys()].sort(), [
      "download.zip/a.json",
      "download.zip/inner.zip/b/b.json",
      "download.zip/inner.zip/deeper.zip",
    ]);
  });

  it("refuses a zip it cannot read whole and alone, naming why", async () => {
    const huge = randomBytes(600_000);
    const cases: [string, Uint8Array, RegExp][] = [
      [
        "a path held twice",
        zipOf([file("a.json"), file("a.json")]),
        /^download\.zip is no zip: .*a\.json twice/,
      ],
      [
        "entries sharing their data",
        sharing(400),
        /^download\.zip is no zip: its entries overlap/,
      ],
      [
        "a path in another encoding than UTF-8, though it reads as UTF-8",
        zipOf([
          file("a.json", {
            flags: 0,
            name: new Uint8Array([0xc3, 0xa9, 0x2e, 0x6a]),
          }),
        ]),
        /^download\.zip is no zip: a path is not in UTF-8/,
      ],
      [
        "a path with a colon",
        zipOf([file("c:a.json")]),
        /^download\.zip is no zip: .*no path/,
      ],
      [
        "an empty path",
        zipOf([file("")]),
        /^download\.zip is no zip: .*no path/,
      ],
      [
        "a size deflate cannot give",
        zipOf([file("a.json", { size: 1_000_000 })]),
        /^download\.zip is no zip: .*more than deflate gives/,
      ],
      [
        "files coming to more than an export may",
        zipOf([
          { path: "a.json", bytes: huge, method: 8, size: 300_000_000 },
          { path: "b.json", bytes: huge, method: 8, size: 300_000_000 },
        ]),
        new RegExp(
          `^download\\.zip is too large to import: its files come to more than ${MOST_UNZIPPED / 1024 / 1024} MiB`,
        ),
      ],
      [
        "a zip held in it that is torn",
        zipOf([
          { path: "inner.zip", bytes: zipOf([file("a.json")], { torn: true }) },
        ]),
        /^download\.zip\/inner\.zip is no zip: .*no end of central directory record/,
      ],
    ];
    for (const [what, zip, why] of cases)
      await assert.rejects(
        unzipped("download.zip", zip),
        (error: unknown) => error instanceof Refusal && why.test(error.message),
        what,
      );
  });
});
