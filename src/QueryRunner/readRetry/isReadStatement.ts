const READ_START = /^\s*(?:OPTIONAL\s+MATCH|MATCH|UNWIND|WITH|RETURN)\b/i;

const POSSIBLE_WRITE =
  /(?<![a-z_])(?:CREATE|INSERT|MERGE|SET|DELETE|REMOVE|FOREACH|DROP|LOAD)\b|\bCALL\b(?!\s*[({])|\\u/i;

/**
 * Whether a statement can only read data.
 * It is conservative: a statement which is not clearly a read (e.g. a procedure call,
 * or a write keyword used as a property name) is reported as not being a read.
 */
export const isReadStatement = (statement: string): boolean =>
  READ_START.test(statement) && !POSSIBLE_WRITE.test(statement);
