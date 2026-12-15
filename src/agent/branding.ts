import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const VARIANTS = ['logo-light', 'logo-dark'] as const;
export type Variant = (typeof VARIANTS)[number];

export const MAX_LOGO_BYTES = 1024 * 1024;

const TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', svg: 'image/svg+xml' };

export const isVariant = (v: string): v is Variant => (VARIANTS as readonly string[]).includes(v);

/** The image kind by its first bytes (the declared content type is not trusted); null when it is not a supported logo image. */
export function detectImage(buf: Buffer): 'png' | 'jpg' | 'webp' | 'svg' | null {
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length > 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';

  const head = buf.subarray(0, 600).toString('utf8').replace(/^﻿/, '').trimStart();

  if ((head.startsWith('<svg') || head.startsWith('<?xml') || head.startsWith('<!--') || head.startsWith('<!DOCTYPE svg')) && /<svg[\s>]/.test(buf.subarray(0, 4000).toString('utf8'))) return 'svg';

  return null;
}

/** Logos an administrator uploaded, kept in one folder (`logo-light.png`, `logo-dark.svg`, …); without an upload the built-in file is served. */
export class Branding {
  constructor(private readonly dir: string, private readonly defaults: Record<Variant, string>) {}

  private find(variant: Variant): { file: string; type: string } | null {
    for (const ext of Object.keys(TYPES)) {
      const file = join(this.dir, `${variant}.${ext}`);

      if (existsSync(file)) return { file, type: TYPES[ext] };
    }

    return null;
  }

  /** The image to serve for a variant: the uploaded one, else the built-in default. */
  read(variant: Variant): { body: Buffer; type: string; custom: boolean } | null {
    const custom = this.find(variant);

    if (custom) return { body: readFileSync(custom.file), type: custom.type, custom: true };
    if (!existsSync(this.defaults[variant])) return null;

    return { body: readFileSync(this.defaults[variant]), type: 'image/png', custom: false };
  }

  isCustom(variant: Variant): boolean {
    return this.find(variant) !== null;
  }

  /** Stores an upload; returns false when the bytes are not a supported image. */
  save(variant: Variant, body: Buffer): boolean {
    const kind = detectImage(body);

    if (!kind || body.length > MAX_LOGO_BYTES) return false;

    this.reset(variant);
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(join(this.dir, `${variant}.${kind}`), body, { mode: 0o644 });

    return true;
  }

  reset(variant: Variant): void {
    for (const ext of Object.keys(TYPES)) rmSync(join(this.dir, `${variant}.${ext}`), { force: true });
  }
}
