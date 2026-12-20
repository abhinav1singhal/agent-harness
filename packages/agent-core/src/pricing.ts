import type { TokenUsage } from "./types";

/** Dollars per million tokens. */
export interface Price {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/**
 * Default list prices as published in Dec 2026 (Anthropic pricing page, via press coverage).
 * Haiku 5.5 is the cheap default; its higher rates apply to prompts over 100,000 tokens, which the
 * run budget keeps us well under. Prices change: override them in settings (FR-18), do not edit here
 * without checking https://platform.claude.com/docs/en/about-claude/pricing.
 */
export const DEFAULT_PRICES: Record<string, Price> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
};

/** Used when a model has no known price. Deliberately high so an unknown model cannot slip under the cap. */
export const FALLBACK_PRICE: Price = { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 };

export function priceFor(model: string, overrides: Record<string, Price> = {}): Price {
  return overrides[model] ?? DEFAULT_PRICES[model] ?? FALLBACK_PRICE;
}

export function costOf(usage: TokenUsage, price: Price): number {
  return (
    (usage.inputTokens * price.input +
      usage.outputTokens * price.output +
      usage.cacheReadTokens * price.cacheRead +
      usage.cacheWriteTokens * price.cacheWrite) /
    1_000_000
  );
}

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
  };
}

export const ZERO_USAGE: TokenUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
