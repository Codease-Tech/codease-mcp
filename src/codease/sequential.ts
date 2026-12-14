import type { RpcTransport } from './rpc.ts';

/**
 * Sequential queue: one request at a time; a failing request does not affect the ones after it.
 * The read and write gates share the same queue, so the server never receives parallel requests.
 */
export class SequentialRpc implements RpcTransport {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly inner: RpcTransport) {}

  call<T>(service: string, method: string, params: Record<string, unknown> = {}): Promise<T> {
    const outgoing = { ...params };
    const result = this.queue.then(() => this.inner.call<T>(service, method, outgoing));

    this.queue = result.catch(() => undefined);

    return result;
  }
}
