import {
  nextChunkSize,
  paceEnginePrefill,
  pacePrefill,
  type PrefillLogits,
  type PrefillPipeline,
} from "../../site/ui/prefill-pace";

interface FakeLogits extends PrefillLogits {
  readonly id: number;
  disposed: boolean;
}

function fakePipeline(opts: {
  prefillChunkSize?: number;
  outerChunks?: number[][];
  stepMs?: number[];
  failOnForward?: number;
} = {}) {
  const events: string[] = [];
  const attached = new Set<FakeLogits>();
  const created: FakeLogits[] = [];
  let clock = 0;
  let nextId = 0;
  let forwardCount = 0;
  const stepMs = opts.stepMs ?? [];

  const pipeline: PrefillPipeline = {
    prefillChunkSize: opts.prefillChunkSize ?? 1024,
    device: {
      async sync() {
        const dt = stepMs[forwardCount - 1] ?? 400;
        clock += dt;
        events.push(`sync:${forwardCount}`);
      },
    },
    tvm: {
      detachFromCurrentScope<T>(value: T): T {
        const logits = value as unknown as FakeLogits;
        if (!attached.has(logits)) throw new Error(`detach of untracked logits ${logits.id}`);
        attached.delete(logits);
        events.push(`detach:${logits.id}`);
        return value;
      },
    },
    async forwardPrefill() {
      const chunks = opts.outerChunks ?? [Array.from({ length: 80 }, (_, i) => i)];
      let finalLogits: PrefillLogits | undefined;
      try {
        for (let i = 0; i < chunks.length; i++) {
          const chunk = chunks[i]!;
          const out = await pipeline.embedAndForward([chunk], chunk.length);
          if (i === chunks.length - 1) finalLogits = pipeline.tvm.detachFromCurrentScope(out);
        }
        return finalLogits;
      } finally {
        for (const item of attached) item.dispose();
        attached.clear();
      }
    },
    async embedAndForward(inputData: readonly unknown[], inputDataLen: number) {
      forwardCount++;
      if (opts.failOnForward === forwardCount) throw new Error("simulated forward error");
      events.push(`forward:${inputDataLen}`);
      const id = ++nextId;
      const logits: FakeLogits = {
        id,
        disposed: false,
        dispose() {
          if (this.disposed) throw new Error(`double dispose of logits ${id}`);
          this.disposed = true;
          events.push(`dispose:${id}`);
        },
      };
      created.push(logits);
      attached.add(logits);
      // Verify the flattened tokens match the declared length.
      if (inputData.every(Array.isArray)) {
        const total = inputData.reduce((sum, arr) => sum + arr.length, 0);
        if (total !== inputDataLen) throw new Error(`length mismatch: ${total} vs ${inputDataLen}`);
      }
      return logits;
    },
  };

  return { pipeline, events, attached, created, now: () => clock };
}

test("nextChunkSize shrinks on slow chunks, grows only on fast full chunks, and respects hysteresis", () => {
  const bounds = { min: 8, max: 256, growBelowMs: 300, shrinkAboveMs: 900 };
  expect(nextChunkSize(64, 64, 1000, bounds)).toBe(32);
  // Even a slow partial tail chunk triggers shrink.
  expect(nextChunkSize(64, 12, 950, bounds)).toBe(32);
  expect(nextChunkSize(8, 8, 1200, bounds)).toBe(8);
  // Fast full chunk doubles up to max.
  expect(nextChunkSize(32, 32, 200, bounds)).toBe(64);
  expect(nextChunkSize(256, 256, 100, bounds)).toBe(256);
  // Fast partial tail chunk never falsely grows chunk size.
  expect(nextChunkSize(64, 10, 50, bounds)).toBe(64);
  // Inside hysteresis band, chunk size stays steady.
  expect(nextChunkSize(64, 64, 500, bounds)).toBe(64);
});

