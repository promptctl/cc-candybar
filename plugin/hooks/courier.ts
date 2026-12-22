// Delivers an instance's observations to the cc-candybar host. A report is
// sent once; a claim (a focused instance's observation) is held and renewed
// until something newer replaces it. Its effects are the two ports the
// wiring binds to `$.http.fetch` and `$.clock.sleep`.

import { CLAIM_RENEW_MS, claims, type Observation } from "./observation";

// The host's HTTP answer, as `$.http.fetch` resolves it for any status.
export interface Answer {
  readonly ok: boolean;
  readonly status: number;
  readonly text: string;
}

export interface Ports {
  // Resolves with the host's answer, whatever it answered; rejects when no
  // answer came (no host, a reset, Claude Code's 30 s abort).
  readonly post: (observation: Observation) => Promise<Answer>;
  readonly sleep: (ms: number) => Promise<void>;
  // [LAW:no-silent-failure] What went wrong in a send, said where the
  // instance can say it: a report that found no host, or a throw.
  readonly failed: (error: unknown) => void;
}

// [LAW:no-ambient-temporal-coupling] A claim that found no host is tried
// again after a wait that doubles to a cap, only while it is still the
// instance's newest observation: a down host costs one instance, the focused
// one, a request per cap.
const RETRY_FIRST_MS = 1_000;
const RETRY_CAP_MS = 30_000;
export const retryWait = (failures: number): number =>
  Math.min(RETRY_FIRST_MS * 2 ** failures, RETRY_CAP_MS);

export class Courier {
  private newest: Observation | null = null;
  // The newest observation, when it is a report that found no host. A host
  // comes up after the sessions that start it, so an instance's first reports
  // often find none; the next sight sends it again (`again`), with no timer.
  private undelivered: Observation | null = null;
  // [LAW:single-enforcer] The one live attempt at the newest claim: a renewal,
  // a retry or a newer observation takes a new token, and every pending
  // callback of an older one finds it is not the token and does nothing.
  private attempt = 0;

  constructor(private readonly ports: Ports) {}

  send(observation: Observation): void {
    this.newest = observation;
    this.undelivered = null;
    this.attempt += 1;
    if (claims(observation.said)) this.claim(observation, 0);
    else this.report(observation);
  }

  // A sight that changed nothing: a report that found no host goes again.
  again(): void {
    const report = this.undelivered;
    if (report !== null) this.report(report);
  }

  // [LAW:single-enforcer] What delivered means, by the answer's HTTP status
  // class. A 5xx is a host that could not take it now (closing, a throw, its
  // timeout): nothing was delivered, as with no host. A 4xx answers these
  // bytes, and sending them again cannot change it: said, and delivered.
  private deliver(observation: Observation): Promise<void> {
    return this.ports.post(observation).then((answer) => {
      if (answer.ok) return;
      const refusal = new Error(
        `host refused (${answer.status}): ${answer.text}`,
      );
      if (answer.status >= 500) throw refusal;
      this.ports.failed(refusal);
    });
  }

  private report(observation: Observation): void {
    this.undelivered = null;
    this.deliver(observation).catch((error: unknown) => {
      if (this.newest === observation) this.undelivered = observation;
      this.ports.failed(error);
    });
  }

  private claim(observation: Observation, failures: number): void {
    const mine = ++this.attempt;
    const live = (): boolean =>
      this.attempt === mine && this.newest === observation;
    this.deliver(observation).then(
      // The host ended the live claim itself (a newer copy or seq stands):
      // renewing would be ended the same way, so the claim rests until the
      // next change.
      () => {
        if (live()) this.attempt += 1;
      },
      () => {
        if (!live()) return;
        const parked = ++this.attempt;
        this.ports
          .sleep(retryWait(failures))
          .then(() => {
            if (this.attempt === parked && this.newest === observation)
              this.claim(observation, failures + 1);
          })
          .catch(this.ports.failed);
      },
    );
    // Issued while this one is still held, so the host never sees a gap.
    this.ports
      .sleep(CLAIM_RENEW_MS)
      .then(() => {
        if (live()) this.claim(observation, 0);
      })
      .catch(this.ports.failed);
  }
}
