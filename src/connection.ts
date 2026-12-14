import { findEnvironment, readToken } from './config.ts';
import { getContext } from './context.ts';
import { Platform } from './codease/platform.ts';
import { RpcClient } from './codease/rpc.ts';
import { ReadOnlyRpc } from './codease/read-only.ts';
import { SequentialRpc } from './codease/sequential.ts';
import { Writer } from './codease/writer.ts';
import { WriteGateRpc } from './codease/write-gate.ts';
import { AppError } from './errors.ts';

/**
 * Opens the read (Platform) and write (Writer) ends for an environment. Both share one sequential queue: the server never
 * receives parallel requests. Reads go through the read-only gate, writes through the write gate. Never logs in by itself.
 * In a web session the user's CodEase culture (from the context) is sent with every call, so platform answers are localised.
 */
export function openConnection(environmentName: string, fetchImpl?: typeof fetch): { platform: Platform; writer: Writer } {
  const environment = findEnvironment(environmentName);
  const token = readToken(environment.name);

  if (!token) throw new AppError(`Not logged in to "${environment.name}". Run this in a terminal: npm run login -- ${environment.name}`, 401);

  const client = new RpcClient({ baseUrl: environment.address, token, culture: getContext()?.culture ?? null, ...(fetchImpl ? { fetchImpl } : {}) });
  const sequential = new SequentialRpc(client);
  const platform = new Platform(new ReadOnlyRpc(sequential), environment.name);

  return { platform, writer: new Writer(environment, platform, new WriteGateRpc(sequential)) };
}
