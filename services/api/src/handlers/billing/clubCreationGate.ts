import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@runapace/shared/db/dynamo";
import { userPK } from "@runapace/shared/db/keys";
import { errorJson, planLimit } from "@runapace/shared/middleware/http";

export type OwnerPlan = "free" | "pro";

export function clubLimitForPlan(plan: OwnerPlan) {
  return plan === "pro" ? 3 : 1;
}

export async function requireClubCreationAllowed(userId: string, event: any) {
  const res = await ddb.send(
    new GetCommand({
      TableName: process.env.USERS_TABLE!,
      Key: { PK: userPK(userId) },
      ProjectionExpression: "#ownerPlan, #ownedClubCount",
      ExpressionAttributeNames: {
        "#ownerPlan": "ownerPlan",
        "#ownedClubCount": "ownedClubCount",
      },
    })
  );

  // If user record doesn't exist, your requireActiveUser likely guarantees it,
  // but keep a safe fallback.
  if (!res.Item) return errorJson(404, "NOT_FOUND", "User not found", event);

  const ownerPlan = ((res.Item as any).ownerPlan ?? "free") as OwnerPlan;
  const ownedClubCount = Number((res.Item as any).ownedClubCount ?? 0);

  const limit = clubLimitForPlan(ownerPlan);

  if (ownedClubCount >= limit) {
    return planLimit(
      ownerPlan === "free"
        ? "Free plan allows 1 club. Upgrade to Pro to create up to 3 clubs."
        : "Pro plan allows up to 3 clubs.",
      {
        feature: "clubs",
        limit,
        used: ownedClubCount,
        period: "total",
        plan: ownerPlan,
      },
      event
    );
  }

  return null;
}
