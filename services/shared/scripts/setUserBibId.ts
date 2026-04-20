import { GetCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@runapace/shared/db/dynamo";
import { userPK } from "@runapace/shared/db/keys";
import { formatBibSortKey } from "@runapace/shared/services/bib";

const USERS_TABLE = process.env.USERS_TABLE!;
const DRY_RUN = process.env.DRY_RUN === "1";

const userId = process.env.TARGET_USER_ID!;
const bibId = Number(process.env.TARGET_BIB_ID);

function nowIso() {
  return new Date().toISOString();
}

async function main() {
  if (!USERS_TABLE) throw new Error("Missing USERS_TABLE");
  if (!userId) throw new Error("Missing TARGET_USER_ID");
  if (!Number.isInteger(bibId) || bibId <= 0) {
    throw new Error("TARGET_BIB_ID must be a positive integer");
  }

  const targetKey = { PK: userPK(userId) };

  const targetRes = await ddb.send(
    new GetCommand({
      TableName: USERS_TABLE,
      Key: targetKey,
    })
  );

  if (!targetRes.Item) {
    throw new Error(`User not found for userId ${userId}`);
  }

  const bibLookup = await ddb.send(
    new QueryCommand({
      TableName: USERS_TABLE,
      IndexName: "GSI4",
      KeyConditionExpression: "GSI4PK = :pk AND GSI4SK BETWEEN :start AND :end",
      ExpressionAttributeValues: {
        ":pk": "MEMBERS",
        ":start": `BIB#${String(bibId).padStart(6, "0")}#USER#`,
        ":end": `BIB#${String(bibId).padStart(6, "0")}#USER#\uffff`,
      },
      ProjectionExpression: "PK, userId, bibId, GSI4PK, GSI4SK",
    })
  );

  const existing = (bibLookup.Items ?? []).find((x: any) => String(x.PK) !== String(targetKey.PK));

  if (existing) {
    throw new Error(`Bib ${bibId} is already used by ${existing.userId ?? existing.PK}`);
  }

  const nextGsi4Sk = formatBibSortKey(bibId, userId);

  if (DRY_RUN) {
    console.log("DRY_RUN user bib would be updated", {
      targetUserPk: targetKey.PK,
      oldBibId: targetRes.Item.bibId ?? null,
      newBibId: bibId,
      oldGSI4PK: targetRes.Item.GSI4PK ?? null,
      newGSI4PK: "MEMBERS",
      oldGSI4SK: targetRes.Item.GSI4SK ?? null,
      newGSI4SK: nextGsi4Sk,
      setUserId: targetRes.Item.userId ?? null,
      userIdToSet: userId,
    });
    return;
  }

  await ddb.send(
    new UpdateCommand({
      TableName: USERS_TABLE,
      Key: targetKey,
      UpdateExpression:
        "SET userId = :userId, bibId = :bibId, GSI4PK = :gsi4pk, GSI4SK = :gsi4sk, updatedAt = :updatedAt",
      ExpressionAttributeValues: {
        ":userId": userId,
        ":bibId": bibId,
        ":gsi4pk": "MEMBERS",
        ":gsi4sk": nextGsi4Sk,
        ":updatedAt": nowIso(),
      },
      ConditionExpression: "attribute_exists(PK)",
    })
  );

  console.log("user bib updated", {
    userId,
    bibId,
    GSI4SK: nextGsi4Sk,
  });
}

main().catch((err) => {
  console.error("setUserBibId fatal error", err);
  process.exit(1);
});