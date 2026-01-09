import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../db/dynamo";
import { clubMembersPK } from "../db/keys";

const CLUB_MEMBERS_TABLE = process.env.CLUB_MEMBERS_TABLE!;

function userIdFromSk(sk?: string) {
  if (!sk) return "";
  return sk.startsWith("USER#") ? sk.slice("USER#".length) : sk;
}

export async function listClubMemberUserIds(clubId: string, cap = 1000): Promise<string[]> {
  let lastKey: any | undefined = undefined;
  const out: string[] = [];

  do {
    const resp = await ddb.send(
      new QueryCommand({
        TableName: CLUB_MEMBERS_TABLE,
        KeyConditionExpression: "PK = :pk",
        ExpressionAttributeValues: {
          ":pk": clubMembersPK(clubId),
          ":active": "active",
        },
        ExpressionAttributeNames: {
          "#status": "status",
        },
        FilterExpression: "#status = :active",
        ProjectionExpression: "SK, userId, #status",
        ExclusiveStartKey: lastKey,
        Limit: 200,
      })
    );

    const items = resp.Items ?? [];
    for (const it of items) {
      const id = (it as any).userId || userIdFromSk((it as any).SK);
      if (id) out.push(String(id));
      if (out.length >= cap) break;
    }

    lastKey = resp.LastEvaluatedKey;
  } while (lastKey && out.length < cap);

  return Array.from(new Set(out));
}
