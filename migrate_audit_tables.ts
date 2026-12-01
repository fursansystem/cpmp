import { ensureAuditTablesAndBackfill } from "./server/audit-service";

async function run() {
  console.log("Running Enterprise Audit Log schema migration & historical backfill...");
  await ensureAuditTablesAndBackfill();
  console.log("Audit Log migration completed successfully.");
  process.exit(0);
}

run().catch((err) => {
  console.error("Audit migration failed:", err);
  process.exit(1);
});
