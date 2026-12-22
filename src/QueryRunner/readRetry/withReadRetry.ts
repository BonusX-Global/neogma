import { isRetryableError } from 'neo4j-driver';

import type { ReadRetryOptions } from '../QueryRunner.types';

const DEFAULT_MAX_RETRY_TIME_MS = 30_000;
const DEFAULT_INITIAL_RETRY_DELAY_MS = 500;
const MAX_RETRY_DELAY_MS = 5_000;
const JITTER_FACTOR = 0.2;

const getDelay = (initialDelay: number, retries: number): number => {
  const delay = Math.min(initialDelay * 2 ** retries, MAX_RETRY_DELAY_MS);
  return delay * (1 - JITTER_FACTOR + Math.random() * 2 * JITTER_FACTOR);
};

/**
 * Runs the callback again, with an increasing delay, while it fails with an error which the driver marks as retryable.
 * Throws the last error when the next attempt would start after the maximum retry time.
 */
export const withReadRetry = async <T>(
  callback: () => Promise<T>,
  options: ReadRetryOptions,
): Promise<T> => {
  const maxRetryTime = options.maxRetryTimeMs ?? DEFAULT_MAX_RETRY_TIME_MS;
  const initialDelay =
    options.initialRetryDelayMs ?? DEFAULT_INITIAL_RETRY_DELAY_MS;
  const startedAt = Date.now();

  for (let retries = 0; ; retries++) {
    try {
      return await callback();
    } catch (err) {
      const delay = getDelay(initialDelay, retries);
      const isWithinTimeLimit = Date.now() - startedAt + delay <= maxRetryTime;
      if (!isRetryableError(err) || !isWithinTimeLimit) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
};
