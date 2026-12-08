import { sql } from "drizzle-orm";
import { db } from "./server/db";

// مساحتي (My Space — Phase 1 Stage 1):
// Idempotent migration that safely upgrades `tasks` (nullable project_id, intra-org isolation,
// 7-status workflow, personal tasks) and creates the 4 lean Stage-1 tables:
//   1. work_buckets
//   2. work_item_overlays
//   3. work_delegations
//   4. approval_attestations
// Safe to run repeatedly: `npm run db:migrate-my-space`

let ensuredPromise: Promise<void> | null = null;

export async function ensureMySpaceStage1Schema(): Promise<void> {
  if (ensuredPromise) return ensuredPromise;
  ensuredPromise = (async () => {
    // 1. Upgrade `tasks`: relax NOT NULL on project_id and add Stage-1 columns
    await db.execute(sql`
      ALTER TABLE tasks
        ALTER COLUMN project_id DROP NOT NULL;
    `);

    await db.execute(sql`
      ALTER TABLE tasks
        ADD COLUMN IF NOT EXISTS organization_id VARCHAR REFERENCES organizations(id) ON DELETE CASCADE,
        ADD COLUMN IF NOT EXISTS assignee_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS created_by VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS critical_path_impact VARCHAR(16) NOT NULL DEFAULT 'none',
        ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'org_project',
        ADD COLUMN IF NOT EXISTS completed_at TIMESTAMP,
        ADD COLUMN IF NOT EXISTS completed_by VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS estimated_hours DECIMAL(6,2),
        ADD COLUMN IF NOT EXISTS progress_percent INTEGER NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS work_location_id VARCHAR REFERENCES work_locations(id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS discipline TEXT,
        ADD COLUMN IF NOT EXISTS blocked_reason TEXT,
        ADD COLUMN IF NOT EXISTS created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP NOT NULL DEFAULT NOW();
    `);

    // Backfill organization_id on existing tasks from assigned team_member first, then owning project
    await db.execute(sql`
      UPDATE tasks t
      SET organization_id = tm.organization_id
      FROM team_members tm
      WHERE t.organization_id IS NULL
        AND t.assigned_to = tm.id
        AND tm.organization_id IS NOT NULL;
    `);

    await db.execute(sql`
      UPDATE tasks t
      SET organization_id = p.organization_id
      FROM projects p
      WHERE t.organization_id IS NULL
        AND t.project_id = p.id
        AND t.type <> 'personal'
        AND t.visibility <> 'private';
    `);

    await db.execute(sql`CREATE INDEX IF NOT EXISTS tasks_org_idx ON tasks (organization_id);`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS tasks_created_by_idx ON tasks (created_by);`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS tasks_assignee_user_idx ON tasks (assignee_user_id);`);

    // 2. Planner Buckets (`work_buckets`)
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS work_buckets (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        system_key VARCHAR(40),
        name_ar TEXT NOT NULL,
        name_en TEXT NOT NULL,
        color VARCHAR(24) NOT NULL DEFAULT 'blue',
        sort_order INTEGER NOT NULL DEFAULT 0,
        archived BOOLEAN NOT NULL DEFAULT false,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
    `);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS work_buckets_user_idx ON work_buckets (user_id, sort_order);`);
    await db.execute(sql`
      CREATE UNIQUE INDEX IF NOT EXISTS work_buckets_user_syskey_uq
      ON work_buckets (user_id, system_key)
      WHERE system_key IS NOT NULL;
    `);

    // 3. Personal Overlay (`work_item_overlays`)
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS work_item_overlays (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        entity_type VARCHAR(50) NOT NULL,
        entity_id VARCHAR(128) NOT NULL,
        bucket_id VARCHAR REFERENCES work_buckets(id) ON DELETE SET NULL,
        bucket_pinned BOOLEAN NOT NULL DEFAULT false,
        pinned_today BOOLEAN NOT NULL DEFAULT false,
        pinned_today_date DATE,
        personal_priority VARCHAR(16),
        personal_note TEXT,
        snoozed_until TIMESTAMP,
        sort_order INTEGER NOT NULL DEFAULT 0,
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
    `);
    await db.execute(sql`
      CREATE UNIQUE INDEX IF NOT EXISTS work_item_overlays_user_entity_uq
      ON work_item_overlays (user_id, entity_type, entity_id);
    `);
    await db.execute(sql`
      CREATE INDEX IF NOT EXISTS work_item_overlays_user_pinned_idx
      ON work_item_overlays (user_id, pinned_today);
    `);

    // 4. Delegations & Technical Reviewer Assignments (`work_delegations`)
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS work_delegations (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id VARCHAR REFERENCES projects(id) ON DELETE CASCADE,
        organization_id VARCHAR REFERENCES organizations(id) ON DELETE CASCADE,
        entity_type VARCHAR(50) NOT NULL,
        entity_id VARCHAR(128) NOT NULL,
        entity_ref TEXT,
        workflow_stage VARCHAR(64),
        mode VARCHAR(24) NOT NULL,
        accountable_user_id VARCHAR NOT NULL REFERENCES users(id),
        delegate_user_id VARCHAR NOT NULL REFERENCES users(id),
        status VARCHAR(24) NOT NULL DEFAULT 'active',
        instructions TEXT,
        response_note TEXT,
        review_verdict VARCHAR(24),
        due_date TIMESTAMP,
        completed_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
    `);
    await db.execute(sql`
      CREATE INDEX IF NOT EXISTS work_delegations_entity_status_idx
      ON work_delegations (entity_type, entity_id, status);
    `);
    await db.execute(sql`
      CREATE INDEX IF NOT EXISTS work_delegations_delegate_status_idx
      ON work_delegations (delegate_user_id, status);
    `);
    await db.execute(sql`
      CREATE INDEX IF NOT EXISTS work_delegations_accountable_status_idx
      ON work_delegations (accountable_user_id, status);
    `);

    // 5. SHA-256 Approval Attestations (`approval_attestations`)
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS approval_attestations (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id VARCHAR REFERENCES projects(id) ON DELETE CASCADE,
        entity_type VARCHAR(50) NOT NULL,
        entity_id VARCHAR(128) NOT NULL,
        workflow_stage VARCHAR(64),
        attestation_mode VARCHAR(36) NOT NULL,
        signatory_user_id VARCHAR NOT NULL REFERENCES users(id),
        accountable_principal_user_id VARCHAR REFERENCES users(id),
        delegation_id VARCHAR REFERENCES work_delegations(id) ON DELETE SET NULL,
        signature_snapshot_url TEXT,
        payload_sha256 VARCHAR(64) NOT NULL,
        signed_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
    `);
    await db.execute(sql`
      CREATE INDEX IF NOT EXISTS approval_attestations_entity_signed_idx
      ON approval_attestations (entity_type, entity_id, signed_at);
    `);
  })().catch((err) => {
    ensuredPromise = null;
    throw err;
  });

  return ensuredPromise;
}

const isDirectRun =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  process.argv[1].replace(/\\/g, "/").endsWith("migrate_my_space_stage1.ts");

if (isDirectRun) {
  console.log("Running My Space (Phase 1 — Stage 1) schema migration...");
  ensureMySpaceStage1Schema()
    .then(() => {
      console.log("My Space Stage 1 migration completed successfully.");
      process.exit(0);
    })
    .catch((err) => {
      console.error("My Space Stage 1 migration failed:", err);
      process.exit(1);
    });
}
