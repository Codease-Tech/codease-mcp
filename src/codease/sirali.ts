import type { RpcTransport } from './rpc.ts';

/**
 * Sıralı kuyruk: aynı anda tek istek gider; bir isteğin hatası sonrakileri etkilemez.
 * Okuma ve yazma kapıları aynı kuyruğu paylaşır, böylece sunucuya hiçbir zaman paralel istek gitmez.
 */
export class SiraliRpc implements RpcTransport {
  private kuyruk: Promise<unknown> = Promise.resolve();

  constructor(private readonly inner: RpcTransport) {}

  call<T>(service: string, method: string, params: Record<string, unknown> = {}): Promise<T> {
    const gidecek = { ...params };
    const sonuc = this.kuyruk.then(() => this.inner.call<T>(service, method, gidecek));

    this.kuyruk = sonuc.catch(() => undefined);

    return sonuc;
  }
}
