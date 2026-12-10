/**
 * Unified token-normalized cost and cache-rate calculator across all harnesses.
 * Eliminates CLI self-reported list-price distortion (e.g. claude-code total_cost_usd
 * vs dsh token pricing) and handles Anthropic vs OpenAI cached-token semantics accurately.
 */

const DEFAULT_INPUT_PRICE_PER_1M = 0.14;
const DEFAULT_CACHED_PRICE_PER_1M = 0.035;
const DEFAULT_OUTPUT_PRICE_PER_1M = 0.28;

/**
 * Determine whether `input_tokens` already includes `cached_tokens` for a given protocol.
 * - OpenAI Chat Completions reports `prompt_tokens` inclusive of `prompt_cache_hit_tokens`.
 * - Anthropic Messages / Claude Code / dsh Anthropic reports uncached `input_tokens`
 *   separately from `cache_read_input_tokens` + `cache_creation_input_tokens`.
 */
export function isInputInclusiveOfCache(modelConfig, usage = null) {
  if (typeof usage?.input_includes_cached === "boolean") {
    return usage.input_includes_cached;
  }
  return (
    modelConfig?.protocol === "openai-chat-completions" ||
    modelConfig?.protocol === "openai-responses"
  );
}

/**
 * Compute effective cache hit rate in [0, 1] without exceeding 100%.
 */
export function effectiveCacheHitRate(inputTokens, cachedTokens, inclusiveOfCache = false) {
  const inp = Math.max(0, Number(inputTokens) || 0);
  const cached = Math.max(0, Number(cachedTokens) || 0);
  if (cached <= 0) return 0;
  const totalInput = inclusiveOfCache ? Math.max(inp, cached) : inp + cached;
  if (totalInput <= 0) return 0;
  return Number(Math.min(1, cached / totalInput).toFixed(3));
}

/**
 * Calculate token-normalized USD cost from usage tokens and configured model rates,
 * while preserving any raw CLI-reported cost separately for skew auditing.
 */
export function calculateNormalizedCostUsd(usage, modelConfig = null) {
  const inp = Math.max(0, Number(usage?.input_tokens) || 0);
  const cached = Math.max(0, Number(usage?.cached_tokens) || 0);
  const out = Math.max(0, Number(usage?.output_tokens) || 0);
  const inclusive = isInputInclusiveOfCache(modelConfig, usage);
  const uncachedInput = inclusive ? Math.max(0, inp - cached) : inp;
  const effectiveTotalInput = inclusive ? Math.max(inp, cached) : inp + cached;

  const inpRate = Number(modelConfig?.input_price_per_1m ?? DEFAULT_INPUT_PRICE_PER_1M);
  const cachedRate = Number(modelConfig?.cached_price_per_1m ?? DEFAULT_CACHED_PRICE_PER_1M);
  const outRate = Number(modelConfig?.output_price_per_1m ?? DEFAULT_OUTPUT_PRICE_PER_1M);

  const normalizedCost =
    (uncachedInput * inpRate + cached * cachedRate + out * outRate) / 1_000_000;
  const reportedCost =
    typeof usage?.cost_usd === "number" && Number.isFinite(usage.cost_usd)
      ? Number(usage.cost_usd.toFixed(4))
      : null;

  return {
    normalized_cost_usd: Number(normalizedCost.toFixed(4)),
    reported_cost_usd: reportedCost,
    uncached_input_tokens: uncachedInput,
    effective_total_input_tokens: effectiveTotalInput,
    cache_hit_rate: effectiveCacheHitRate(inp, cached, inclusive)
  };
}
