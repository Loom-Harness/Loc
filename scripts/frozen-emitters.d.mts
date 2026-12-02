export declare const FROZEN_SOURCES: {
  platform: Record<string, string[]>;
  framework: Record<string, string[]>;
  pack: Record<string, string[]>;
};
export declare const LOCK_PATH: string;
export declare const LEDGER_PATH: string;
export declare const KINDS: string[];
export declare const MAX_REVIEW_DAYS: number;

/** One frozen path whose content is neither locked nor declared. */
export interface FrozenChange {
  path: string;
  /** `null` for a deleted file. */
  hash: string | null;
}

export declare function hashFrozenSources(): Record<string, string>;
export declare function readJson<T>(rel: string, fallback: T): T;
export declare function declaredHashes(
  lock: Record<string, string>,
  ledger: readonly { files: Record<string, string | null> }[],
): Map<string, Set<string | null>>;
export declare function undeclaredChanges(
  current: Record<string, string>,
  lock: Record<string, string>,
  ledger: readonly { files: Record<string, string | null> }[],
): FrozenChange[];
