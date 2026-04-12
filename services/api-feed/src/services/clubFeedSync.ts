import { QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@runapace/shared/db/dynamo";
import { clubFeedPK } from "@runapace/shared/db/keys";

async function findFeedActivitySKForPost(clubId: string, postId: string): Promise<string | null> {
  const pk = clubFeedPK(clubId);

  let lastKey: any = undefined;
  const pagesMax = 6; 
  const perPage = 25;

  for (let page = 0; page < pagesMax; page++) {
    const res = await ddb.send(
      new QueryCommand({
        TableName: process.env.CLUB_FEED_TABLE!,
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
        ExpressionAttributeValues: {
          ":pk": pk,
          ":sk": "ACT#",
          ":postId": postId
        },
        FilterExpression: "postId = :postId",
        ScanIndexForward: false,
        Limit: perPage,
        ExclusiveStartKey: lastKey,
        ProjectionExpression: "SK, postId"
      })
    );

    const hit = (res.Items || []).find((x: any) => String(x?.postId || "") === postId);
    if (hit?.SK) return String(hit.SK);

    if (!res.LastEvaluatedKey) break;
    lastKey = res.LastEvaluatedKey;
  }

  return null;
}

export async function syncFeedOnPostUpdate(opts: {
  clubId: string;
  postId: string;
  feedActivitySK?: string | null;
  content: string;
  mediaKeys: string[];
  updatedAtISO: string;
}) {
  const { clubId, postId, content, mediaKeys, updatedAtISO } = opts;

  const sk =
    (opts.feedActivitySK && String(opts.feedActivitySK)) ||
    (await findFeedActivitySKForPost(clubId, postId));

  if (!sk) return { ok: false, reason: "NO_FEED_ACTIVITY_SK" as const };

  await ddb.send(
    new UpdateCommand({
      TableName: process.env.CLUB_FEED_TABLE!,
      Key: { PK: clubFeedPK(clubId), SK: sk },
      UpdateExpression: "SET #content = :c, mediaKeys = :mk, updatedAt = :u REMOVE isDeleted, deletedAt",
      ExpressionAttributeNames: {
        "#content": "content"
      },
      ExpressionAttributeValues: {
        ":c": content.slice(0, 160),
        ":mk": Array.isArray(mediaKeys) ? mediaKeys : [],
        ":u": updatedAtISO
      },
      ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK)"
    })
  );

  return { ok: true, feedActivitySK: sk };
}

export async function syncFeedOnPostDelete(opts: {
  clubId: string;
  postId: string;
  feedActivitySK?: string | null;
  deletedAtISO: string;
}) {
  const { clubId, postId, deletedAtISO } = opts;

  const sk =
    (opts.feedActivitySK && String(opts.feedActivitySK)) ||
    (await findFeedActivitySKForPost(clubId, postId));

  if (!sk) return { ok: false, reason: "NO_FEED_ACTIVITY_SK" as const };

  await ddb.send(
    new UpdateCommand({
      TableName: process.env.CLUB_FEED_TABLE!,
      Key: { PK: clubFeedPK(clubId), SK: sk },
      UpdateExpression:
        "SET isDeleted = :t, deletedAt = :d, updatedAt = :d REMOVE #content, mediaKeys",
      ExpressionAttributeNames: {
        "#content": "content"
      },
      ExpressionAttributeValues: {
        ":t": true,
        ":d": deletedAtISO
      },
      ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK)"
    })
  );

  return { ok: true, feedActivitySK: sk };
}