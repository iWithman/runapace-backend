import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { clubPK } from "../../../../shared/src/db/keys";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { json, errorJson, forbidden } from "../../../../src/middleware/http";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";
import { getUserRole } from "../../../../src/services/authzService";
import { nowISO } from "../../../../src/utils/now";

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

    await ddb.send(
      new UpdateCommand({
        TableName: process.env.CLUBS_TABLE!,
        Key: { PK: clubPK(clubId) },
        UpdateExpression: `
          SET
            #status = :active,
            updatedAt = :t
          REMOVE
            deleteStatus, deletedAt, purgeAt
        `,
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: {
          ":active": "active",
          ":t": now
        },
        ConditionExpression:
          "attribute_exists(PK) AND attribute_exists(purgeAt) AND purgeAt > :t"
      })
    );

    return json(200, { ok: true, clubId }, event);
  } catch (e: any) {
    console.error("restoreClub error", e);

    if (e?.name === "ConditionalCheckFailedException") {
      return errorJson(409, "RESTORE_NOT_ALLOWED", "Restore window expired or club not pending deletion", event);
    }
    return errorJson(500, "INTERNAL_ERROR", "Failed to restore club", event);
  }
};