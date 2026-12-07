// [LAW:one-source-of-truth] The sessions a renderer store moved since the
// host was last told, in the order they last moved: what the turn's stored
// writes carry.

import type { SessionId } from "../daemon/foundations/session-id";

export class StoredMoves {
  private readonly moved = new Set<SessionId>();

  put(session: SessionId): void {
    this.moved.delete(session);
    this.moved.add(session);
  }

  // Nothing is owed of a session the host removed.
  forget(session: SessionId): void {
    this.moved.delete(session);
  }

  drain<W>(write: (session: SessionId) => W): W[] {
    const writes = [...this.moved].map((session) => write(session));
    this.moved.clear();
    return writes;
  }
}
