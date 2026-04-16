import {
  ScanCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { ddb } from "../src/db/dynamo";
import { clubPK, clubMembersPK, clubMembersSK } from "../src/db/keys";

const CLUBS_TABLE = process.env.CLUBS_TABLE!;
const CLUB_MEMBERS_TABLE = process.env.CLUB_MEMBERS_TABLE!;
const DRY_RUN = process.env.DRY_RUN === "1";

function nowIso() {
  return new Date().toISOString();
}

async function countActiveMembers(clubId: string) {
  const res = await ddb.send(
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
      FilterExpression: "attribute_not_exists(#status) OR #status = :active",
      Select: "COUNT",
    })
  );

  return res.Count ?? 0;
}

async function ensureOwnerMembership(club: any) {
  const ownerKey = {
    PK: clubMembersPK(club.clubId),
    SK: clubMembersSK(club.ownerUserId),
  };

  const existing = await ddb.send(
    new GetCommand({
      TableName: CLUB_MEMBERS_TABLE,
      Key: ownerKey,
    })
  );

  if (existing.Item) {
    let needsUpdate = false;
    const updates: string[] = [];
    const values: Record<string, any> = {};
    const names: Record<string, string> = {};

    if (existing.Item.role !== "owner") {
      updates.push("#role = :role");
      values[":role"] = "owner";
      names["#role"] = "role";
      needsUpdate = true;
    }

    if ((existing.Item.status ?? null) !== "active") {
      updates.push("#status = :status");
      values[":status"] = "active";
      names["#status"] = "status";
      needsUpdate = true;
    }

    if (needsUpdate) {
      updates.push("updatedAt = :updatedAt");
      values[":updatedAt"] = nowIso();

      if (DRY_RUN) {
        console.log("DRY_RUN owner membership would be updated", {
          clubId: club.clubId,
          ownerUserId: club.ownerUserId,
          updates,
        });
      } else {
        await ddb.send(
          new UpdateCommand({
            TableName: CLUB_MEMBERS_TABLE,
            Key: ownerKey,
            UpdateExpression: `SET ${updates.join(", ")}`,
            ExpressionAttributeNames: names,
            ExpressionAttributeValues: values,
            ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK)",
          })
        );
      }
    }

    return { created: false, updated: needsUpdate };
  }

  const now = nowIso();

  const newOwnerItem = {
    PK: clubMembersPK(club.clubId),
    SK: clubMembersSK(club.ownerUserId),
    clubId: club.clubId,
    userId: club.ownerUserId,
    role: "owner",
    status: "active",
    joinedAt: club.createdAt ?? now,
    createdAt: club.createdAt ?? now,
    updatedAt: now,
  };

  if (DRY_RUN) {
    console.log("DRY_RUN owner membership would be created", {
      clubId: club.clubId,
      ownerUserId: club.ownerUserId,
      item: newOwnerItem,
    });
  } else {
    await ddb.send(
      new PutCommand({
        TableName: CLUB_MEMBERS_TABLE,
        Item: newOwnerItem,
        ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)",
      })
    );
  }

  return { created: true, updated: false };
}

async function syncClubMemberCount(club: any, actualCount: number) {
  const currentCount = Number(club.memberCount ?? 0);

  if (currentCount === actualCount) {
    return false;
  }

  if (DRY_RUN) {
    console.log("DRY_RUN memberCount would be updated", {
      clubId: club.clubId,
      from: currentCount,
      to: actualCount,
    });
    return true;
  }

  await ddb.send(
    new UpdateCommand({
      TableName: CLUBS_TABLE,
      Key: { PK: clubPK(club.clubId) },
      UpdateExpression: "SET memberCount = :count, updatedAt = :updatedAt",
      ExpressionAttributeValues: {
        ":count": actualCount,
        ":updatedAt": nowIso(),
      },
      ConditionExpression: "attribute_exists(PK)",
    })
  );

  return true;
}

async function processClub(club: any) {
  const ownerRepair = await ensureOwnerMembership(club);
  const actualCount = await countActiveMembers(club.clubId);
  const currentCount = Number(club.memberCount ?? 0);
  const countFixed = await syncClubMemberCount(club, actualCount);

  return {
    clubId: club.clubId,
    name: club.name ?? null,
    ownerUserId: club.ownerUserId,
    ownerCreated: ownerRepair.created,
    ownerUpdated: ownerRepair.updated,
    oldCount: currentCount,
    newCount: actualCount,
    countFixed,
  };
}

async function main() {
  if (!CLUBS_TABLE) throw new Error("Missing CLUBS_TABLE");
  if (!CLUB_MEMBERS_TABLE) throw new Error("Missing CLUB_MEMBERS_TABLE");

  console.log("repairClubMembership starting", {
    clubsTable: CLUBS_TABLE,
    clubMembersTable: CLUB_MEMBERS_TABLE,
    dryRun: DRY_RUN,
  });

  let lastEvaluatedKey: Record<string, any> | undefined;
  const results: any[] = [];

  do {
    const res = await ddb.send(
      new ScanCommand({
        TableName: CLUBS_TABLE,
        ExclusiveStartKey: lastEvaluatedKey,
      })
    );

    const items = (res.Items ?? []).filter((x: any) => x.clubId && x.ownerUserId);

    for (const club of items) {
      try {
        const result = await processClub(club);
        results.push(result);
        console.log("processed club", result);
      } catch (err) {
        console.error("failed processing club", {
          clubId: club.clubId,
          ownerUserId: club.ownerUserId,
          err,
        });
      }
    }

    lastEvaluatedKey = res.LastEvaluatedKey;
  } while (lastEvaluatedKey);

  const summary = {
    total: results.length,
    ownersCreated: results.filter((x) => x.ownerCreated).length,
    ownersUpdated: results.filter((x) => x.ownerUpdated).length,
    countsFixed: results.filter((x) => x.countFixed).length,
    dryRun: DRY_RUN,
  };

  console.log("repair summary", summary);
}

main().catch((err) => {
  console.error("repairClubMembership fatal error", err);
  process.exit(1);
});