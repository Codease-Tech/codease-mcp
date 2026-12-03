/** Giriş zinciri için küçük çerez kavanozu. Tek site (CodEase kökü) için yeterlidir. */
export class CookieJar {
  private readonly values = new Map<string, string>();

  absorb(response: Response): void {
    const headers = response.headers as Headers & { getSetCookie?: () => string[] };
    const list = headers.getSetCookie ? headers.getSetCookie() : [];

    for (const line of list) {
      const [pair] = line.split(';');
      const eq = pair.indexOf('=');

      if (eq <= 0) continue;

      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      const expires = /expires=([^;]+)/i.exec(line)?.[1];

      // Silinen çerez (geçmiş tarih) kavanozdan çıkarılır.
      if ((expires && Date.parse(expires) < Date.now()) || /max-age=0\b/i.test(line)) {
        this.values.delete(name);
        continue;
      }

      this.values.set(name, value);
    }
  }

  header(): string {
    return [...this.values].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  has(name: string): boolean {
    return this.values.has(name);
  }

  get(name: string): string | undefined {
    return this.values.get(name);
  }
}
