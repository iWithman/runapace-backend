import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { clubPK } from "../../db/keys";
import { requireAuth } from "../../middleware/requireAuth";
import { json, errorJson, notFound, forbidden } from "../../middleware/http";
import { requireActiveUser } from "../../middleware/requireActiveUser";
import { getUserRole } from "../../services/authzService";
import { nowISO } from "../../utils/now";

function addDaysISO(iso: string, days: number) {
  const ms = new Date(iso).getTime() + days * 24 * 60 * 60 * 1000;
  return new Date(ms).toISOString();
}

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

    // Ensure club exists
    const clubRes = await ddb.send(
      new GetCommand({
        TableName: process.env.CLUBS_TABLE!,
        Key: { PK: clubPK(clubId) },
      })
    );
    const club = clubRes.Item as any;
    if (!club) return notFound("Club not found", event);

    const now = nowISO();
    const purgeAt = addDaysISO(now, 30);

    const prevVisibility = club.visibility ?? "public";

    await ddb.send(
      new UpdateCommand({
        TableName: process.env.CLUBS_TABLE!,
        Key: { PK: clubPK(clubId) },
        UpdateExpression: `
          SET
            deleteStatus = :pending,
            deletedAt = :t,
            purgeAt = :purgeAt,
            updatedAt = :t,
            visibility = :private,
            visibilityBeforeDelete = if_not_exists(visibilityBeforeDelete, :prevVis)
        `,
        ExpressionAttributeValues: {
          ":pending": "pending_delete",
          ":t": now,
          ":purgeAt": purgeAt,
          ":private": "private",
          ":prevVis": prevVisibility,
        },
        ConditionExpression:
          "attribute_exists(PK) AND (attribute_not_exists(deleteStatus) OR deleteStatus <> :pending)",
      })
    );

    return json(200, { ok: true, clubId, purgeAt }, event);
  } catch (e: any) {
    console.error("deleteClub error", e);
    return errorJson(500, "INTERNAL_ERROR", "Failed to delete club", event);
  }
};