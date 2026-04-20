import { ScanCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@runapace/shared/db/dynamo";
import { formatBibSortKey } from "@runapace/shared/services/bib";

const USERS_TABLE = process.env.USERS_TABLE!;
const DRY_RUN = process.env.DRY_RUN === "1";

function nowIso() {
  return new Date().toISOString();
}

function extractUserIdFromPk(pk: string) {
  return pk.startsWith("USER#") ? pk.slice("USER#".length) : pk;
}

async function loadAllUsers() {
  let lastEvaluatedKey: Record<string, any> | undefined;
  const users: any[] = [];

  do {
    const res = await ddb.send(
      new ScanCommand({
        TableName: USERS_TABLE,
        ExclusiveStartKey: lastEvaluatedKey,
        ProjectionExpression: "PK, userId, bibId, GSI4PK, GSI4SK, #status, deleteStatus, updatedAt",
        ExpressionAttributeNames: {
          "#status": "status",
        },
      })
    );

    users.push(...(res.Items ?? []));
    lastEvaluatedKey = res.LastEvaluatedKey;
  } while (lastEvaluatedKey);

  return users.filter((u) => String(u.PK ?? "").startsWith("USER#"));
}

async function main() {
  if (!USERS_TABLE) throw new Error("Missing USERS_TABLE");

  console.log("repairUserBibIds starting", {
    usersTable: USERS_TABLE,
    dryRun: DRY_RUN,
  });

  const users = await loadAllUsers();

  const usedBibs = new Set<number>();
  const missingBibUsers: any[] = [];

  for (const user of users) {
    const bib = typeof user.bibId === "number" ? user.bibId : Number(user.bibId);
    if (Number.isFinite(bib) && bib > 0) {
      usedBibs.add(bib);
    } else {
      missingBibUsers.push(user);
    }
  }

  let nextBib = 1;
  let fixed = 0;

  for (const user of missingBibUsers) {
    while (usedBibs.has(nextBib)) nextBib += 1;

    const pk = String(user.PK);
    const userId = user.userId ?? extractUserIdFromPk(pk);
    const newGsi4Sk = formatBibSortKey(nextBib, userId);

    if (DRY_RUN) {
      console.log("DRY_RUN bibId would be assigned", {
        pk,
        userId,
        oldBibId: user.bibId ?? null,
        newBibId: nextBib,
        newGSI4SK: newGsi4Sk,
      });
    } else {
      await ddb.send(
        new UpdateCommand({
          TableName: USERS_TABLE,
          Key: { PK: pk },
          UpdateExpression:
            "SET userId = :userId, bibId = :bibId, GSI4PK = :gsi4pk, GSI4SK = :gsi4sk, updatedAt = :updatedAt",
          ExpressionAttributeValues: {
            ":userId": userId,
            ":bibId": nextBib,
            ":gsi4pk": "MEMBERS",
            ":gsi4sk": newGsi4Sk,
            ":updatedAt": nowIso(),
          },
          ConditionExpression: "attribute_exists(PK)",
        })
      );
    }

    usedBibs.add(nextBib);
    fixed += 1;
    nextBib += 1;
  }

  console.log("repairUserBibIds summary", {
    totalUsers: users.length,
    missingBibUsers: missingBibUsers.length,
    fixed,
    dryRun: DRY_RUN,
  });
}

main().catch((err) => {
  console.error("repairUserBibIds fatal error", err);
  process.exit(1);
});