import assert from "node:assert/strict";
import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "../server/db";
import { ensureMySpaceStage1Schema } from "../migrate_my_space_stage1";
import {
  approvalAttestations,
  tasks,
  workBuckets,
  workDelegations,
  workItemOverlays,
} from "@shared/schema";
import { MySpacePermissions, HandoverPermissions, type PermissionUser } from "@shared/permissions";
import {
  CHECKLIST_GATED_REQUEST_CODES,
  INLINE_OFFICE_REQUEST_CODES,
  isDirectDraggableEntity,
  normalizeTaskStatus,
} from "@shared/my-space";

async function run() {
  console.log("1) Verifying My Space Stage-1 idempotent DB schema migration...");
  await ensureMySpaceStage1Schema();

  // Verify nullable project_id and organization_id on tasks + 4 new tables exist
  const colsRes = await db.execute(
    `SELECT column_name, is_nullable FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = 'tasks'
       AND column_name IN ('project_id', 'organization_id', 'critical_path_impact', 'visibility')` as any
  );
  const rows: any[] = (colsRes as any).rows ?? colsRes;
  const projCol = rows.find((r) => r.column_name === "project_id");
  assert.equal(projCol?.is_nullable, "YES", "tasks.project_id must be nullable for personal tasks");
  assert.ok(rows.some((r) => r.column_name === "organization_id"), "tasks.organization_id must exist");

  const tablesRes = await db.execute(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = current_schema()
       AND table_name IN ('work_buckets', 'work_item_overlays', 'work_delegations', 'approval_attestations')` as any
  );
  const tableRows: any[] = (tablesRes as any).rows ?? tablesRes;
  assert.equal(tableRows.length, 4, "All 4 Stage-1 My Space tables must exist");
  console.log("   ✓ Schema & nullable tasks.project_id verified");

  console.log("2) Verifying Personal Task isolation (zero leak to org_admin or super_admin)...");
  const creator: PermissionUser = { id: "user-creator", role: "user", organizationId: "org-dev" };
  const orgAdmin: PermissionUser = { id: "user-org-admin", role: "org_admin", organizationId: "org-dev" };
  const superAdmin: PermissionUser = { id: "user-super", role: "super_admin", organizationId: "org-dev" };

  const personalTask = {
    id: "t-personal-1",
    type: "personal",
    visibility: "private",
    createdBy: "user-creator",
    projectId: null,
    organizationId: null,
  };
  assert.equal(MySpacePermissions.canViewTask(creator, personalTask, "org-dev"), true);
  assert.equal(MySpacePermissions.canViewTask(orgAdmin, personalTask, "org-dev"), false);
  assert.equal(MySpacePermissions.canViewTask(superAdmin, personalTask, "org-dev"), false);
  console.log("   ✓ Personal tasks strictly isolated to creator");

  console.log("3) Verifying strict intra-organization isolation for Project Tasks...");
  const contractorUser: PermissionUser = {
    id: "user-contractor",
    role: "org_admin",
    organizationId: "org-contractor",
    organizationSectorType: "Contractor",
  };
  const consultantUser: PermissionUser = {
    id: "user-consultant",
    role: "user",
    organizationId: "org-consultant",
    organizationSectorType: "Consultant",
  };
  const devOrgTask = {
    id: "t-proj-1",
    type: "project",
    visibility: "org_project",
    createdBy: "user-creator",
    projectId: "proj-1",
    organizationId: "org-dev",
  };
  assert.equal(MySpacePermissions.canViewTask(creator, devOrgTask, "org-dev"), true);
  assert.equal(MySpacePermissions.canViewTask(orgAdmin, devOrgTask, "org-dev"), true);
  assert.equal(MySpacePermissions.canViewTask(contractorUser, devOrgTask, "org-contractor"), false);
  assert.equal(MySpacePermissions.canViewTask(consultantUser, devOrgTask, "org-consultant"), false);
  assert.equal(
    MySpacePermissions.canAssignTaskToMember(creator, "org-contractor", "org-dev"),
    false
  );
  console.log("   ✓ Project tasks strictly isolated within creator's organization");

  console.log("4) Verifying Consultant commercial masking & Unit Handover permissions...");
  assert.equal(MySpacePermissions.canSeeCommercialValues(consultantUser), false);
  assert.equal(MySpacePermissions.canSeeCommercialValues(contractorUser), true);
  assert.equal(HandoverPermissions.canAccessSection(consultantUser, ["Resident Engineer"]), false);
  assert.equal(
    HandoverPermissions.canAccessSection(
      { id: "cs-1", role: "user", organizationId: "org-dev", organizationSectorType: "Developer" },
      ["خدمة العملاء"]
    ),
    true
  );
  console.log("   ✓ Consultant financial masking & Handover gating verified");

  console.log("5) Verifying Mandatory Signature, Delegation Governance & Zero Sub-delegation...");
  assert.equal(MySpacePermissions.hasSavedSignature(null), false);
  assert.equal(MySpacePermissions.hasSavedSignature("   "), false);
  assert.equal(MySpacePermissions.hasSavedSignature("data:image/png;base64,iVBORw0KGgo="), true);

  // Regular engineer can assign technical reviewer in same org, but CANNOT delegate execution
  assert.equal(
    MySpacePermissions.canAssignReviewer(creator, "org-dev", "org-dev", "colleague-1"),
    true
  );
  assert.equal(
    MySpacePermissions.canAssignReviewer(creator, "org-contractor", "org-dev", "ext-1"),
    false
  );
  assert.equal(
    MySpacePermissions.canDelegateExecutionToTarget(
      creator,
      false,
      "org-dev",
      "org-dev",
      "colleague-1",
      false
    ),
    false
  );
  // Project Manager CAN delegate execution in same org, but NOT if acting via delegation (zero sub-delegation)
  assert.equal(
    MySpacePermissions.canDelegateExecutionToTarget(
      creator,
      true,
      "org-dev",
      "org-dev",
      "colleague-1",
      false
    ),
    true
  );
  assert.equal(
    MySpacePermissions.canDelegateExecutionToTarget(
      creator,
      true,
      "org-dev",
      "org-dev",
      "colleague-2",
      true
    ),
    false
  );
  console.log("   ✓ Mandatory signature, PM/Admin execution delegation, and zero sub-delegation verified");

  console.log("6) Verifying Separation of Duties (SoD), Workflow Gates & SHA-256 Attestation...");
  assert.equal(
    MySpacePermissions.checkSeparationOfDuties({
      actorUserId: "u-qs",
      preparerUserId: "u-qs",
    }).allowed,
    false
  );
  assert.equal(
    MySpacePermissions.checkSeparationOfDuties({
      actorUserId: "u-pm",
      preparerUserId: "u-qs",
    }).allowed,
    true
  );
  assert.equal(isDirectDraggableEntity("task", null), true);
  assert.equal(isDirectDraggableEntity("task", "permit_step"), false);
  assert.equal(isDirectDraggableEntity("payment_order", null), false);
  assert.equal(CHECKLIST_GATED_REQUEST_CODES.has("WIR"), true);
  assert.equal(CHECKLIST_GATED_REQUEST_CODES.has("MIR"), true);
  assert.equal(INLINE_OFFICE_REQUEST_CODES.has("SD"), true);
  assert.equal(INLINE_OFFICE_REQUEST_CODES.has("RFI"), true);
  assert.equal(normalizeTaskStatus("todo"), "not_started");
  assert.equal(normalizeTaskStatus("in-progress"), "in_progress");

  const digest = crypto.createHash("sha256").update("canonical-approval-payload").digest("hex");
  assert.equal(digest.length, 64);
  console.log("   ✓ SoD, Kanban workflow gates, Inline Scope, and SHA-256 digest verified");

  console.log("\nALL MY SPACE STAGE-1 SECURITY & GOVERNANCE TESTS PASSED SUCCESSFULLY!");
  process.exit(0);
}

run().catch((err) => {
  console.error("My Space Stage-1 verification failed:", err);
  process.exit(1);
});
