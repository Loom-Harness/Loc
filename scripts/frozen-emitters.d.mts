export declare const FROZEN_SOURCES: {
  platform: Record<string, string[]>;
  framework: Record<string, string[]>;
  pack: Record<string, string[]>;
};
export declare const LOCK_PATH: string;
export declare const LEDGER_DIR: string;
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
/** One declaration file of the ledger. */
export interface Declaration {
  /** The declaration file, and the source path it names (null: not `.json`). */
  file: string;
  path: string | null;
  kind?: string;
  why?: string;
  reviewUntil?: string;
  hash?: string | null;
}

export declare function readLedger(dir?: string): Declaration[];
export declare function declaredHashes(
  lock: Record<string, string>,
  ledger: readonly Pick<Declaration, "path" | "hash">[],
): Map<string, Set<string | null>>;
export declare function undeclaredChanges(
  current: Record<string, string>,
  lock: Record<string, string>,
  ledger: readonly Pick<Declaration, "path" | "hash">[],
): FrozenChange[];
