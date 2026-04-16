import {
  GetCommand,
  TransactWriteCommand,
  UpdateCommand,
  QueryCommand,
} from "@aws-sdk/lib-dynamodb";
import { ddb } from "@runapace/shared/db/dynamo";
import { clubMembersPK, clubMembersSK, clubPK } from "@runapace/shared/db/keys";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { forbidden, json, notFound, errorJson } from "@runapace/shared/middleware/http";
import { requirePermission } from "@runapace/shared/services/authzService";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";

async function countActiveMembers(clubId: string) {
  const res = await ddb.send(
    new QueryCommand({
      TableName: process.env.CLUB_MEMBERS_TABLE!,
      KeyConditionExpression: "PK = :pk",
      ExpressionAttributeValues: {
        ":pk": clubMembersPK(clubId),
        ":active": "active"
      },
      ExpressionAttributeNames: {
        "#status": "status"
      },
      FilterExpression: "attribute_not_exists(#status) OR #status = :active",
      Select: "COUNT"
    })
  );
  return res.Count ?? 0;
}

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const clubId = event.pathParameters?.clubId as string;
    const targetUserId = event.pathParameters?.userId as string;
    if (!clubId || !targetUserId) {
      return errorJson(400, "BAD_REQUEST", "Missing params", event);
    }

    const authz = await requirePermission(clubId, authed.userId, "manage");
    if (!authz.ok) return forbidden("Requires owner/admin", event);

    const mRes = await ddb.send(
      new GetCommand({
        TableName: process.env.CLUB_MEMBERS_TABLE!,
        Key: { PK: clubMembersPK(clubId), SK: clubMembersSK(targetUserId) }
      })
    );

    const membership = mRes.Item as any;
    if (!membership) return notFound("User is not a member", event);

    if (membership.role === "owner") {
      return forbidden("Cannot remove owner", event);
    }

    const status = membership.status ?? "active";

    if (status !== "active") {
      await ddb.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Delete: {
                TableName: process.env.CLUB_MEMBERS_TABLE!,
                Key: { PK: clubMembersPK(clubId), SK: clubMembersSK(targetUserId) },
                ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK)"
              }
            }
          ]
        })
      );

      const actual = await countActiveMembers(clubId);

      await ddb.send(
        new UpdateCommand({
          TableName: process.env.CLUBS_TABLE!,
          Key: { PK: clubPK(clubId) },
          UpdateExpression: "SET memberCount = :n",
          ExpressionAttributeValues: { ":n": actual },
          ConditionExpression: "attribute_exists(PK)"
        })
      );

      return json(200, { ok: true, removedInactive: true, repaired: true, memberCount: actual }, event);
    }

    await ddb.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Delete: {
              TableName: process.env.CLUB_MEMBERS_TABLE!,
              Key: { PK: clubMembersPK(clubId), SK: clubMembersSK(targetUserId) },
              ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK)"
            }
          },
          {
            Update: {
              TableName: process.env.CLUBS_TABLE!,
              Key: { PK: clubPK(clubId) },
              UpdateExpression: "SET memberCount = if_not_exists(memberCount, :one) + :negOne",
              ExpressionAttributeValues: {
                ":negOne": -1,
                ":one": 1,
                ":zero": 0
              },
              ConditionExpression:
                "attribute_exists(PK) AND (attribute_not_exists(memberCount) OR memberCount > :zero)"
            }
          }
        ]
      })
    );

    const actual = await countActiveMembers(clubId);

    await ddb.send(
      new UpdateCommand({
        TableName: process.env.CLUBS_TABLE!,
        Key: { PK: clubPK(clubId) },
        UpdateExpression: "SET memberCount = :n",
        ExpressionAttributeValues: { ":n": actual },
        ConditionExpression: "attribute_exists(PK)"
      })
    );

    return json(200, { ok: true, repaired: true, memberCount: actual }, event);
  } catch (err: any) {
    console.error("removeMember error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to remove member", event);
  }
};