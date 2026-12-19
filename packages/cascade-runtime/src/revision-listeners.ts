/**
 * Tells each listener of a pod's new revision, as both pods do: a listener's throw, and the promise it returns
 * rejecting, are its own, so neither fails the call nor keeps the next listener from being told, and none is waited for.
 */
export function tellListeners(
  listeners: Iterable<(revision: string) => unknown>,
  revision: string,
): void {
  for (const listener of [...listeners])
    try {
      Promise.resolve(listener(revision)).catch(() => undefined);
    } catch {
      // A listener's own failure is its own.
    }
}
