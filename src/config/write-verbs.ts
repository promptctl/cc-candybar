// [LAW:one-way-deps] The two write verbs, defined below everything that names
// them: the click wire's vocabulary, and the config's write gates, whose
// messages name the wire a key's writes travel over.
export const VERB_SET_STATE = "set-state";
// [LAW:one-source-of-truth] `persist`'s twin of set-state/step-state: writes
// land in a config FILE of the session's chain (the one durable store),
// spliced in place so comments survive, and reach the bar through the SAME
// file-watcher path a hand edit already takes. Args: `[sessionId, layer, key,
// value]`.
export const VERB_SET_CONFIG = "set-config";
