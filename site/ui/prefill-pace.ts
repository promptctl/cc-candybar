// WebKit arms a 3-second watchdog on every committed Metal command buffer,
// starting at queue.submit() time. WebLLM's compiled Qwen3.5 modules default
// to 1,024-token prefill chunks queued back-to-back without syncing between
// chunks, which exceeds 3 seconds on larger prompts and kills the GPU device.
//
// Pacing prefill into smaller synced sub-chunks avoids the watchdog in Safari
// and also cuts prefill latency in Chrome by keeping Qwen3.5's hybrid
// DeltaNet/attention working set cache-resident. Disposing each intermediate
// chunk's unused logits before the next chunk prevents TVM's storage pool from
// allocating a fresh ~121 MB GPU buffer per chunk.

export interface PrefillLogits {
  dispose(): void;
}

export interface PrefillPipeline {
  readonly prefillChunkSize: number;
  readonly device: { sync(): Promise<void> };
  readonly tvm: { detachFromCurrentScope<T>(value: T): T };
  forwardPrefill(...args: unknown[]): Promise<unknown>;
  embedAndForward(inputData: readonly unknown[], inputDataLen: number): Promise<PrefillLogits>;
}

export interface PrefillPaceBounds {
  readonly initial: number;
  readonly min: number;
  readonly max: number;
  readonly growBelowMs: number;
  readonly shrinkAboveMs: number;
}

export interface PrefillPaceOptions {
  readonly bounds?: Partial<PrefillPaceBounds>;
  readonly now?: () => number;
}

const DEFAULT_BOUNDS: PrefillPaceBounds = {
  initial: 32,
  min: 8,
  max: 256,
  // 3x hysteresis band keeps steady-state chunk size well under WebKit's 3s
  // watchdog without oscillating after doubling or halving.
  growBelowMs: 300,
  shrinkAboveMs: 900,
};

// [LAW:dataflow-not-control-flow] Adapt chunk size strictly from measured GPU
// execution time rather than branching on browser user-agent strings.
export function nextChunkSize(
  current: number,
  ran: number,
  elapsedMs: number,
  bounds: Pick<PrefillPaceBounds, "min" | "max" | "growBelowMs" | "shrinkAboveMs">,
): number {
  if (elapsedMs > bounds.shrinkAboveMs) return Math.max(bounds.min, Math.floor(current / 2));
  if (ran === current && elapsedMs < bounds.growBelowMs) return Math.min(bounds.max, current * 2);
  return current;
}

function isTokenArrays(inputData: readonly unknown[]): inputData is readonly (readonly number[])[] {
  return inputData.every((entry) => Array.isArray(entry));
}

function release(tvm: PrefillPipeline["tvm"], logits: PrefillLogits | undefined) {
  if (!logits) return;
  tvm.detachFromCurrentScope(logits);
  logits.dispose();
}

// [LAW:single-enforcer] One wrapper governs chunk size, GPU sync boundaries,
// and intermediate logits disposal for every prefill call on this pipeline.
export function pacePrefill(pipeline: PrefillPipeline, options: PrefillPaceOptions = {}) {
  const max = Math.max(1, Math.min(options.bounds?.max ?? DEFAULT_BOUNDS.max, pipeline.prefillChunkSize));
  const min = Math.max(1, Math.min(options.bounds?.min ?? DEFAULT_BOUNDS.min, max));
  const bounds: PrefillPaceBounds = {
    initial: Math.max(min, Math.min(options.bounds?.initial ?? DEFAULT_BOUNDS.initial, max)),
    min,
    max,
    growBelowMs: options.bounds?.growBelowMs ?? DEFAULT_BOUNDS.growBelowMs,
    shrinkAboveMs: options.bounds?.shrinkAboveMs ?? DEFAULT_BOUNDS.shrinkAboveMs,
  };
  const now = options.now ?? (() => performance.now());
  const originalPrefill = pipeline.forwardPrefill.bind(pipeline);
  const originalForward = pipeline.embedAndForward.bind(pipeline);

  let chunkSize = bounds.initial;
  let inPrefill = false;
  let previousOuterLogits: PrefillLogits | undefined;

  pipeline.forwardPrefill = async (...args: unknown[]) => {
    inPrefill = true;
    previousOuterLogits = undefined;
    try {
      return await originalPrefill(...args);
    } finally {
      inPrefill = false;
      previousOuterLogits = undefined;
    }
  };

  pipeline.embedAndForward = async (inputData: readonly unknown[], inputDataLen: number) => {
    if (!inPrefill) return originalForward(inputData, inputDataLen);
    // Dispose the preceding outer prefill chunk's unused logits before allocating
    // intermediates for this chunk so TVM reuses its backing storage buffer.
    release(pipeline.tvm, previousOuterLogits);
    previousOuterLogits = undefined;

    if (!isTokenArrays(inputData) || inputDataLen <= 1) {
      const logits = await originalForward(inputData, inputDataLen);
      await pipeline.device.sync();
      previousOuterLogits = logits;
      return logits;
    }

    const tokens = inputData.length === 1 ? inputData[0]! : inputData.flat();
    let offset = 0;
    let lastLogits: PrefillLogits | undefined;
    while (offset < tokens.length) {
      const size = Math.min(chunkSize, tokens.length - offset);
      const slice = tokens.slice(offset, offset + size);
      release(pipeline.tvm, lastLogits);
      lastLogits = undefined;
      const start = now();
      lastLogits = await originalForward([slice], slice.length);
      await pipeline.device.sync();
      chunkSize = nextChunkSize(chunkSize, slice.length, now() - start, bounds);
      offset += size;
    }
    if (!lastLogits) throw new Error("Prefill chunk contained no tokens.");
    previousOuterLogits = lastLogits;
    return lastLogits;
  };

  return {
    get chunkSize() {
      return chunkSize;
    },
  };
}

// [LAW:parse-dont-validate] Verify WebLLM's internal pipeline shape at the
// boundary rather than casting blindly.
function isPrefillPipeline(value: unknown): value is PrefillPipeline {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  const device = candidate["device"];
  const tvm = candidate["tvm"];
  return (
    typeof candidate["prefillChunkSize"] === "number" &&
    candidate["prefillChunkSize"] > 0 &&
    typeof candidate["forwardPrefill"] === "function" &&
    typeof candidate["embedAndForward"] === "function" &&
    typeof device === "object" &&
    device !== null &&
    typeof (device as Record<string, unknown>)["sync"] === "function" &&
    typeof tvm === "object" &&
    tvm !== null &&
    typeof (tvm as Record<string, unknown>)["detachFromCurrentScope"] === "function"
  );
}

// [LAW:no-silent-failure] WebLLM exposes no public hook for prefill chunking
// or inter-chunk GPU sync. If a future WebLLM upgrade changes this internal
// layout on a real engine, warn explicitly instead of silently regressing Safari.
export function paceEnginePrefill(
  engine: unknown,
  modelId: string,
  warn: (message: string) => void = (message) => console.warn(message),
): boolean {
  if (typeof engine !== "object" || engine === null) return false;
  const record = engine as Record<string, unknown>;
  const map = record["loadedModelIdToPipeline"];
  const pipeline = map instanceof Map ? map.get(modelId) : undefined;
  if (isPrefillPipeline(pipeline)) {
    pacePrefill(pipeline);
    return true;
  }
  if (typeof record["reload"] === "function" || map !== undefined) {
    warn(`Qwen could not pace WebLLM prefill for ${modelId}: unexpected pipeline shape.`);
  }
  return false;
}
