// The gates a test clicks a config through: the very derivation the loader
// judged the config by (src/daemon/foundations/gates.ts), so a test gates as
// a session does.

import type { DslConfig } from "../../src/config/dsl-types";
import { GATES } from "../../src/daemon/foundations/gates";
import type { Gate } from "../../src/daemon/foundations/validator-registry";

export const stateGate = (config: DslConfig): Gate =>
  GATES.state.gateFor(config);

export const configGate = (config: DslConfig): Gate =>
  GATES.config.gateFor(config);
