import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { userPK } from "../../../../shared/src/db/keys";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";
import { json, errorJson } from "../../../../src/middleware/http";

type OwnerPlan = "free" | "pro";

function clubLimitForPlan(plan: OwnerPlan) {
  return plan === "pro" ? 3 : 1;
}

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const res = await ddb.send(
      new GetCommand({
        TableName: process.env.USERS_TABLE!,
        Key: { PK: userPK(authed.userId) },
        ProjectionExpression: "#ownerPlan, #ownedClubCount, #ownerPlanExpiresAt, #rcManagementUrl",
        ExpressionAttributeNames: {
          "#ownerPlan": "ownerPlan",
          "#ownedClubCount": "ownedClubCount",
          "#ownerPlanExpiresAt": "ownerPlanExpiresAt",
          "#rcManagementUrl": "rcManagementUrl"
        }
      })
    );

    const ownerPlan = ((res.Item as any)?.ownerPlan ?? "free") as OwnerPlan;
    const ownedClubCount = Number((res.Item as any)?.ownedClubCount ?? 0);
    const ownerPlanExpiresAt = (res.Item as any)?.ownerPlanExpiresAt ?? null;
    const managementUrl = (res.Item as any)?.rcManagementUrl ?? null;
    const clubLimit = clubLimitForPlan(ownerPlan);

    return json(
      200,
      {
        ownerPlan,
        ownerPlanExpiresAt,
        managementUrl,
        clubLimit,
        ownedClubCount,
        clubsRemaining: Math.max(0, clubLimit - ownedClubCount)
      },
      event
    );
  } catch (e) {
    console.error("getOwnerSubscription error", e);
    return errorJson(500, "INTERNAL_ERROR", "Failed to load subscription", event);
  }
};
