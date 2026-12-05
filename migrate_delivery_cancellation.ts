import { db } from "./server/db";
import { sql } from "drizzle-orm";

async function main() {
  console.log("Adding delivery cancellation columns...");

  await db.execute(sql`
    ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';
    ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS cancelled_by VARCHAR REFERENCES users(id) ON DELETE SET NULL;
    ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMP;
    ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS cancellation_reason TEXT;
  `);
  console.log("Columns on 'deliveries' verified/added.");

  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS idx_deliveries_status ON deliveries (project_id, status);
  `);
  console.log("Index 'idx_deliveries_status' verified/created.");

  const fixedNulls = await db.execute(sql`
    UPDATE deliveries SET status = 'active' WHERE status IS NULL;
  `);
  console.log(`Rows normalised to 'active': ${fixedNulls.rowCount ?? 0}`);

  const summary = await db.execute(sql`
    SELECT
      COUNT(*)::int AS total_deliveries,
      COUNT(*) FILTER (WHERE status = 'active')::int AS active_deliveries,
      COUNT(*) FILTER (WHERE status = 'cancelled')::int AS cancelled_deliveries
    FROM deliveries;
  `);
  console.log("State:", summary.rows[0]);
  console.log("Delivery cancellation migration completed.");
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("Migration error:", err);
    process.exit(1);
  });
