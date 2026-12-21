// The same entry with no physics dependency at all: the baseline the physics
// entry's bytes are compared against.
import "./page-types";
import { run } from "./probe";

window.motionProbe = { run: (options) => run({ ...options, loadPhysics: () => Promise.reject(new Error("this build has no physics")) }) };
