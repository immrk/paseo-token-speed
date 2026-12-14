import { realpathSync, statSync } from "node:fs";
import { sep } from "node:path";

export function statFingerprint(filePath: string): string | null {
  try {
    const stat = statSync(filePath, { bigint: true });
    if (!stat.isFile()) return null;
    return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
  } catch {
    return null;
  }
}

export function compositeFingerprint(filePaths: readonly string[]): string | null {
  const primary = filePaths[0] ? statFingerprint(filePaths[0]) : null;
  if (!primary) return null;
  const parts = [primary];
  for (let i = 1; i < filePaths.length; i += 1) {
    parts.push(statFingerprint(filePaths[i]) ?? "missing");
  }
  return parts.join("|");
}

export function resolveSafePath(candidatePath: string, allowedRootDir: string): string | null {
  try {
    const realRoot = realpathSync(allowedRootDir);
    const realCandidate = realpathSync(candidatePath);
    const prefix = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`;
    if (realCandidate === realRoot || realCandidate.startsWith(prefix)) {
      return realCandidate;
    }
    return null;
  } catch {
    return null;
  }
}

interface CacheEntry<T> {
  fingerprint: string;
  value: T;
  touchedAt: number;
}

export class FingerprintCache<T> {
  private readonly entries = new Map<string, CacheEntry<T>>();
  private readonly maxEntries: number;

  constructor(maxEntries = 128) {
    this.maxEntries = maxEntries;
  }

  get(key: string, fingerprint: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry || entry.fingerprint !== fingerprint) return undefined;
    entry.touchedAt = Date.now();
    return entry.value;
  }

  getStale(key: string): T | undefined {
    return this.entries.get(key)?.value;
  }

  set(key: string, fingerprint: string, value: T): void {
    this.entries.set(key, { fingerprint, value, touchedAt: Date.now() });
    if (this.entries.size > this.maxEntries) {
      let oldestKey: string | null = null;
      let oldestTime = Infinity;
      for (const [k, v] of this.entries) {
        if (v.touchedAt < oldestTime) {
          oldestTime = v.touchedAt;
          oldestKey = k;
        }
      }
      if (oldestKey !== null) {
        this.entries.delete(oldestKey);
      }
    }
  }

  clear(): void {
    this.entries.clear();
  }
}
