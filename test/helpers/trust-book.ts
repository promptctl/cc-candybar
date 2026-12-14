import type { TrustBook } from "../../src/daemon/effect-interpreter";

// A turn that answered nothing: its book takes no write.
export const NO_ANSWERS: TrustBook = { stateDir: "", answers: [], said() {} };
