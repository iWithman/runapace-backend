import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { clubPK } from "../../db/keys";
import { requireAuth } from "../../middleware/requireAuth";
import { json, errorJson, notFound, forbidden } from "../../middleware/http";
import { requireActiveUser } from "../../middleware/requireActiveUser";
import { getUserRole } from "../../services/authzService";
import { nowISO } from "../../utils/now";

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const clubId = event.pathParameters?.clubId as string;
    if (!clubId) return errorJson(400, "BAD_REQUEST", "Missing clubId", event);

    const role = await getUserRole(clubId, authed.userId);
    if (role !== "owner") return forbidden("Owners only", event);

    const now = nowISO();

    // Load club for previous visibility
    const clubRes = await ddb.send(
      new GetCommand({
        TableName: process.env.CLUBS_TABLE!,
        Key: { PK: clubPK(clubId) },
      })
    );
    const club = clubRes.Item as any;
    if (!club) return notFound("Club not found", event);

    const prevVis = club.visibilityBeforeDelete ?? "public";

    await ddb.send(
      new UpdateCommand({
        TableName: process.env.CLUBS_TABLE!,
        Key: { PK: clubPK(clubId) },
        UpdateExpression: `
          SET
            updatedAt = :t,
            visibility = :vis
          REMOVE
            deleteStatus, deletedAt, purgeAt, visibilityBeforeDelete
        `,
        ExpressionAttributeValues: {
          ":t": now,
          ":vis": prevVis,
        },
        // only restore if still pending and not yet past purgeAt
        ConditionExpression:
          "attribute_exists(PK) AND attribute_exists(purgeAt) AND purgeAt > :t",
      })
    );

    return json(200, { ok: true, clubId }, event);
  } catch (e: any) {
    console.error("restoreClub error", e);
    return errorJson(500, "INTERNAL_ERROR", "Failed to restore club", event);
  }
};