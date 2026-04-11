import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { clubPK } from "../../../../shared/src/db/keys";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { json, errorJson, notFound, forbidden } from "../../../../src/middleware/http";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";
import { getUserRole } from "../../../../src/services/authzService";
import { nowISO } from "../../../../src/utils/now";

function addDaysISO(iso: string, days: number) {
  const ms = new Date(iso).getTime() + days * 24 * 60 * 60 * 1000;
  return new Date(ms).toISOString();
}

type ClubStatus = "active" | "inactive";
type DeleteStatus = "pending_delete" | "none";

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

    const clubRes = await ddb.send(
      new GetCommand({
        TableName: process.env.CLUBS_TABLE!,
        Key: { PK: clubPK(clubId) },
        ProjectionExpression: "PK, clubId, #status, deleteStatus, purgeAt",
        ExpressionAttributeNames: { "#status": "status" }
      })
    );
    const club = clubRes.Item as any;
    if (!club) return notFound("Club not found", event);

    const now = nowISO();
    const purgeAtNew = addDaysISO(now, 30);

    const status: ClubStatus = (club.status ?? "active") as ClubStatus;
    const deleteStatus: DeleteStatus =
      (club.deleteStatus ?? "none") as DeleteStatus;

    if (deleteStatus === "pending_delete" || status === "inactive") {
      return json(
        200,
        {
          ok: true,
          clubId,
          purgeAt: club.purgeAt ?? purgeAtNew,
          alreadyDeleted: true
        },
        event
      );
    }

    await ddb.send(
      new UpdateCommand({
        TableName: process.env.CLUBS_TABLE!,
        Key: { PK: clubPK(clubId) },
        UpdateExpression: `
          SET
            #status = :inactive,
            deleteStatus = :pending,
            deletedAt = :t,
            purgeAt = :purgeAt,
            updatedAt = :t
        `,
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: {
          ":inactive": "inactive",
          ":pending": "pending_delete",
          ":t": now,
          ":purgeAt": purgeAtNew
        },
        ConditionExpression:
          "attribute_exists(PK) AND (attribute_not_exists(deleteStatus) OR deleteStatus <> :pending)"
      })
    );

    return json(200, { ok: true, clubId, purgeAt: purgeAtNew }, event);
  } catch (e: any) {
    console.error("deleteClub error", e);
    return errorJson(500, "INTERNAL_ERROR", "Failed to delete club", event);
  }
};