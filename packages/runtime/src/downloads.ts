import { inflated } from "./archives.js";
import { relative } from "./files.js";
import { Refusal } from "./step.js";
import { crc32 } from "./zip-pack.js";

const END = 0x06054b50;
const END_LENGTH = 22;
const CENTRAL = 0x02014b50;
const CENTRAL_LENGTH = 46;
const LOCAL = 0x04034b50;
const LOCAL_LENGTH = 30;
const MOST_COMMENT = 0xffff;
const ZIP64_SIZE = 0xffffffff;
const ENCRYPTED = 0x0001;
const STORED = 0;
const DEFLATED = 8;
/** The most a download's files may come to together: a portal's is tens of megabytes. */
export const MOST_UNZIPPED = 512 * 1024 * 1024;

/**
 * Each file of a zip a person downloaded, by its path under the zip's own `name`, as an export holds it: folders and
 * macOS's `__MACOSX/` passed over, each file stored or deflated and checked against its CRC. A zip that is torn, holds
 * a path that is no path, or comes to more than `MOST_UNZIPPED` is refused, naming why.
 */
export async function unzipped(
  name: string,
  bytes: Uint8Array,
): Promise<Map<string, Uint8Array>> {
  const no = (why: string) => new Refusal(`${name} is no zip: ${why}`);
  const fields = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  let end = -1;
  for (
    let at = bytes.length - END_LENGTH;
    at >= Math.max(0, bytes.length - END_LENGTH - MOST_COMMENT);
    at--
  )
    if (fields.getUint32(at, true) === END) {
      end = at;
      break;
    }
  if (end < 0) throw no("it has no end of central directory record");
  const count = fields.getUint16(end + 10, true);
  let next = fields.getUint32(end + 16, true);
  const files = new Map<string, Uint8Array>();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (
      next + CENTRAL_LENGTH > bytes.length ||
      fields.getUint32(next, true) !== CENTRAL
    )
      throw no("its central directory is malformed");
    const flags = fields.getUint16(next + 8, true);
    const method = fields.getUint16(next + 10, true);
    const crc = fields.getUint32(next + 16, true);
    const compressed = fields.getUint32(next + 20, true);
    const size = fields.getUint32(next + 24, true);
    const nameLength = fields.getUint16(next + 28, true);
    const extraLength = fields.getUint16(next + 30, true);
    const commentLength = fields.getUint16(next + 32, true);
    const local = fields.getUint32(next + 42, true);
    let path: string;
    try {
      path = decoder.decode(
        bytes.subarray(
          next + CENTRAL_LENGTH,
          next + CENTRAL_LENGTH + nameLength,
        ),
      );
    } catch {
      throw no("a path is not in UTF-8");
    }
    next += CENTRAL_LENGTH + nameLength + extraLength + commentLength;
    if (path.endsWith("/") || path.startsWith("__MACOSX/")) continue;
    const parts = path.split("/");
    if (
      parts.some((part) => part === "" || part === "." || part === "..") ||
      path.includes("\\") ||
      path.includes("\0")
    )
      throw no(`it holds ${JSON.stringify(path)}, which is no path`);
    try {
      relative({ iri: "urn:zip:" }, path);
    } catch {
      throw no(`it holds ${JSON.stringify(path)}, which is no path`);
    }
    if ((flags & ENCRYPTED) !== 0) throw no(`${path} is encrypted`);
    if (method !== STORED && method !== DEFLATED)
      throw no(`${path} is compressed by method ${method}`);
    if (size === ZIP64_SIZE || compressed === ZIP64_SIZE)
      throw no("it has a ZIP64 field");
    total += size;
    if (total > MOST_UNZIPPED)
      throw no(`its files come to more than ${MOST_UNZIPPED} bytes`);
    if (
      local + LOCAL_LENGTH > bytes.length ||
      fields.getUint32(local, true) !== LOCAL
    )
      throw no(`${path} is not where its directory says`);
    const start =
      local +
      LOCAL_LENGTH +
      fields.getUint16(local + 26, true) +
      fields.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + compressed);
    const file =
      data.length !== compressed
        ? undefined
        : method === STORED
          ? data.slice()
          : await inflated(data, size);
    if (file === undefined || file.length !== size || crc32(file) !== crc)
      throw no(`${path} does not hold the bytes its directory says`);
    files.set(`${name}/${path}`, file);
  }
  return files;
}
