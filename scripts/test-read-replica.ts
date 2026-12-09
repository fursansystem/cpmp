import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import {
  db,
  executeReadOnlySql,
  getDbReplicaStatus,
  markActorDatabaseWrite,
  primaryDb,
  withPrimaryDb,
  withReplicaReads,
} from "../server/db";
import { projects } from "@shared/schema";

async function run() {
  const initialStatus = getDbReplicaStatus();
  console.log("1) Checking Read Replica configuration...");
  console.log(
    `   Primary: ${initialStatus.primaryHost} | Replicas: ${initialStatus.replicas
      .map((r) => r.host)
      .join(", ")}`
  );
  assert.equal(initialStatus.replicaEnabled, true, "DATABASE_REPLICA_URL must be enabled");

  console.log("2) Verifying Primary compute reports pg_is_in_recovery() = false...");
  const primaryRes = await primaryDb.execute(
    sql`SELECT pg_is_in_recovery() AS in_recovery, current_database() AS db_name`
  );
  const primaryRow = (primaryRes as any).rows?.[0] ?? primaryRes[0];
  assert.equal(primaryRow.in_recovery, false, "Primary compute must be read_write (not in recovery)");
  console.log(`   ✓ Primary verified (pg_is_in_recovery = ${primaryRow.in_recovery})`);

  console.log("3) Verifying Drizzle db.select() & executeReadOnlySql() route to Neon Read Replica...");
  await withReplicaReads(async () => {
    const [drizzleRow] = await db
      .select({
        id: projects.id,
        inRecovery: sql<boolean>`pg_is_in_recovery()`,
      })
      .from(projects)
      .limit(1);

    // Even if projects table were empty, verify via executeReadOnlySql too
    const rawRes = await executeReadOnlySql(sql`SELECT pg_is_in_recovery() AS in_recovery`);
    const rawRow = (rawRes as any).rows?.[0] ?? rawRes[0];
    assert.equal(
      rawRow.in_recovery,
      true,
      "executeReadOnlySql must execute on the read-only replica (pg_is_in_recovery = true)"
    );
    if (drizzleRow) {
      assert.equal(
        drizzleRow.inRecovery,
        true,
        "Drizzle db.select() must execute on the read-only replica (pg_is_in_recovery = true)"
      );
    }
    console.log(`   ✓ Read Replica verified live (pg_is_in_recovery = ${rawRow.in_recovery})`);
  }, "u:reader-1");

  console.log("4) Verifying Mutation context (withPrimaryDb) & Read-Your-Own-Writes stickiness...");
  await withPrimaryDb(async () => {
    const [mutRow] = await db
      .select({ inRecovery: sql<boolean>`pg_is_in_recovery()` })
      .from(projects)
      .limit(1);
    const rawMut = await executeReadOnlySql(sql`SELECT pg_is_in_recovery() AS in_recovery`);
    const rawMutRow = (rawMut as any).rows?.[0] ?? rawMut[0];
    assert.equal(rawMutRow.in_recovery, false, "Reads inside mutation context must hit Primary");
    if (mutRow) {
      assert.equal(mutRow.inRecovery, false);
    }
  });

  // Actor A writes -> immediate GET by Actor A hits Primary, while Actor B still hits Read Replica!
  markActorDatabaseWrite("u:writer-A");
  await withReplicaReads(async () => {
    const resA = await executeReadOnlySql(sql`SELECT pg_is_in_recovery() AS in_recovery`);
    const rowA = (resA as any).rows?.[0] ?? resA[0];
    assert.equal(
      rowA.in_recovery,
      false,
      "Immediate read-after-write by the same user must stick to Primary"
    );
  }, "u:writer-A");

  await withReplicaReads(async () => {
    const resB = await executeReadOnlySql(sql`SELECT pg_is_in_recovery() AS in_recovery`);
    const rowB = (resB as any).rows?.[0] ?? resB[0];
    assert.equal(
      rowB.in_recovery,
      true,
      "Concurrent GET reads by other users must continue using the Read Replica"
    );
  }, "u:reader-B");
  console.log("   ✓ Sticky read-after-write & concurrent replica isolation verified");

  const finalStatus = getDbReplicaStatus();
  console.log("5) Final Routing Telemetry:", finalStatus.stats);
  assert.ok(finalStatus.stats.replicaReads >= 3, "Replica read counter must increment");
  assert.ok(
    finalStatus.stats.primaryStickyOrMutationReads >= 2,
    "Primary sticky/mutation counter must increment"
  );

  console.log("\nALL NEON READ REPLICA ROUTING & CONSISTENCY TESTS PASSED!");
  process.exit(0);
}

run().catch((err) => {
  console.error("Neon Read Replica test failed:", err);
  process.exit(1);
});
