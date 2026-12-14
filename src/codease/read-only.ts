import { ForbiddenCall } from '../errors.ts';
import type { RpcTransport } from './rpc.ts';

/**
 * Every call that may reach the server in phase 1. Key: "service/method" (lower case).
 * Any call not in the list is rejected without touching the network.
 */
const ALLOWED: ReadonlySet<string> = new Set([
  'folders/getfoldertree',
  'folders/listprocesses',
  'processes/get',
  'processversions/getdiagram',
  'processversions/get',
  'processversions/editgraph',
  // read-only data query (the platform runs GetData; the caller needs the right to the process named in Referrer)
  'datastore/executequery',
  // start steps of a folder's processes (read only; used by list_start_steps)
  'domain/getprocessstartinfo',
]);

/**
 * Read-only gate + sequential queue.
 *
 * - `editGraph` passes only with `readOnly === true`: without `readOnly` the server locks the version and sets its state to
 *   Editing; an active version stops being active (ProcessVersionManager.EditGraph).
 * - One request at a time; a failing request does not affect the ones after it.
 */
export class ReadOnlyRpc implements RpcTransport {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly inner: RpcTransport) {}

  call<T>(service: string, method: string, params: Record<string, unknown> = {}): Promise<T> {
    const key = `${service}/${method}`.toLowerCase();

    if (!ALLOWED.has(key)) return Promise.reject(new ForbiddenCall(service, method));

    // The checked object is the one sent: the caller cannot change it afterwards.
    const outgoing = { ...params };

    if (key === 'processversions/editgraph' && outgoing.readOnly !== true) {
      return Promise.reject(new ForbiddenCall(service, method, 'may only be called with readOnly: true'));
    }

    const result = this.queue.then(() => this.inner.call<T>(service, method, outgoing));

    this.queue = result.catch(() => undefined);

    return result;
  }
}
