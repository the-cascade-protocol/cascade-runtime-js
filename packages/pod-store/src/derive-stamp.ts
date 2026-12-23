/**
 * The version of what this package derives from a pod's files: the SQL of the store's tables and views and the code that
 * works its rows out. A store kept beside a pod is made again when the stamp differs, and not otherwise, so a release
 * that changes only how the store is read keeps it. Raise it with any change to the code or SQL listed as deriving in
 * test/derive-stamp.test.ts, which fails until it is.
 */
export const DERIVE_STAMP = 26;
