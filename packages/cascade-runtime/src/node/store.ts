// `cascade-runtime/store`: the store an app keeps beside each pod it opens (#1124), given as `openPod`'s `store` option
// or a host's: `openPod(folder, { store: keptStore })`, then `pod.store` answers the store's calls.
export { keptStore } from "@cascade-runtime/pod-store/node";
