/** Waits before the second, third and fourth try of a download, in milliseconds. */
export const DOWNLOAD_WAITS: readonly number[] = [2000, 6000, 18000];

/** A status that says GitHub's storage failed, not that the file is missing: any 5xx, 429, and the 618 it has answered. */
const transient = (status: number): boolean => status === 429 || status >= 500;

/**
 * The response of `get(address)` when it is ok. A transient status (5xx, 429, 618) or a network error, which `fetch`
 * throws as a `TypeError`, is tried again after each of `waits`; any other refusal, a 404 included, throws at once with
 * its `status`, and anything else `get` throws is thrown at once as it is.
 */
export async function download(
  get: (address: string) => Promise<Response>,
  address: string,
  waits: readonly number[] = DOWNLOAD_WAITS,
): Promise<Response> {
  for (let tries = 1; ; tries += 1) {
    let failure: Error & { status?: number };
    let retry = true;
    try {
      const response = await get(address);
      if (response.ok) return response;
      failure = Object.assign(
        new Error(
          `${address} answered ${response.status} ${response.statusText}`.trim(),
        ),
        { status: response.status },
      );
      retry = transient(response.status);
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      failure = error;
    }
    if (!retry) throw failure;
    if (tries > waits.length) {
      failure.message = `${failure.message} after ${tries} tries`;
      throw failure;
    }
    await new Promise((resolve) => setTimeout(resolve, waits[tries - 1]));
  }
}
