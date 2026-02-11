// src/middleware/requireActiveUser.ts
import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../db/dynamo";
import { userPK } from "../db/keys";
import { forbidden } from "./http";
import { nowISO } from "../utils/now";

type UserStatus = "active" | "pending_delete" | "disabled" | "purged";

export async function requireActiveUser(event: any, userId: string) {
  const now = nowISO();

  const res = await ddb.send(
    new GetCommand({
      TableName: process.env.USERS_TABLE!,
      Key: { PK: userPK(userId) },
      ProjectionExpression: "#status, deleteStatus, purgeAt, profileVisibility",
      ExpressionAttributeNames: { "#status": "status" }
    })
  );

  const item = res.Item as any;
  const status: UserStatus = (item?.status ?? "active") as UserStatus;
  const deleteStatus = item?.deleteStatus as string | undefined;
  const purgeAt = item?.purgeAt as string | undefined;
  const profileVisibility = item?.profileVisibility as string | undefined;

  // Case A: pending deletion + still within grace -> auto restore
  if ((status === "pending_delete" || deleteStatus === "pending_delete") && purgeAt) {
    if (purgeAt > now) {
      await ddb.send(
        new UpdateCommand({
          TableName: process.env.USERS_TABLE!,
          Key: { PK: userPK(userId) },
          UpdateExpression: `
            SET #status = :active, updatedAt = :t, profileVisibility = :public
            REMOVE deletedAt, purgeAt, deleteStatus
          `,
          ExpressionAttributeNames: { "#status": "status" },
          // broadened so it still works even if deleteStatus was removed by older code
          ConditionExpression:
            "attribute_exists(PK) AND (#status = :pending OR deleteStatus = :pending OR attribute_exists(purgeAt) OR attribute_exists(deletedAt))",
          ExpressionAttributeValues: {
            ":active": "active",
            ":t": now,
            ":public": "public",
            ":pending": "pending_delete"
          }
        })
      );

      return { ok: true, restored: true };
    }

    return forbidden("Account deletion window expired", event);
  }

  // Case B: already active, but profileVisibility is still private from a previous restore path
  // (common when you changed logic mid-dev)
  if (status === "active" && (profileVisibility ?? "public") === "private") {
    await ddb.send(
      new UpdateCommand({
        TableName: process.env.USERS_TABLE!,
        Key: { PK: userPK(userId) },
        UpdateExpression: "SET profileVisibility = :public, updatedAt = :t",
        ExpressionAttributeValues: { ":public": "public", ":t": now },
        ConditionExpression: "attribute_exists(PK)"
      })
    );
  }

  // Hard disabled (banned/admin)
  if (status !== "active") return forbidden("Account disabled", event);

  return { ok: true };
}
