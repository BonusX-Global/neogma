# The Query Runner

The `QueryRunner` class can be used for arbitrary Cypher or Object-Graph mapping, without the need of defining Models. The parameters need to provide information about the labels etc. Bind parameters are used interally so there no need of escaping variables.

It also provides some utilities to help with running your queries.

## Creating a QueryRunner Instance
To run queries, a `QueryRunner` instance is needed.
```js
const queryRunner = new QueryRunner({
    /* --> a driver needs to be passed */
    driver: neogma.driver,
    /* --> (optional) logs every query that this QueryRunner instance runs, using the given function */
    logger: console.log
    /* --> (optional) Session config to be used when creating a session to run any query. If a custom session is passed to any method, this param will be ignored. */
    sessionParams: {
        database: 'myDb'
    },
    /* --> (optional) retries read queries after a connection error. See below */
    readRetry: {},
});
```

## Retrying read queries
When a Neo4j server closes its connections (e.g. because the leader of the cluster changes), the running queries fail. When `readRetry` is set, a failed read query runs again in a new session. It can also be set in the options of the `Neogma` constructor.
```js
const shutdown = new AbortController();

const neogma = new Neogma(
    { url, username, password },
    {
        readRetry: {
            /* --> (optional) no new attempt starts after this time. There is no retry if it is shorter than the first delay. Defaults to 30000 */
            maxRetryTimeMs: 30000,
            /* --> (optional) delay before the first retry. It is at least 50, and doubles after each retry up to 5000, plus or minus 20%. Defaults to 500 */
            initialRetryDelayMs: 500,
            /* --> (optional) an AbortSignal. When aborted, pending retries stop and throw the connection error */
            signal: shutdown.signal,
        },
    },
);
```
The driver does not report when it is closed, so abort the signal before closing it. Otherwise a pending retry runs once more on the closed driver, and fails with a different error.
```js
shutdown.abort();
await neogma.driver.close();
```
A query is retried only if all of the following are true:
- The database cannot be reached (`ServiceUnavailable`, `SessionExpired` or `DatabaseUnavailable`). Other errors, such as running out of memory, are not retried.
- The query is clearly a read. Queries with a write clause or a procedure call are never retried, because the database may have already saved the data.
- The query is not part of an existing session or transaction.

> :ToCPrevNext