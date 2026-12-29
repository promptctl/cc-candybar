import {
  accepted,
  createTimedWorld,
  type Trace,
  type Receiver,
} from "@promptctl/candymotion";
import { step } from "./drive.js";
import { result } from "./result.js";
const scope = Symbol();
for (const reverse of [false, true])
  for (const b of [2, 5]) {
    const w = createTimedWorld(scope, step);
    const scalar = (initial: number) =>
      result(w.install({ id: Symbol(), initial }));
    const one = scalar(2),
      two = scalar(2),
      sum = scalar(0),
      response = scalar(0);
    const history: Trace<typeof scope>[] = [];
    result(w.trace([], (entry) => history.push(entry)));
    result(
      w.control(
        [accepted(sum)],
        (v) => v,
        (s, respond) => {
          if (s.result) respond((d) => d.set(response, s.result));
        },
      ),
    );
    let blocked = true;
    const loads: Receiver<number, number> = {
      receive: (inputs) => {
        if (blocked) throw Error("refused");
        return inputs.reduce((a, v) => a + v, 0);
      },
    };
    const [body, aJob, bJob] = result(
      w.edit((d) => {
        const receiver = d.receive([sum], loads, {
          initial: 0,
          evolve(_p, input) {
            const next = input ?? 0;
            return { next, output: [next], needs: [], occurrences: ["hit"] };
          },
        });
        const sender = (source: typeof one) =>
          d.contribute(
            receiver,
            { source: "sun", decide: () => "once" },
            (n: number) => n,
            [0],
            [accepted(source)],
            (v) => v,
          );
        const first = sender(reverse ? two : one),
          second = sender(reverse ? one : two);
        return [
          receiver,
          reverse ? second : first,
          reverse ? first : second,
        ] as const;
      }),
    );
    const payment = w.edit((d) => {
      d.submit(body, "sun", 2);
    });
    result(payment);
    result(w.set(two, b));
    const before = w.revision;
    const attempt = w.time.advance(1);
    if (
      attempt.accepted ||
      attempt.transfers.length ||
      history.at(-1)?.revision !== before ||
      result(w.read(sum)) !== 0
    )
      throw Error("rejected receipt");
    blocked = false;
    const acceptedStep = w.time.advance(1);
    result(acceptedStep);
    const n = 4 + b;
    const delivered = history.find((r) => r.revision === acceptedStep.revision);
    const submitted = history.find((r) => r.revision === payment.revision);
    if (
      result(w.read(sum)) !== n ||
      result(w.read(response)) !== n ||
      acceptedStep.transfers.length !== 3 ||
      delivered?.transfers.length !== 3 ||
      submitted?.submissions[0]?.to !== body ||
      delivered.occurrences[0] !== acceptedStep.occurrences[0] ||
      history.at(-1)?.cause.kind !== "response"
    )
      throw Error("incomplete delivery");
    const remaining = new Set([aJob, bJob, body]);
    for (const t of acceptedStep.transfers) {
      if (
        t.kind !== "contribution" ||
        t.source !== "sun" ||
        t.to !== body ||
        t.revision !== before + 1
      )
        throw Error("wrong receiver");
      const link = delivered.transfers.find((r) => r.id === t.id);
      if (link?.kind !== "contribution" || link.origin !== t.origin)
        throw Error("missing transfer");
      const origin = t.origin;
      if (origin.kind === "submission") {
        if (
          origin.revision !== payment.revision ||
          submitted.submissions[origin.index]?.source !== "sun" ||
          t.amount !== 2 ||
          !remaining.delete(body)
        )
          throw Error("lost submitted input");
      } else if (
        origin.owner === aJob
          ? t.amount !== 2 || !remaining.delete(aJob)
          : origin.owner !== bJob || t.amount !== b || !remaining.delete(bJob)
      )
        throw Error("wrong computed producer");
    }
    if (remaining.size) throw Error("lost source");
  }

{
  const w = createTimedWorld(scope, step);
  const scalar = () => result(w.install({ id: Symbol(), initial: 0 }));
  const stored = scalar(),
    unrelated = scalar();
  const load: Receiver<{ n: number }, number> = {
    receive: (values) => values.reduce((sum, v) => sum + v.n, 0),
  };
  const [port] = result(
    w.edit(
      (d) =>
        [
          d.receive([stored], load, {
            initial: 0,
            evolve(p, n) {
              const next = p + (n ?? 0);
              return { next, output: [next], needs: [] };
            },
          }),
        ] as const,
    ),
  );
  const prior = w.revision;
  const once = [() => result(w.set(unrelated, 77))];
  const scratch = { n: 2 };
  const payment = w.edit((d) => {
    for (let i = 0; i < 2; i++)
      d.submit(port, "sun", scratch, (v) => {
        once.shift()?.();
        return { ...v };
      });
  });
  result(payment);
  scratch.n = 99;
  const report = w.time.advance(1);
  if (
    payment.revision !== prior + 2 ||
    !report.accepted ||
    report.transfers.length !== 2 ||
    report.transfers.some(
      (t, index) =>
        t.kind !== "contribution" ||
        t.origin.kind !== "submission" ||
        t.origin.revision !== payment.revision ||
        t.origin.index !== index ||
        (t.amount as { n: number }).n !== 2,
    ) ||
    result(w.read(stored)) !== 4
  )
    throw Error("uncommitted submission identity");
}