test("pacePrefill syncs after each sub-chunk, disposes intermediate logits, and keeps the final logits live", async () => {
  // 65 tokens with fixed 32-token chunks -> 32, 32, 1 (exercises the 1-token tail).
  const harness = fakePipeline({
    outerChunks: [Array.from({ length: 65 }, (_, i) => i)],
    stepMs: [500, 500, 50],
  });
  pacePrefill(harness.pipeline, { now: harness.now });

  const finalLogits = (await harness.pipeline.forwardPrefill()) as FakeLogits;
  expect(harness.created).toHaveLength(3);
  expect(harness.created[0]!.disposed).toBe(true);
  expect(harness.created[1]!.disposed).toBe(true);
  expect(finalLogits).toBe(harness.created[2]);
  expect(finalLogits.disposed).toBe(false);
  expect(harness.events).toEqual([
    "forward:32",
    "sync:1",
    "detach:1",
    "dispose:1",
    "forward:32",
    "sync:2",
    "detach:2",
    "dispose:2",
    "forward:1",
    "sync:3",
    "detach:3",
  ]);
});

test("pacePrefill disposes prior outer chunk logits before starting the next outer chunk", async () => {
  const harness = fakePipeline({
    outerChunks: [
      Array.from({ length: 32 }, (_, i) => i),
      Array.from({ length: 32 }, (_, i) => i + 32),
    ],
    stepMs: [500, 500],
  });
  pacePrefill(harness.pipeline, { now: harness.now });

  const finalLogits = (await harness.pipeline.forwardPrefill()) as FakeLogits;
  expect(harness.created[0]!.disposed).toBe(true);
  expect(finalLogits).toBe(harness.created[1]);
  expect(finalLogits.disposed).toBe(false);
  // Logits from outer chunk 0 must be released before outer chunk 1 forwards.
  expect(harness.events.indexOf("dispose:1")).toBeLessThan(harness.events.lastIndexOf("forward:32"));
});

test("pacePrefill adapts chunk size mid-prefill and leaves decode calls unpaced", async () => {
  // Chunk 1 (32 tokens, 200ms) grows -> 64.
  // Chunk 2 (64 tokens, 1100ms) shrinks -> 32.
  // Chunk 3 (32 tokens, 500ms) stays -> 32.
  const harness = fakePipeline({
    outerChunks: [Array.from({ length: 128 }, (_, i) => i)],
    stepMs: [200, 1100, 500],
  });
  const controller = pacePrefill(harness.pipeline, { now: harness.now });

  await harness.pipeline.forwardPrefill();
  expect(harness.events.filter((e) => e.startsWith("forward:"))).toEqual([
    "forward:32",
    "forward:64",
    "forward:32",
  ]);
  expect(controller.chunkSize).toBe(32);

  // Decode calls outside forwardPrefill pass straight through without extra sync.
  harness.events.length = 0;
  await harness.pipeline.embedAndForward([[42]], 1);
  expect(harness.events).toEqual(["forward:1"]);
});

test("pacePrefill recovers cleanly when a sub-chunk fails mid-prefill", async () => {
  const harness = fakePipeline({
    outerChunks: [Array.from({ length: 64 }, (_, i) => i)],
    stepMs: [500],
    failOnForward: 2,
  });
  pacePrefill(harness.pipeline, { now: harness.now });

  await expect(harness.pipeline.forwardPrefill()).rejects.toThrow("simulated forward error");
  // First chunk's logits were already disposed before chunk 2 threw.
  expect(harness.created[0]!.disposed).toBe(true);
  // Decode still passes straight through after a failed prefill.
  harness.events.length = 0;
  await harness.pipeline.embedAndForward([[7]], 1);
  expect(harness.events).toEqual(["forward:1"]);
});

test("paceEnginePrefill patches a WebLLM-shaped engine and warns if a real engine changes shape", () => {
  const harness = fakePipeline();
  const warnings: string[] = [];
  const engine = {
    reload: async () => {},
    loadedModelIdToPipeline: new Map([["Qwen3.5-9B-q4f16_1-MLC", harness.pipeline]]),
  };
  expect(paceEnginePrefill(engine, "Qwen3.5-9B-q4f16_1-MLC", (m) => warnings.push(m))).toBe(true);
  expect(warnings).toEqual([]);

  // Minimal mock engine (as in build tests) returns false without warning.
  expect(paceEnginePrefill({ chat: { completions: { create: () => {} } } }, "m", (m) => warnings.push(m))).toBe(false);
  expect(warnings).toEqual([]);

  // Real-shaped engine missing its pipeline warns loudly instead of failing silently.
  expect(paceEnginePrefill({ reload: async () => {} }, "Qwen3.5-9B-q4f16_1-MLC", (m) => warnings.push(m))).toBe(false);
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("Qwen3.5-9B-q4f16_1-MLC");
});
