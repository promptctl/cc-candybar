// The consumer's entry: the probe, with physics behind a dynamic import so a
// page that never asks for it never loads it.
import "./page-types";
import { run } from "./probe";

window.motionProbe = { run: (options) => run({ ...options, loadPhysics: () => import("./physics") }) };
