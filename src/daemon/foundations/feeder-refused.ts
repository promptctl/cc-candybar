// [LAW:types-are-the-program] What every bar shows of one shipped feeder's
// place whose latest start was refused (src/daemon/feeder-refusals.ts),
// about its refusal file: one file is one place, so a refusal whose reason
// changes stays one message.
export interface FeederRefusedWarning {
  readonly kind: "feeder-refused";
  readonly file: string;
  readonly message: string;
}
