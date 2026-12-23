import { ForbiddenCall } from '../errors.ts';
import type { RpcTransport } from './rpc.ts';

/**
 * Every call that may reach the server in phase 2 ("service/method", lower case).
 * Creating a folder is allowed (create_folder, only inside the folders open for writing); deleting/copying versions, processes or folders and changing permissions are DELIBERATELY absent:
 * no tool makes these calls, and even if one were written by mistake it is rejected here without touching the network.
 * changeState passes only with state: "Active" (activate_version), "Archived" (archive_version) or "TestMode" (set_version_test).
 * Starting a work item (initiateByProcess) and work item actions (getRenderInfo, commit) are called only for processes in a write-enabled folder.
 * The checks on which version and which folder may be written live in Writer.
 */
const ALLOWED: ReadonlySet<string> = new Set([
  // read
  'folders/getfoldertree',
  'folders/listprocesses',
  'processes/get',
  'processversions/get',
  // write
  'folders/create',
  'processes/create',
  'processversions/createversion',
  'processversions/editgraph',
  'processversions/savegraph',
  'processversions/validateforpublish',
  'processversions/commitgraph',
  'processversions/discardgraph',
  'locks/release',
  'processversions/changestate',
  'domain/getprocessstartinfo',
  'domain/initiatebyprocess',
  'workitems/getrenderinfo',
  'workitems/commit',
]);

const STATES: ReadonlySet<unknown> = new Set(['Active', 'Archived', 'TestMode']);

export class WriteGateRpc implements RpcTransport {
  constructor(private readonly inner: RpcTransport) {}

  call<T>(service: string, method: string, params: Record<string, unknown> = {}): Promise<T> {
    const name = `${service}/${method}`.toLowerCase();

    if (!ALLOWED.has(name)) {
      return Promise.reject(new ForbiddenCall(service, method, 'this operation is not done through MCP'));
    }

    if (name === 'processversions/changestate' && !STATES.has(params.state)) {
      return Promise.reject(new ForbiddenCall(service, method, 'only the states "Active", "Archived" and "TestMode" are allowed'));
    }

    return this.inner.call<T>(service, method, { ...params });
  }
}
