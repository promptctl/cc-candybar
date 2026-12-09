// MobX's Node development build has the computed teardown the renderer uses.
// Select it before loading any renderer module, regardless of the caller's shell.
process.env.NODE_ENV = "development";
await import("./measure-effects.js");
