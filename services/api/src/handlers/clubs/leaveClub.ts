import {
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand
} from "@aws-sdk/lib-dynamodb";
import { ddb } from "@runapace/shared/db/dynamo";
import {
  clubPK,
  clubMembersPK,
  clubMembersSK,
  clubFeedPK
} from "@runapace/shared/db/keys";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { json, errorJson, notFound } from "@runapace/shared/middleware/http";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";

const MEMBER_ACTIVITY_TYPES = new Set([
  "new_member",
  "member_joined",
  "invite_accepted",
  "join_request_accepted"
]);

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

async function findLatestMemberJoinActivity(clubId: string, userId: string) {
  const res = await ddb.send(
    new QueryCommand({
      TableName: process.env.CLUB_FEED_TABLE!,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: {
        ":pk": clubFeedPK(clubId),
        ":sk": "ACT#"
      },
      ScanIndexForward: false,
      Limit: 100
    })
  );

  const items = (res.Items || []).filter((x: any) => {
    const type = String(x?.type || "").toLowerCase();
    if (!MEMBER_ACTIVITY_TYPES.has(type)) return false;

    const subjectUserId =
      x?.joinedUserId ||
      x?.memberUserId ||
      x?.subjectUserId ||
      x?.targetUserId ||
      x?.userId ||
      x?.actorUserId ||
      null;

    return String(subjectUserId || "") === String(userId);
  });

  if (!items.length) return null;

  items.sort((a: any, b: any) => {
    const ta = Date.parse(String(a?.joinedAt || a?.createdAt || 0)) || 0;
    const tb = Date.parse(String(b?.joinedAt || b?.createdAt || 0)) || 0;
    return tb - ta;
  });

  return items[0] || null;
}

async function markMemberJoinActivityInactive(clubId: string, userId: string) {
  const item = await findLatestMemberJoinActivity(clubId, userId);
  if (!item?.PK || !item?.SK) return false;

  const now = new Date().toISOString();

  await ddb.send(
    new UpdateCommand({
      TableName: process.env.CLUB_FEED_TABLE!,
      Key: {
        PK: item.PK,
        SK: item.SK
      },
      UpdateExpression:
        "SET isActive = :false, leftAt = :now, updatedAt = :now",
      ExpressionAttributeValues: {
        ":false": false,
        ":now": now
      },
      ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK)"
    })
  );

  return true;
}

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const clubId = event.pathParameters?.clubId as string;
    if (!clubId) return errorJson(400, "BAD_REQUEST", "Missing clubId", event);

    const clubRes = await ddb.send(
      new GetCommand({
        TableName: process.env.CLUBS_TABLE!,
        Key: { PK: clubPK(clubId) }
      })
    );

    if (!clubRes.Item) return notFound("Club not found", event);

    if (clubRes.Item.ownerUserId === authed.userId) {
      return errorJson(
        400,
        "OWNER_CANNOT_LEAVE",
        "Club owner cannot leave their own club",
        event
      );
    }

    try {
      await ddb.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Delete: {
                TableName: process.env.CLUB_MEMBERS_TABLE!,
                Key: {
                  PK: clubMembersPK(clubId),
                  SK: clubMembersSK(authed.userId)
                },
                ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK)"
              }
            },
            {
              Update: {
                TableName: process.env.CLUBS_TABLE!,
                Key: { PK: clubPK(clubId) },
                UpdateExpression:
                  "SET memberCount = if_not_exists(memberCount, :one) + :negOne",
                ExpressionAttributeValues: {
                  ":negOne": -1,
                  ":zero": 0,
                  ":one": 1
                },
                ConditionExpression:
                  "attribute_exists(PK) AND (attribute_not_exists(memberCount) OR memberCount > :zero)"
              }
            }
          ]
        })
      );

      try {
        await markMemberJoinActivityInactive(clubId, authed.userId);
      } catch (feedErr) {
        console.error("leaveClub feed activity inactive update failed", {
          clubId,
          userId: authed.userId,
          feedErr
        });
      }

      return json(200, { left: true }, event);
    } catch (err: any) {
      if (err?.name === "TransactionCanceledException") {
        const memberKey = {
          PK: clubMembersPK(clubId),
          SK: clubMembersSK(authed.userId)
        };

        const m = await ddb.send(
          new GetCommand({
            TableName: process.env.CLUB_MEMBERS_TABLE!,
            Key: memberKey
          })
        );

        if (m.Item) {
          console.error("leaveClub canceled but member still exists", {
            clubId,
            userId: authed.userId,
            err
          });
          return errorJson(500, "INTERNAL_ERROR", "Failed to leave club", event);
        }

        const actual = await countActiveMembers(clubId);

        try {
          await ddb.send(
            new UpdateCommand({
              TableName: process.env.CLUBS_TABLE!,
              Key: { PK: clubPK(clubId) },
              UpdateExpression: "SET memberCount = :n",
              ExpressionAttributeValues: { ":n": actual },
              ConditionExpression: "attribute_exists(PK)"
            })
          );

          try {
            await markMemberJoinActivityInactive(clubId, authed.userId);
          } catch (feedErr) {
            console.error("leaveClub repair feed activity inactive update failed", {
              clubId,
              userId: authed.userId,
              feedErr
            });
          }

          return json(
            200,
            {
              left: true,
              alreadyLeft: true,
              repaired: true,
              memberCount: actual
            },
            event
          );
        } catch (rerr) {
          console.error("leaveClub repair failed", {
            clubId,
            userId: authed.userId,
            rerr
          });
          return json(
            200,
            {
              left: true,
              alreadyLeft: true,
              repaired: false,
              memberCount: actual
            },
            event
          );
        }
      }

      throw err;
    }
  } catch (err: any) {
    console.error("leaveClub error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to leave club", event);
  }
};