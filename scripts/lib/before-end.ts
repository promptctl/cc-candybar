// Wait for a fact already being observed (such as a child identity lookup).
// The owner can abandon the observation; side effects belong after this await.
export async function beforeEnd<T>(
  answer: Promise<T>,
  end: AbortSignal,
): Promise<T> {
  const stopped = Promise.withResolvers<never>();
  const stop = () => stopped.reject(end.reason);
  end.addEventListener("abort", stop, { once: true });
  if (end.aborted) stop();
  try {
    return await Promise.race([answer, stopped.promise]);
  } finally {
    end.removeEventListener("abort", stop);
  }
}
