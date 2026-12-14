import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { userError } from '../errors.ts';
import type { Message } from './llm/types.ts';

export interface Session {
  id: string;
  tenant: string;
  user: string;
  /** The session's work root (`Context.root`); the directory is created 0700. */
  root: string;
  history: Message[];
  /** True while a turn runs; a busy session is not cleaned up and accepts no second request. */
  busy: boolean;
  /** Approvals the running turn is waiting for (confirmation id → resolver). */
  pending: Map<string, (approved: boolean) => void>;
  lastUsed: number;
}

/** In-memory sessions and their work directories on disk. The session id is unguessable (UUID v4) and only opens for its owner. */
export class SessionStore {
  private readonly sessions = new Map<string, Session>();
  private readonly now: () => number;

  constructor(private readonly o: { root: string; ttlMinutes: () => number; now?: () => number; perUserLimit?: number }) {
    this.now = o.now ?? Date.now;
  }

  create(tenant: string, user: string): Session {
    this.cleanup();

    const limit = this.o.perUserLimit ?? 5;
    const existing = [...this.sessions.values()].filter((x) => x.tenant === tenant && x.user === user).length;

    if (existing >= limit) throw userError('chat.sessionLimit', { limit }, 429);

    const id = randomUUID();
    const root = join(this.o.root, id);

    mkdirSync(this.o.root, { recursive: true });
    mkdirSync(root, { mode: 0o700 });
    chmodSync(root, 0o700);

    const session: Session = { id, tenant, user, root, history: [], busy: false, pending: new Map(), lastUsed: this.now() };

    this.sessions.set(id, session);

    return session;
  }

  get(id: string, tenant: string, user: string): Session {
    const session = this.sessions.get(id);

    if (!session || session.tenant !== tenant || session.user !== user) throw userError('chat.sessionNotFound', {}, 404);

    session.lastUsed = this.now();

    return session;
  }

  /** Deletes expired (and not busy) sessions with their directories; returns how many were removed. */
  cleanup(): number {
    const limit = this.now() - this.o.ttlMinutes() * 60_000;
    let removed = 0;

    for (const [id, session] of this.sessions) {
      if (session.busy || session.lastUsed > limit) continue;

      this.remove(id, session);
      removed++;
    }

    return removed;
  }

  deleteAll(): void {
    for (const [id, session] of this.sessions) this.remove(id, session);
  }

  private remove(id: string, session: Session): void {
    this.sessions.delete(id);
    rmSync(session.root, { recursive: true, force: true });
  }
}
