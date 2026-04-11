import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../db/dynamo";
import { clubPK, userPK } from "../db/keys";
import { planLimit, errorJson } from "../../../../src/middleware/http";

export async function requireProForClubFeature(
  clubId: string,
  feature: string,
  event: any
) {
  const clubRes = await ddb.send(
    new GetCommand({
      TableName: process.env.CLUBS_TABLE!,
      Key: { PK: clubPK(clubId) },
      ProjectionExpression: "#ownerUserId",
      ExpressionAttributeNames: { "#ownerUserId": "ownerUserId" }
    })
  );

  const club = clubRes.Item as any | undefined;
  if (!club?.ownerUserId) {
    return errorJson(404, "NOT_FOUND", "Club not found", event);
  }

  const ownerId = String(club.ownerUserId);

  const ownerRes = await ddb.send(
    new GetCommand({
      TableName: process.env.USERS_TABLE!,
      Key: { PK: userPK(ownerId) },
      ProjectionExpression: "#ownerPlan",
      ExpressionAttributeNames: { "#ownerPlan": "ownerPlan" }
    })
  );

  const ownerPlan = ((ownerRes.Item as any)?.ownerPlan ?? "free") as "free" | "pro";

  if (ownerPlan !== "pro") {
    return planLimit(
      "Upgrade to Pro to access analytics.",
      {
        feature,
        plan: "free"
      },
      event
    );
  }

  return null; 
}
