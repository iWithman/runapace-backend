// src/middleware/requireActiveUser.ts
import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../db/dynamo";
import { userPK } from "../db/keys";
import { errorJson, forbidden } from "./http";

type UserStatus = "active" | "pending_delete" | "disabled" | "purged";

export async function requireActiveUser(event: any, userId: string) {
  const res = await ddb.send(
    new GetCommand({
      TableName: process.env.USERS_TABLE!,
      Key: { PK: userPK(userId) },
      ProjectionExpression: "#status, deleteStatus, purgeAt",
      ExpressionAttributeNames: { "#status": "status" }
    })
  );

  const item = res.Item as any;
  const status: UserStatus = (item?.status ?? "active") as UserStatus;
  const deleteStatus = item?.deleteStatus as string | undefined;
  const purgeAt = item?.purgeAt as string | undefined;

  if (status === "pending_delete" || deleteStatus === "pending_delete") {
    return errorJson(
      403,
      "ACCOUNT_PENDING_DELETE",
      purgeAt
        ? "Account is pending deletion. Restore your account to continue."
        : "Account is pending deletion.",
      event
    );
  }

  if (status !== "active") return forbidden("Account disabled", event);

  return { ok: true };
}