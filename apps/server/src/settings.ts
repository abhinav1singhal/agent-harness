import { AnthropicProvider, DEFAULT_BUDGET, DEFAULT_PRICES, type Price } from "@harness/agent-core";
import type { Budget } from "@harness/protocol";
import type { Store } from "@harness/store";
import { z } from "zod";
import type { RunConfig } from "./harness.js";

export const DEFAULT_MODEL = "claude-haiku-5-5";
export const DEFAULT_CEILING_USD = 10;
export const WARN_AT = 0.8;
export const MODELS = Object.keys(DEFAULT_PRICES);

/** What the Settings screen may change. Every field is optional so a patch can be small. */
export const SettingsPatch = z
  .object({
    apiKey: z.string().trim().min(10).max(500).optional(),
    clearApiKey: z.boolean().optional(),
    model: z.string().min(1).max(100).optional(),
    monthlyCeilingUsd: z.number().positive().max(100_000).optional(),
    perRun: z
      .object({
        maxTurns: z.number().int().positive().max(1000).optional(),
        maxTokens: z.number().int().positive().max(50_000_000).optional(),
        maxWallMs: z.number().int().positive().max(24 * 3600_000).optional(),
        maxCostUsd: z.number().positive().max(1000).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type SettingsPatch = z.infer<typeof SettingsPatch>;

export interface SpendState {
  spentUsd: number;
  ceilingUsd: number;
  remainingUsd: number;
  fraction: number;
  warn: boolean;
  blocked: boolean;
  /** Start of the month being counted (UTC), as a time in ms. */
  since: number;
}

/** What the browser is allowed to see. The key itself is never in here. */
export interface PublicSettings {
  apiKeySet: boolean;
  apiKeyHint?: string;
  apiKeySource?: "settings" | "environment";
  model: string;
  models: string[];
  monthlyCeilingUsd: number;
  perRun: Budget;
  spend: SpendState;
}

const K = { apiKey: "apiKey", model: "model", ceiling: "monthlyCeilingUsd", perRun: "perRun", prices: "prices" };

export function monthStart(now = Date.now()): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

/** Settings and the monthly spend gate (FR-16, FR-18). */
export class Settings {
  constructor(
    private store: Store,
    private env: NodeJS.ProcessEnv = process.env,
    private now: () => number = Date.now,
    private makeProvider: (apiKey: string) => RunConfig["provider"] = (apiKey) => new AnthropicProvider({ apiKey }),
  ) {}

  private apiKey(): { key: string; source: "settings" | "environment" } | undefined {
    const stored = this.store.getSetting(K.apiKey);
    if (stored) return { key: stored, source: "settings" };
    if (this.env.ANTHROPIC_API_KEY) return { key: this.env.ANTHROPIC_API_KEY, source: "environment" };
    return undefined;
  }

  private json<T>(key: string, fallback: T): T {
    const raw = this.store.getSetting(key);
    if (!raw) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }

  ceiling(): number {
    return this.json<number>(K.ceiling, DEFAULT_CEILING_USD);
  }

  perRun(): Budget {
    return { ...DEFAULT_BUDGET, ...this.json<Partial<Budget>>(K.perRun, {}) };
  }

  spend(): SpendState {
    const since = monthStart(this.now());
    const spentUsd = this.store.spendSince(since);
    const ceilingUsd = this.ceiling();
    const fraction = spentUsd / ceilingUsd;
    return {
      spentUsd,
      ceilingUsd,
      remainingUsd: Math.max(0, ceilingUsd - spentUsd),
      fraction,
      warn: fraction >= WARN_AT && fraction < 1,
      blocked: fraction >= 1,
      since,
    };
  }

  get(): PublicSettings {
    const k = this.apiKey();
    return {
      apiKeySet: !!k,
      apiKeyHint: k ? `…${k.key.slice(-4)}` : undefined,
      apiKeySource: k?.source,
      model: this.store.getSetting(K.model) ?? DEFAULT_MODEL,
      models: MODELS,
      monthlyCeilingUsd: this.ceiling(),
      perRun: this.perRun(),
      spend: this.spend(),
    };
  }

  /** Validates and saves. Returns the new public settings, or the reason the patch was refused. */
  update(input: unknown): { ok: true; settings: PublicSettings } | { ok: false; reason: string } {
    const parsed = SettingsPatch.safeParse(input);
    if (!parsed.success) return { ok: false, reason: parsed.error.issues.map((i) => `${i.path.join(".") || "settings"}: ${i.message}`).join("; ") };
    const p = parsed.data;
    if (p.apiKey !== undefined && p.clearApiKey) return { ok: false, reason: "Set or clear the key, not both." };
    if (p.apiKey !== undefined) this.store.setSetting(K.apiKey, p.apiKey);
    if (p.clearApiKey) this.store.setSetting(K.apiKey, "");
    if (p.model !== undefined) this.store.setSetting(K.model, p.model);
    if (p.monthlyCeilingUsd !== undefined) this.store.setSetting(K.ceiling, JSON.stringify(p.monthlyCeilingUsd));
    if (p.perRun) this.store.setSetting(K.perRun, JSON.stringify({ ...this.json<object>(K.perRun, {}), ...p.perRun }));
    return { ok: true, settings: this.get() };
  }

  /** Read fresh for every run, so a change in Settings applies to the next run without a restart. */
  runConfig(): RunConfig {
    const spend = this.spend();
    const k = this.apiKey();
    return {
      provider: k ? this.makeProvider(k.key) : undefined,
      model: this.store.getSetting(K.model) ?? DEFAULT_MODEL,
      budget: this.perRun(),
      prices: this.json<Record<string, Price>>(K.prices, {}),
      spend: {
        blocked: spend.blocked,
        remainingUsd: spend.remainingUsd,
        reason: spend.blocked
          ? `Monthly spend ceiling reached ($${spend.spentUsd.toFixed(2)} of $${spend.ceilingUsd.toFixed(2)}). Raise it in Settings to continue.`
          : undefined,
      },
    };
  }
}
