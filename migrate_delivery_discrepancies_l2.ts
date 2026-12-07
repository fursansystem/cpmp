import { db } from "./server/db";
import { sql } from "drizzle-orm";

async function main() {
  console.log("Adding Level 2 delivery discrepancy resolution columns...");

  await db.execute(sql`
    ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS discrepancy_resolution_action TEXT;
    ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS discrepancy_resolution_notes TEXT;
    ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS discrepancy_resolution_doc_id VARCHAR REFERENCES documents(id) ON DELETE SET NULL;
    ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS discrepancy_resolved_by VARCHAR REFERENCES users(id) ON DELETE SET NULL;
    ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS discrepancy_resolved_at TIMESTAMP;
  `);
  console.log("Resolution columns on 'deliveries' verified/added.");

  const summary = await db.execute(sql`
    SELECT
      COUNT(*)::int AS total_deliveries,
      COUNT(*) FILTER (WHERE has_discrepancy = TRUE AND discrepancy_status = 'open')::int AS open_discrepancies,
      COUNT(*) FILTER (WHERE has_discrepancy = TRUE AND discrepancy_status = 'resolved')::int AS resolved_discrepancies
    FROM deliveries;
  `);
  console.log("State:", summary.rows[0]);
  console.log("Level 2 delivery discrepancy migration completed.");
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("Migration error:", err);
    process.exit(1);
  });
