// `cascade-runtime/store`: the store every pod keeps beside it (#1124), which `openPod` uses unless its `store` option
// gives another way to keep it; `pod.store` answers the store's calls.
export { keptStore } from "@cascade-runtime/pod-store/node";
