// [LAW:one-source-of-truth] Native panels and installed motion consumers
// share one scheduler. Importing the clock never loads graphics or WASM.
export * from "../../packages/motion/src/scheduler.js";
