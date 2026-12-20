// Which requests a person may see. One definition, used by the request list and by the home summary,
// so a count on the home page can never include a request the list would hide.
//
// The clauses assume the query selects from `requests` left-joined to `requestRevisions` on the
// request's current revision.
import { eq, inArray, or, sql, type SQL } from "drizzle-orm";
import {
  requests,
  requestRevisions,
  requestPurposes,
  teamMembers,
  userTeamMembers,
  type Position,
  type RequestType,
  type TeamMember,
} from "@shared/schema";
import type { PermissionUser } from "@shared/permissions";
import { db } from "./db";
import { storage } from "./storage";

export async function requestVisibilityClauses(
  user: PermissionUser,
  allTypes: RequestType[],
  preloaded?: { userTeamMembersList?: TeamMember[]; allPositions?: Position[] },
): Promise<SQL[]> {
  const clauses: SQL[] = [];

  // Fetch only this viewer's linked team members (single indexed JOIN) and job positions in parallel,
  // or reuse preloaded arrays when called from batch services like My Space.
  const [userTeamMembersList, allPositions] = await Promise.all([
    preloaded?.userTeamMembersList
      ? Promise.resolve(preloaded.userTeamMembersList)
      : db
          .select({ member: teamMembers })
          .from(userTeamMembers)
          .innerJoin(teamMembers, eq(userTeamMembers.teamMemberId, teamMembers.id))
          .where(eq(userTeamMembers.userId, user.id))
          .then((rows) => rows.map((r) => r.member)),
    preloaded?.allPositions ? Promise.resolve(preloaded.allPositions) : storage.getAllPositions(),
  ]);
  const userPurposeIds = new Set<string>();
  let userHasNoPurpose = false;
  for (const tm of userTeamMembersList) {
    if (!tm.position) continue;
    const position = allPositions.find((p) => p.titleEnglish === tm.position);
    if (position?.purposeId) userPurposeIds.add(position.purposeId);
    // A position with no purpose assigned sees every purpose
    else userHasNoPurpose = true;
  }

  const isAdmin = user.role === "super_admin" || user.role === "developer_admin" || user.role === "org_admin";

  // By purpose: their own requests, requests with no purpose, and requests sharing one of their purposes
  if (!isAdmin && !userHasNoPurpose) {
    const purposeIdsArr = Array.from(userPurposeIds);
    const matchPurposeCond = purposeIdsArr.length > 0
      ? sql`exists (
          select 1 from ${requestPurposes} rp
          where rp.revision_id = ${requestRevisions.id}
          and rp.purpose_id in (${sql.join(purposeIdsArr.map((id) => sql`${id}`), sql`, `)})
        )`
      : sql`false`;

    clauses.push(
      or(
        eq(requests.createdBy, user.id),
        sql`not exists (
          select 1 from ${requestPurposes} rp
          where rp.revision_id = ${requestRevisions.id}
        )`,
        matchPurposeCond,
      ) as SQL,
    );
  }

  // NCR / RNCR: the contractor does not see an NCR before the consultant has decided on it, and the
  // consultant does not see the contractor's reply while it is still being prepared.
  const isGlobalAdmin = user.role === "super_admin" || user.role === "developer_admin";
  if (!isGlobalAdmin) {
    const ncrTypeId = allTypes.find((t) => t.code === "NCR")?.id;
    const rncrTypeId = allTypes.find((t) => t.code === "RNCR")?.id;
    const userOrgId = user.organizationId;
    const userTmOrgIds = userTeamMembersList.map((tm) => tm.organizationId).filter((id): id is string => !!id);
    const contractorConds: SQL[] = [];
    if (userOrgId) contractorConds.push(eq(requests.contractorId, userOrgId));
    if (userTmOrgIds.length > 0) contractorConds.push(inArray(requests.contractorId, userTmOrgIds));
    const isContractorSql = contractorConds.length > 0 ? or(...contractorConds) : sql`false`;

    if (ncrTypeId) {
      clauses.push(
        sql`NOT (${requests.requestTypeId} = ${ncrTypeId} AND ${isContractorSql} AND ${requestRevisions.approvalStatusCode} IS NULL)`,
      );
    }
    if (rncrTypeId) {
      clauses.push(
        sql`NOT (${requests.requestTypeId} = ${rncrTypeId} AND NOT ${isContractorSql} AND ${requestRevisions.currentStepId} IS NOT NULL AND ${requestRevisions.currentStepId} < 1003)`,
      );
    }
  }

  return clauses;
}
