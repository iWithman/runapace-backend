import { ScanCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@runapace/shared/db/dynamo";

const USERS_TABLE = process.env.USERS_TABLE!;
const DRY_RUN = process.env.DRY_RUN === "1";

function extractUserIdFromPk(pk: string) {
  return pk.startsWith("USER#") ? pk.slice("USER#".length) : pk;
}

async function main() {
  if (!USERS_TABLE) throw new Error("Missing USERS_TABLE");

  console.log("repairUserUserId starting", {
    usersTable: USERS_TABLE,
    dryRun: DRY_RUN,
  });

  let lastEvaluatedKey: Record<string, any> | undefined;
  let scanned = 0;
  let fixed = 0;

  do {
    const res = await ddb.send(
      new ScanCommand({
        TableName: USERS_TABLE,
        ExclusiveStartKey: lastEvaluatedKey,
      })
    );

    const items = res.Items ?? [];

    for (const item of items) {
      scanned += 1;

      const pk = String(item.PK ?? "");
      if (!pk.startsWith("USER#")) continue;

      const derivedUserId = extractUserIdFromPk(pk);
      const currentUserId = item.userId ? String(item.userId) : "";

      if (currentUserId === derivedUserId) continue;

      if (DRY_RUN) {
        console.log("DRY_RUN userId would be repaired", {
          pk,
          currentUserId: currentUserId || null,
          newUserId: derivedUserId,
        });
      } else {
        await ddb.send(
          new UpdateCommand({
            TableName: USERS_TABLE,
            Key: { PK: pk },
            UpdateExpression: "SET userId = :userId, updatedAt = :updatedAt",
            ExpressionAttributeValues: {
              ":userId": derivedUserId,
              ":updatedAt": new Date().toISOString(),
            },
            ConditionExpression: "attribute_exists(PK)",
          })
        );
      }

      fixed += 1;
    }

    lastEvaluatedKey = res.LastEvaluatedKey;
  } while (lastEvaluatedKey);

  console.log("repairUserUserId summary", {
    scanned,
    fixed,
    dryRun: DRY_RUN,
  });
}

main().catch((err) => {
  console.error("repairUserUserId fatal error", err);
  process.exit(1);
});