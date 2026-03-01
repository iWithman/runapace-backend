import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../db/dynamo";
import { clubMembersPK } from "../db/keys";

const CLUB_MEMBERS_TABLE = process.env.CLUB_MEMBERS_TABLE!;

function userIdFromSk(sk: string) {
  if (!sk) return "";
  return sk.startsWith("USER#") ? sk.slice("USER#".length) : sk;
}

export async function listClubAdminUserIds(clubId: string): Promise<string[]> {
  const resp = await ddb.send(
    new QueryCommand({
      TableName: CLUB_MEMBERS_TABLE,
      KeyConditionExpression: "PK = :pk",
      ExpressionAttributeValues: {
        ":pk": clubMembersPK(clubId),
        ":owner": "owner",
        ":admin": "admin",
      },
      ExpressionAttributeNames: {
        "#role": "role",
      },
      FilterExpression: "#role IN (:owner, :admin)",
      ProjectionExpression: "SK, userId, #role",
    })
  );

  const items = resp.Items ?? [];

  const ids = items
    .map((it: any) => it.userId || userIdFromSk(it.SK))
    .filter(Boolean);

  return Array.from(new Set(ids));
}

