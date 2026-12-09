import { db } from "./server/db";
import { sql } from "drizzle-orm";

async function main() {
  console.log("Adding delivery discrepancy columns...");

  await db.execute(sql`
    ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS has_discrepancy BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS discrepancy_status TEXT NOT NULL DEFAULT 'none';
    ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS discrepancy_evidence_id VARCHAR REFERENCES documents(id) ON DELETE SET NULL;

    ALTER TABLE delivery_items ADD COLUMN IF NOT EXISTS dn_quantity NUMERIC(12, 2);
    ALTER TABLE delivery_items ADD COLUMN IF NOT EXISTS discrepancy_type TEXT;
    ALTER TABLE delivery_items ADD COLUMN IF NOT EXISTS discrepancy_notes TEXT;
  `);
  console.log("Columns on 'deliveries' and 'delivery_items' verified/added.");

  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS idx_deliveries_discrepancy ON deliveries (project_id, has_discrepancy, discrepancy_status);
  `);
  console.log("Index 'idx_deliveries_discrepancy' verified/created.");

  const summary = await db.execute(sql`
    SELECT
      COUNT(*)::int AS total_deliveries,
      COUNT(*) FILTER (WHERE has_discrepancy = TRUE)::int AS with_discrepancy
    FROM deliveries;
  `);
  console.log("State:", summary.rows[0]);
  console.log("Delivery discrepancy migration completed.");
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("Migration error:", err);
    process.exit(1);
  });
