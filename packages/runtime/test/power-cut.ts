import { type Files, MemoryFiles, under } from "../src/files.js";

/**
 * Files that keep what is written and what has reached storage apart, and lose power at the call numbered `cutAt` once
 * `arm` is called: that call and every one after it throw, and `crashed` is what a disk holds then. A write reaches storage
 * only through `writeFlushed`, a `writeNew` asked to flush, or a `flush` of its path that ends before the cut; a file written and not flushed is, after
 * the cut, absent or its earlier bytes (`absent`), or there and empty (`empty`), as a journal that kept the name and not the
 * bytes leaves it. A removal reaches storage at once, the order that does the most harm.
 */
export class PowerCut implements Files {
  readonly iri = "urn:test:pod/";
  readonly #live = new Map<string, Uint8Array>();
  readonly #stored = new Map<string, Uint8Array>();
  readonly #loose = new Set<string>();
  #calls = 0;
  #armed = false;
  cutAt = Infinity;
  steps = 0;

  /** Everything written so far has reached storage, and the calls are counted from here. */
  arm(): void {
    for (const [path, bytes] of this.#live) this.#stored.set(path, bytes);
    this.#loose.clear();
    this.#armed = true;
    this.#calls = 0;
  }

  get cut(): boolean {
    return this.#calls >= this.cutAt;
  }

  #change(kind: string, path: string): void {
    if (!this.#armed) return;
    this.#calls += 1;
    this.steps = this.#calls;
    if (this.cut) throw new Error(`power cut at ${kind} ${path}`);
  }

  /** What the disk holds after the cut. */
  async crashed(loose: "absent" | "empty"): Promise<MemoryFiles> {
    const disk = new MemoryFiles(this.iri);
    const held = new Map(this.#stored);
    if (loose === "empty")
      for (const path of this.#loose)
        if (this.#live.has(path)) held.set(path, new Uint8Array());
    for (const [path, bytes] of held) await disk.write(path, bytes);
    return disk;
  }

  async read(path: string) {
    return this.#live.get(path);
  }

  async readRange(path: string, start: number, length: number) {
    return this.#live.get(path)?.slice(start, start + length);
  }

  async write(path: string, bytes: Uint8Array) {
    this.#change("write", path);
    this.#live.set(path, bytes);
    this.#loose.add(path);
  }

  async writeFlushed(path: string, bytes: Uint8Array) {
    this.#change("writeFlushed", path);
    this.#live.set(path, bytes);
    this.#stored.set(path, bytes);
    this.#loose.delete(path);
  }

  async writeNew(path: string, bytes: Uint8Array, flushed = false) {
    this.#change("writeNew", path);
    if (this.#live.has(path)) return false;
    this.#live.set(path, bytes);
    if (flushed) this.#stored.set(path, bytes);
    else this.#loose.add(path);
    return true;
  }

  async flush(paths: readonly string[]) {
    this.#change("flush", paths.join(" "));
    // A flush takes a turn of the event loop, and the power can be lost while it runs: then none of it has reached storage.
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (this.cut) throw new Error(`power cut during flush ${paths.join(" ")}`);
    // The model stores the bytes the path holds when the flush ends, so a rewrite of the path during the flush counts as
    // flushed. Sealed names are unique, so no path of a commit is rewritten while it flushes.
    for (const path of paths) {
      const bytes = this.#live.get(path);
      if (bytes !== undefined) this.#stored.set(path, bytes);
      this.#loose.delete(path);
    }
  }

  async remove(paths: readonly string[]) {
    for (const path of paths) {
      this.#change("remove", path);
      this.#live.delete(path);
      this.#stored.delete(path);
      this.#loose.delete(path);
    }
  }

  async list(folder: string) {
    return [...this.#live.keys()].filter((path) => under(folder, path)).sort();
  }
}
