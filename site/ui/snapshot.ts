// [LAW:one-source-of-truth] xterm and motion both change outside React.
// Readers and event handlers can see the same value before React redraws.
export function snapshot<T>(current: T, same: (a: T, b: T) => boolean = Object.is) {
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
    show(next: T) {
      if (same(current, next)) return;
      current = next;
      for (const notify of listeners) notify();
    },
  };
}
