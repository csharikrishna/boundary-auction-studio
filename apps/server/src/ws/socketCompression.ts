/** Production startup permits only 4; higher bounded values are for development and benchmark experiments. */
export const DEFAULT_WS_COMPRESSION_CONCURRENCY = 4;
const ALLOWED_CONCURRENCY = new Set([4, 8, 16, 32]);

export function socketCompressionOptions(raw?: string) {
  const value = raw?.trim();
  const requested = value && /^\d+$/.test(value) ? Number(value) : DEFAULT_WS_COMPRESSION_CONCURRENCY;
  return {
    threshold: 2048,
    serverNoContextTakeover: true,
    clientNoContextTakeover: true,
    concurrencyLimit: ALLOWED_CONCURRENCY.has(requested) ? requested : DEFAULT_WS_COMPRESSION_CONCURRENCY,
  };
}
