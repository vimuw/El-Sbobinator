// Small helpers shared by the bench commands (bench.ts for phase 2, phase1.ts for phase 1).

import { createHash } from 'node:crypto';

export type Options = Record<string, string | true>;

export const pct = (value: number) => `${(value * 100).toFixed(1)}%`;
export const pad3 = (n: number) => String(n).padStart(3, '0');
export const sleep = (sec: number) => new Promise(done => setTimeout(done, sec * 1000));
export const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
export const mib = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MB`;

export const opt = (options: Options, name: string, fallback: string) => (typeof options[name] === 'string' ? (options[name] as string) : fallback);
export const list = (value: string) => value.split(',').map(item => item.trim()).filter(Boolean);

export function slugify(title: string): string {
  return title.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'lezione';
}

/** GEMINI_API_KEYS (comma-separated) or GEMINI_API_KEY. */
export function apiKeys(): string[] {
  const keys = list(process.env.GEMINI_API_KEYS ?? process.env.GEMINI_API_KEY ?? '');
  if (!keys.length) throw new Error('Imposta GEMINI_API_KEY (o GEMINI_API_KEYS separate da virgola).');
  return keys;
}
