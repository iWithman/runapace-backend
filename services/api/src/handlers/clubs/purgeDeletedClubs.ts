import { ScanCommand, QueryCommand, BatchWriteCommand, DeleteCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { clubPK, clubMembersPK } from "../../../../shared/src/db/keys";
import { nowISO } from "../../../../src/utils/now";

const chunk = <T,>(arr: T[], size: number) => {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
};

function parseClubIdFromPK(pk: string) {
  return pk?.startsWith("CLUB#") ? pk.slice("CLUB#".length) : pk;
}

async function queryAllByPK(tableName: string, pk: string) {
  const out: any[] = [];
  let ExclusiveStartKey: any | undefined = undefined;

  do {
    const res = await ddb.send(
      new QueryCommand({
        TableName: tableName,
        KeyConditionExpression: "PK = :pk",
        ExpressionAttributeValues: { ":pk": pk },
        ExclusiveStartKey,
        Limit: 500,
      })
    );
    out.push(...(res.Items ?? []));
    ExclusiveStartKey = res.LastEvaluatedKey;
  } while (ExclusiveStartKey);

  return out;
}

async function batchDelete(tableName: string, items: any[]) {
  for (const group of chunk(items, 25)) {
    let RequestItems: any = {
      [tableName]: group.map((it: any) => ({
        DeleteRequest: { Key: { PK: it.PK, SK: it.SK } },
      })),
    };

    for (let attempt = 0; attempt < 5; attempt++) {
      const res = await ddb.send(new BatchWriteCommand({ RequestItems }));
      const unprocessed = res.UnprocessedItems?.[tableName] ?? [];
      if (!unprocessed.length) break;

      RequestItems = { [tableName]: unprocessed };
      await new Promise((r) => setTimeout(r, 50 * (attempt + 1)));
    }
  }
}

export const handler = async () => {
  const now = nowISO();

  let purged = 0;
  let ExclusiveStartKey: any | undefined = undefined;

  do {
    const res = await ddb.send(
      new ScanCommand({
        TableName: process.env.CLUBS_TABLE!,
        FilterExpression: "deleteStatus = :pending AND purgeAt <= :now",
        ExpressionAttributeValues: {
          ":pending": "pending_delete",
          ":now": now,
        },
        ExclusiveStartKey,
        Limit: 1000,
      })
    );

    ExclusiveStartKey = res.LastEvaluatedKey;
    const clubs = (res.Items ?? []) as any[];

    for (const c of clubs) {
      const clubId = String(c.clubId ?? parseClubIdFromPK(String(c.PK ?? ""))).trim();
      if (!clubId) continue;

      // 1) delete memberships (no need to adjust memberCount because club is being purged)
      try {
        const memPK = clubMembersPK(clubId);
        const memberships = await queryAllByPK(process.env.CLUB_MEMBERS_TABLE!, memPK);
        if (memberships.length) await batchDelete(process.env.CLUB_MEMBERS_TABLE!, memberships);
      } catch (e) {
        console.error("purgeClubs: failed deleting memberships", { clubId, e });
      }

      // 2) delete invites (based on your invite PK = `CLUB#${clubId}`)
      if (process.env.CLUB_INVITES_TABLE) {
        try {
          const invPK = clubPK(clubId); // "CLUB#clubId"
          const invites = await queryAllByPK(process.env.CLUB_INVITES_TABLE!, invPK);
          if (invites.length) await batchDelete(process.env.CLUB_INVITES_TABLE!, invites);
        } catch (e) {
          console.error("purgeClubs: failed deleting invites", { clubId, e });
        }
      }

      // TODO (later): delete events, posts, RSVPs, notifications, media keys, etc.

      // 3) delete club item
      await ddb.send(
        new DeleteCommand({
          TableName: process.env.CLUBS_TABLE!,
          Key: { PK: clubPK(clubId) },
        })
      );

      purged++;
    }
  } while (ExclusiveStartKey);

  return { ok: true, purged };
};