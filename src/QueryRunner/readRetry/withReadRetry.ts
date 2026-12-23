import { error } from 'neo4j-driver';
import { setTimeout as wait } from 'timers/promises';

import type { ReadRetryOptions } from '../QueryRunner.types';

const DEFAULT_MAX_RETRY_TIME_MS = 30_000;
const DEFAULT_INITIAL_RETRY_DELAY_MS = 500;
const MIN_RETRY_DELAY_MS = 50;
const MAX_RETRY_DELAY_MS = 5_000;
const JITTER_FACTOR = 0.2;

const CONNECTION_ERROR_CODES: readonly unknown[] = [
  error.SERVICE_UNAVAILABLE,
  error.SESSION_EXPIRED,
  'Neo.TransientError.General.DatabaseUnavailable',
];

/** Checks only the code: `instanceof` fails when the application has its own copy of the driver. */
const isConnectionError = (err: unknown): boolean =>
  CONNECTION_ERROR_CODES.includes((err as { code?: unknown } | null)?.code);

const getOptionOrDefault = (
  value: number | undefined,
  defaultValue: number,
): number => (value == null || Number.isNaN(value) ? defaultValue : value);

const getDelay = (initialDelay: number, retries: number): number => {
  const delay = Math.min(initialDelay * 2 ** retries, MAX_RETRY_DELAY_MS);
  return delay * (1 - JITTER_FACTOR + Math.random() * 2 * JITTER_FACTOR);
};

/**
 * Runs the callback again, with an increasing delay, while it fails because the database cannot be reached.
 * Throws the last error when the next attempt would start after the maximum retry time,
 * or when the signal is aborted.
 */
export const withReadRetry = async <T>(
  callback: () => Promise<T>,
  options: ReadRetryOptions,
): Promise<T> => {
  const maxRetryTime = getOptionOrDefault(
    options.maxRetryTimeMs,
    DEFAULT_MAX_RETRY_TIME_MS,
  );
  const initialDelay = Math.max(
    getOptionOrDefault(
      options.initialRetryDelayMs,
      DEFAULT_INITIAL_RETRY_DELAY_MS,
    ),
    MIN_RETRY_DELAY_MS,
  );
  const startedAt = Date.now();

  for (let retries = 0; ; retries++) {
    try {
      return await callback();
    } catch (err) {
      const delay = getDelay(initialDelay, retries);
      const isWithinTimeLimit = Date.now() - startedAt + delay <= maxRetryTime;
      if (!isConnectionError(err) || !isWithinTimeLimit) {
        throw err;
      }
      await wait(delay, undefined, { signal: options.signal }).catch(() => {
        throw err;
      });
    }
  }
};
