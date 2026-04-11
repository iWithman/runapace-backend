import { GetCommand, TransactWriteCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { clubPK, clubMembersPK, clubMembersSK } from "../../../../shared/src/db/keys";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { json, errorJson, forbidden } from "../../../../src/middleware/http";
import { getUserRole } from "../../../../src/services/authzService";
import { nowISO } from "../../../../src/utils/now";

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const clubId = event.pathParameters?.clubId as string;
    if (!clubId) return errorJson(400, "BAD_REQUEST", "Missing clubId", event);

    const body = event.body ? JSON.parse(event.body) : {};
    const newOwnerUserId = String(body?.newOwnerUserId ?? "").trim();
    if (!newOwnerUserId) {
      return errorJson(400, "BAD_REQUEST", "Missing newOwnerUserId", event);
    }

    // must be current owner
    const requesterRole = await getUserRole(clubId, authed.userId);
    if (requesterRole !== "owner") return forbidden("Owners only", event);

    // new owner must be an ACTIVE member
    const memRes = await ddb.send(
      new GetCommand({
        TableName: process.env.CLUB_MEMBERS_TABLE!,
        Key: { PK: clubMembersPK(clubId), SK: clubMembersSK(newOwnerUserId) },
      })
    );

    const mem = memRes.Item as any;
    if (!mem || (mem.status ?? "active") !== "active") {
      return errorJson(400, "BAD_REQUEST", "New owner must be an active member", event);
    }

    const t = nowISO();

    await ddb.send(
      new TransactWriteCommand({
        TransactItems: [
          // update club owner
          {
            Update: {
              TableName: process.env.CLUBS_TABLE!,
              Key: { PK: clubPK(clubId) },
              UpdateExpression: "SET ownerUserId = :new, updatedAt = :t",
              ExpressionAttributeValues: { ":new": newOwnerUserId, ":t": t },
              ConditionExpression: "attribute_exists(PK)",
            },
          },

          // demote old owner membership role
          {
            Update: {
              TableName: process.env.CLUB_MEMBERS_TABLE!,
              Key: { PK: clubMembersPK(clubId), SK: clubMembersSK(authed.userId) },
              UpdateExpression: "SET #role = :admin, updatedAt = :t",
              ExpressionAttributeNames: { "#role": "role" },
              ExpressionAttributeValues: { ":admin": "admin", ":t": t },
              ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK)",
            },
          },

          // promote new owner membership role
          {
            Update: {
              TableName: process.env.CLUB_MEMBERS_TABLE!,
              Key: { PK: clubMembersPK(clubId), SK: clubMembersSK(newOwnerUserId) },
              UpdateExpression: "SET #role = :owner, updatedAt = :t",
              ExpressionAttributeNames: { "#role": "role" },
              ExpressionAttributeValues: { ":owner": "owner", ":t": t },
              ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK)",
            },
          },
        ],
      })
    );

    return json(200, { ok: true }, event);
  } catch (e: any) {
    console.error("transferOwnership error", e);
    return errorJson(500, "INTERNAL_ERROR", "Failed to transfer ownership", event);
  }
};
