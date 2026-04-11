import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../db/dynamo";
import { clubPK, userPK } from "../db/keys";
import { errorJson, planLimit } from "../../../../src/middleware/http";

export type OwnerPlan = "free" | "pro";

export async function getOwnerPlanForClub(clubId: string) {
  const clubRes = await ddb.send(
    new GetCommand({
      TableName: process.env.CLUBS_TABLE!,
      Key: { PK: clubPK(clubId) },
      ProjectionExpression: "#ownerUserId",
      ExpressionAttributeNames: { "#ownerUserId": "ownerUserId" },
    })
  );

  const club = clubRes.Item as any | undefined;
  const ownerUserId = String(club?.ownerUserId ?? "");
  if (!ownerUserId) return { ok: false as const, reason: "club_not_found" as const };

  const ownerRes = await ddb.send(
    new GetCommand({
      TableName: process.env.USERS_TABLE!,
      Key: { PK: userPK(ownerUserId) },
      ProjectionExpression: "#ownerPlan, #ownedClubCount",
      ExpressionAttributeNames: {
        "#ownerPlan": "ownerPlan",
        "#ownedClubCount": "ownedClubCount"
      }
    })
  );

  const ownerPlan = ((ownerRes.Item as any)?.ownerPlan ?? "free") as OwnerPlan;
  const ownedClubCount = Number((ownerRes.Item as any)?.ownedClubCount ?? 0);

  return {
    ok: true as const,
    ownerUserId,
    ownerPlan,
    ownedClubCount
  };
}

export async function requireProFeature(
  clubId: string,
  feature: string,
  event: any,
  message = "Upgrade to Pro to access this feature."
) {
  const info = await getOwnerPlanForClub(clubId);
  if (!info.ok) return errorJson(404, "NOT_FOUND", "Club not found", event);

  if (info.ownerPlan !== "pro") {
    return planLimit(
      message,
      { feature, plan: "free" },
      event
    );
  }

  return null;
}
