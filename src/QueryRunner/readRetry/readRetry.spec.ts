import events from 'events';
import type { Driver } from 'neo4j-driver';
import { error, Neo4jError } from 'neo4j-driver';

import { QueryBuilder } from '../../QueryBuilder';
import { QueryRunner } from '../QueryRunner';
import type { ReadRetryOptions, Runnable } from '../QueryRunner.types';
import { isReadStatement } from './isReadStatement';

const READ_STATEMENT = 'MATCH (n:User) RETURN n';
const WRITE_STATEMENT = 'MATCH (n:User) SET n.name = $name RETURN n';
const FAST_RETRY: ReadRetryOptions = {
  maxRetryTimeMs: 200,
  initialRetryDelayMs: 1,
};

const connectionError = (code: string = error.SESSION_EXPIRED) =>
  new Neo4jError(
    'Failed to connect to server',
    code,
    '50N42',
    'connection error',
  );

const setup = (readRetry?: ReadRetryOptions) => {
  const run = jest.fn();
  const close = jest.fn().mockResolvedValue(undefined);
  const session = jest.fn(() => ({ run, close }));
  const queryRunner = new QueryRunner({
    driver: { session } as unknown as Driver,
    readRetry,
  });
  return { queryRunner, run, close, session };
};

describe('readRetry', () => {
  it('retries a read in a new session after a retryable error', async () => {
    const { queryRunner, run, close, session } = setup(FAST_RETRY);
    const result = { records: [] };
    run.mockRejectedValueOnce(connectionError()).mockResolvedValueOnce(result);

    await expect(queryRunner.run(READ_STATEMENT)).resolves.toBe(result);
    expect(session).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(2);
  });

  it('retries a read started by a QueryBuilder', async () => {
    const { queryRunner, run } = setup(FAST_RETRY);
    const result = { records: [] };
    run.mockRejectedValueOnce(connectionError()).mockResolvedValueOnce(result);

    await expect(
      new QueryBuilder().raw(READ_STATEMENT).run(queryRunner),
    ).resolves.toBe(result);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('runs a write only once', async () => {
    const { queryRunner, run } = setup(FAST_RETRY);
    const failure = connectionError();
    run.mockRejectedValue(failure);

    await expect(queryRunner.run(WRITE_STATEMENT)).rejects.toBe(failure);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('does not retry when readRetry is not set', async () => {
    const { queryRunner, run } = setup();
    const failure = connectionError();
    run.mockRejectedValue(failure);

    await expect(queryRunner.run(READ_STATEMENT)).rejects.toBe(failure);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('does not retry inside an existing session', async () => {
    const { queryRunner, session } = setup(FAST_RETRY);
    const failure = connectionError();
    const existingRun = jest.fn().mockRejectedValue(failure);
    const existing = { run: existingRun } as unknown as Runnable;

    await expect(queryRunner.run(READ_STATEMENT, {}, existing)).rejects.toBe(
      failure,
    );
    expect(existingRun).toHaveBeenCalledTimes(1);
    expect(session).not.toHaveBeenCalled();
  });

  it('does not retry an error that is not retryable', async () => {
    const { queryRunner, run } = setup(FAST_RETRY);
    const failure = new Error('syntax error');
    run.mockRejectedValue(failure);

    await expect(queryRunner.run(READ_STATEMENT)).rejects.toBe(failure);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('throws the last error when the time limit is reached', async () => {
    const { queryRunner, run } = setup({
      maxRetryTimeMs: 400,
      initialRetryDelayMs: 50,
    });
    const failure = connectionError();
    run.mockRejectedValue(failure);

    await expect(queryRunner.run(READ_STATEMENT)).rejects.toBe(failure);
    expect(run.mock.calls.length).toBeGreaterThan(1);
  });

  it.each([0, -1])(
    'does not retry when maxRetryTimeMs is %p',
    async (maxRetryTimeMs) => {
      const { queryRunner, run } = setup({ maxRetryTimeMs });
      run.mockRejectedValue(connectionError());

      await expect(queryRunner.run(READ_STATEMENT)).rejects.toThrow();
      expect(run).toHaveBeenCalledTimes(1);
    },
  );
});

describe('readRetry limits', () => {
  it.each([0, -100])(
    'waits between attempts when initialRetryDelayMs is %p',
    async (initialRetryDelayMs) => {
      const { queryRunner, run } = setup({
        maxRetryTimeMs: 200,
        initialRetryDelayMs,
      });
      const failure = connectionError();
      run.mockRejectedValue(failure);
      const giveUp = setTimeout(() => run.mockResolvedValue('gave up'), 1000);

      await expect(queryRunner.run(READ_STATEMENT)).rejects.toBe(failure);
      clearTimeout(giveUp);
      expect(run.mock.calls.length).toBeLessThan(10);
    },
  );

  it.each([
    error.SERVICE_UNAVAILABLE,
    'Neo.TransientError.General.DatabaseUnavailable',
  ])('retries a read after %s', async (code) => {
    const { queryRunner, run } = setup(FAST_RETRY);
    run.mockRejectedValueOnce(connectionError(code)).mockResolvedValueOnce({});

    await queryRunner.run(READ_STATEMENT);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it.each([
    'Neo.TransientError.General.MemoryPoolOutOfMemoryError',
    'Neo.TransientError.Transaction.DeadlockDetected',
    'Neo.ClientError.Security.AuthorizationExpired',
  ])('does not retry a read after %s', async (code) => {
    const { queryRunner, run } = setup(FAST_RETRY);
    const failure = connectionError(code);
    run.mockRejectedValue(failure);

    await expect(queryRunner.run(READ_STATEMENT)).rejects.toBe(failure);
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe('readRetry with an error from another copy of the driver', () => {
  it.each([
    error.SESSION_EXPIRED,
    error.SERVICE_UNAVAILABLE,
    'Neo.TransientError.General.DatabaseUnavailable',
  ])('retries a read after %s', async (code) => {
    const { queryRunner, run } = setup(FAST_RETRY);
    const failure = Object.assign(new Error('Failed to connect'), { code });
    run.mockRejectedValueOnce(failure).mockResolvedValueOnce({});

    await queryRunner.run(READ_STATEMENT);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it.each([undefined, null, 'SessionExpired'])(
    'does not retry when the thrown value is %p',
    async (failure) => {
      const { queryRunner, run } = setup(FAST_RETRY);
      run.mockRejectedValue(failure);

      await expect(queryRunner.run(READ_STATEMENT)).rejects.toBe(failure);
      expect(run).toHaveBeenCalledTimes(1);
    },
  );
});

describe('readRetry with NaN options', () => {
  it.each<ReadRetryOptions>([
    { initialRetryDelayMs: NaN },
    { initialRetryDelayMs: 1, maxRetryTimeMs: NaN },
  ])('uses the default instead of NaN in %p', async (options) => {
    const { queryRunner, run } = setup(options);
    run.mockRejectedValueOnce(connectionError()).mockResolvedValueOnce({});

    await queryRunner.run(READ_STATEMENT);
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe('readRetry signal', () => {
  type EventsModule = { setMaxListeners: (...args: unknown[]) => void };
  const LONG_DELAY: ReadRetryOptions = { initialRetryDelayMs: 3000 };

  it('stops a pending retry and throws the connection error', async () => {
    const controller = new AbortController();
    const { queryRunner, run } = setup({
      ...LONG_DELAY,
      signal: controller.signal,
    });
    const failure = connectionError();
    run.mockRejectedValue(failure);
    setTimeout(() => controller.abort(), 20);
    const startedAt = Date.now();

    await expect(queryRunner.run(READ_STATEMENT)).rejects.toBe(failure);
    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('lets any number of pending retries listen to the signal', () => {
    const { signal } = new AbortController();
    const setMaxListeners = jest.spyOn(
      events as EventsModule,
      'setMaxListeners',
    );

    setup({ ...FAST_RETRY, signal });
    expect(setMaxListeners).toHaveBeenCalledWith(0, signal);
    setMaxListeners.mockRestore();
  });

  it('does not retry when the signal is already aborted', async () => {
    const { queryRunner, run } = setup({
      ...FAST_RETRY,
      signal: AbortSignal.abort(),
    });
    const failure = connectionError();
    run.mockRejectedValue(failure);

    await expect(queryRunner.run(READ_STATEMENT)).rejects.toBe(failure);
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe('isReadStatement', () => {
  it.each([
    'MATCH (n) RETURN n',
    '  match (n) where n.deletedAt IS NULL return n',
    'OPTIONAL MATCH (n) RETURN n',
    'UNWIND $ids AS id MATCH (n { id: id }) RETURN n',
    'MATCH (n) CALL { WITH n MATCH (n)--(m) RETURN m } RETURN n, m',
    'MATCH (n) CALL (n) { MATCH (n)--(m) RETURN m } RETURN n, m',
    'RETURN 1',
  ])('accepts %s', (statement) => {
    expect(isReadStatement(statement)).toBe(true);
  });

  it.each([
    'CREATE (n) RETURN n',
    'MERGE (n { id: 1 }) RETURN n',
    'MATCH (n) SET n.a = 1',
    'MATCH (n) WHERE n.a = 1SET n.b = 2',
    'MATCH (n) set n.a = 1',
    'MATCH (n)\nDETACH DELETE n',
    'MATCH (n) REMOVE n.a',
    'MATCH (n) INSERT (m)',
    'MATCH (n) FOREACH (x IN [1] | SET n.a = x)',
    'MATCH (n) CALL { WITH n CREATE (m) } RETURN n',
    'CALL db.labels()',
    'MATCH (n) CALL apoc.create.node([], {}) YIELD node RETURN node',
    'MATCH (n) \\u0053ET n.a = 1',
    'DROP INDEX my_index',
    'SHOW DATABASES',
    '',
  ])('rejects %s', (statement) => {
    expect(isReadStatement(statement)).toBe(false);
  });
});
