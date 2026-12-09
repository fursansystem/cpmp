import { AsyncLocalStorage } from "node:async_hooks";
import type { Request, Response, NextFunction } from "express";
import { Pool, neonConfig } from "@neondatabase/serverless";
import { drizzle, type NeonDatabase } from "drizzle-orm/neon-serverless";
import { withReplicas } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import ws from "ws";
import * as schema from "@shared/schema";

neonConfig.webSocketConstructor = ws;

function cleanEnvUrl(raw?: string | null): string {
  if (!raw) return "";
  return raw.trim().replace(/^["']|["']$/g, "").trim();
}

function safeHostOf(connectionString: string): string {
  try {
    return new URL(connectionString).host;
  } catch {
    const match = connectionString.match(/@([^/?#]+)/);
    return match ? match[1] : "unknown-host";
  }
}

const primaryUrl = cleanEnvUrl(process.env.DATABASE_URL);
if (!primaryUrl) {
  throw new Error(
    "DATABASE_URL must be set. Did you forget to provision a database?"
  );
}

// Parse optional read replica URL(s): supports DATABASE_REPLICA_URLS (comma-separated) and DATABASE_REPLICA_URL
const configuredReplicaUrls = Array.from(
  new Set(
    [
      ...(process.env.DATABASE_REPLICA_URLS || "").split(","),
      process.env.DATABASE_REPLICA_URL || "",
    ]
      .map((u) => cleanEnvUrl(u))
      .filter((u) => u.length > 0 && u !== primaryUrl)
  )
);

export const primaryPool = new Pool({ connectionString: primaryUrl });
primaryPool.on("error", (err) => {
  console.error("[DB Primary Pool] Unexpected background client error:", err.message);
});

// Keep `pool` exported as an alias of `primaryPool` for full backward compatibility
export const pool = primaryPool;
export const primaryDb = drizzle({ client: primaryPool, schema });

type SchemaDb = NeonDatabase<typeof schema>;

interface ReplicaEntry {
  index: number;
  host: string;
  pool: Pool;
  db: SchemaDb;
  cooldownUntil: number;
  errorCount: number;
  lastError: string | null;
}

const REPLICA_COOLDOWN_MS = 15_000;
const STICKY_PRIMARY_MS = Math.max(
  0,
  Number(process.env.DB_STICKY_PRIMARY_MS ?? 2500) || 2500
);

const replicaEntries: ReplicaEntry[] = configuredReplicaUrls.map((url, idx) => {
  const host = safeHostOf(url);
  const rPool = new Pool({ connectionString: url });
  const entry: ReplicaEntry = {
    index: idx,
    host,
    pool: rPool,
    db: drizzle({ client: rPool, schema }),
    cooldownUntil: 0,
    errorCount: 0,
    lastError: null,
  };
  rPool.on("error", (err) => {
    entry.errorCount += 1;
    entry.lastError = err.message;
    entry.cooldownUntil = Date.now() + REPLICA_COOLDOWN_MS;
    console.warn(
      `[DB Read Replica #${idx + 1} (${host})] Pool error, falling back to primary for ${REPLICA_COOLDOWN_MS / 1000}s:`,
      err.message
    );
  });
  return entry;
});

export const replicaPools = replicaEntries.map((r) => r.pool);

// ============================================================================
// READ-YOUR-OWN-WRITES STICKINESS & ASYNCLOCALSTORAGE ROUTING
// ============================================================================
// Neon read replicas share Lakebase storage and sync asynchronously.
// To prevent stale reads right after a mutation:
//   1. Non-GET/HEAD/OPTIONS HTTP requests force all reads inside that request onto `primaryDb`.
//   2. Any mutation stamps a short per-actor sticky window (default 2.5s) so immediate follow-up
//      GET refetches (e.g. React Query invalidateQueries) read from `primaryDb`, while normal
//      GET traffic, dashboards, reports, My Space, and Audit Log queries run on the Read Replica.

export interface DbRoutingContext {
  forcePrimary: boolean;
  actorKey: string;
}

const dbRoutingStorage = new AsyncLocalStorage<DbRoutingContext>();
const recentWriteUntilByActor = new Map<string, number>();

let roundRobinCounter = 0;
const stats = {
  replicaReads: 0,
  primaryStickyOrMutationReads: 0,
  primaryFallbackReads: 0,
  rawReplicaExecutes: 0,
};

function pruneExpiredStickyActors(now: number) {
  if (recentWriteUntilByActor.size < 500) return;
  recentWriteUntilByActor.forEach((until, key) => {
    if (until <= now) recentWriteUntilByActor.delete(key);
  });
}

export function markActorDatabaseWrite(actorKey?: string | null) {
  if (STICKY_PRIMARY_MS <= 0) return;
  const ctx = dbRoutingStorage.getStore();
  const key = actorKey || ctx?.actorKey;
  if (!key) return;
  const now = Date.now();
  pruneExpiredStickyActors(now);
  recentWriteUntilByActor.set(key, now + STICKY_PRIMARY_MS);
}

export function withPrimaryDb<T>(fn: () => T): T {
  const prev = dbRoutingStorage.getStore();
  return dbRoutingStorage.run(
    { forcePrimary: true, actorKey: prev?.actorKey || "system" },
    fn
  );
}

export function withReplicaReads<T>(fn: () => T, actorKey = "replica-reader"): T {
  return dbRoutingStorage.run({ forcePrimary: false, actorKey }, fn);
}

export function pickReadDb(): SchemaDb {
  if (replicaEntries.length === 0) {
    stats.primaryFallbackReads += 1;
    return primaryDb;
  }

  const now = Date.now();
  const ctx = dbRoutingStorage.getStore();
  if (ctx?.forcePrimary) {
    stats.primaryStickyOrMutationReads += 1;
    return primaryDb;
  }

  if (ctx?.actorKey) {
    const stickyUntil = recentWriteUntilByActor.get(ctx.actorKey);
    if (stickyUntil !== undefined) {
      if (stickyUntil > now) {
        stats.primaryStickyOrMutationReads += 1;
        return primaryDb;
      }
      recentWriteUntilByActor.delete(ctx.actorKey);
    }
  }

  const healthy = replicaEntries.filter((r) => r.cooldownUntil <= now);
  if (healthy.length === 0) {
    stats.primaryFallbackReads += 1;
    return primaryDb;
  }

  const chosen = healthy[roundRobinCounter % healthy.length];
  roundRobinCounter = (roundRobinCounter + 1) % 1_000_000;
  stats.replicaReads += 1;
  return chosen.db;
}

/**
 * Executes a strictly read-only raw SQL `SELECT` query against the Read Replica
 * (respecting Read-Your-Own-Writes stickiness), with automatic fallback to `primaryDb`
 * if the replica throws a transient connection error.
 *
 * Use this instead of `db.execute(sql`SELECT ...`)` when offloading raw SQL reads,
 * because Drizzle's `withReplicas()` always sends `.execute()` to `$primary`.
 */
export async function executeReadOnlySql(query: SQL) {
  const target = pickReadDb();
  if (target === primaryDb) {
    return primaryDb.execute(query);
  }
  try {
    stats.rawReplicaExecutes += 1;
    return await target.execute(query);
  } catch (err: any) {
    const matched = replicaEntries.find((r) => r.db === target);
    if (matched) {
      matched.errorCount += 1;
      matched.lastError = err?.message || String(err);
      matched.cooldownUntil = Date.now() + REPLICA_COOLDOWN_MS;
    }
    console.warn(
      "[DB Read Replica] Raw read query failed on replica, retrying on primary:",
      err?.message || err
    );
    return primaryDb.execute(query);
  }
}

// Drizzle's `withReplicas` automatically routes `.select()`, `.selectDistinct()`,
// `.selectDistinctOn()`, `.$count()`, `.with()`, `.$with()`, and `.query.*` through `pickReadDb()`,
// while keeping `.insert()`, `.update()`, `.delete()`, `.transaction()`, and `.execute()` on `primaryDb`.
const replicaListForDrizzle: [SchemaDb, ...SchemaDb[]] =
  replicaEntries.length > 0
    ? [replicaEntries[0].db, ...replicaEntries.slice(1).map((r) => r.db)]
    : [primaryDb];

export const db = withReplicas(primaryDb, replicaListForDrizzle, () => pickReadDb());

// Direct replica-preferring handle (bypasses sticky state only when explicitly called via replicaEntries)
export const readDb: SchemaDb = replicaEntries[0]?.db ?? primaryDb;

export function dbReplicaRoutingMiddleware(req: Request, res: Response, next: NextFunction) {
  const method = req.method.toUpperCase();
  const isReadMethod = method === "GET" || method === "HEAD" || method === "OPTIONS";
  const forceHeader =
    req.headers["x-read-consistency"] === "primary" ||
    req.query?.consistency === "primary";

  const userId = (req.user as any)?.id as string | undefined;
  const sessionId = (req as any).sessionID as string | undefined;
  const actorKey = userId
    ? `u:${userId}`
    : sessionId
    ? `s:${sessionId}`
    : `ip:${req.ip || "local"}`;

  if (!isReadMethod) {
    markActorDatabaseWrite(actorKey);
    res.on("finish", () => {
      if (res.statusCode < 400) {
        markActorDatabaseWrite(actorKey);
      }
    });
  }

  dbRoutingStorage.run(
    {
      forcePrimary: !isReadMethod || forceHeader,
      actorKey,
    },
    () => next()
  );
}

export function getDbReplicaStatus() {
  const now = Date.now();
  return {
    replicaEnabled: replicaEntries.length > 0,
    primaryHost: safeHostOf(primaryUrl),
    stickyWindowMs: STICKY_PRIMARY_MS,
    activeStickyActors: recentWriteUntilByActor.size,
    replicas: replicaEntries.map((r) => ({
      index: r.index + 1,
      host: r.host,
      healthy: r.cooldownUntil <= now,
      cooldownRemainingMs: Math.max(0, r.cooldownUntil - now),
      errorCount: r.errorCount,
      lastError: r.lastError,
    })),
    stats: { ...stats },
  };
}

if (replicaEntries.length > 0) {
  console.log(
    `[DB] Neon Read Replica routing enabled (${replicaEntries.length} replica(s): ${replicaEntries
      .map((r) => r.host)
      .join(", ")}; primary: ${safeHostOf(primaryUrl)}; sticky=${STICKY_PRIMARY_MS}ms)`
  );
}
