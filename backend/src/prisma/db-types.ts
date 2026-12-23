import type { db } from './db.js';

/** A transaction context from `db.transaction(fn)`. */
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Anything that can run ORM/raw queries: the client itself or a transaction. */
export type DbExecutor = typeof db | Tx;
