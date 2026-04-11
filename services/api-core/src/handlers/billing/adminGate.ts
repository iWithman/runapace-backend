import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../db/dynamo";
import { clubMembersPK } from "../db/keys";
import { forbidden } from "../../../../src/middleware/http";
import { getSubscriptionOrDefault } from "./subscriptionRepo";
import { getClubById } from "../../../../src/middleware/requireClubOwner";

export async function requireProForAdmin(clubId: string, event: any) {
  const club = await getClubById(clubId);
  if (!club) return forbidden("Club not found", event);

  const sub = await getSubscriptionOrDefault(clubId, club.ownerUserId);
  if (sub.plan === "pro") return null;

  return forbidden("Requires Pro to add admins", event);
}

export async function countAdmins(clubId: string) {
  let count = 0;
  let lastKey: any = undefined;

  do {
    const res = await ddb.send(
      new QueryCommand({
        TableName: process.env.CLUB_MEMBERS_TABLE!,
        KeyConditionExpression: "PK = :pk",
        ExpressionAttributeValues: { ":pk": clubMembersPK(clubId), ":admin": "admin" },
        ExpressionAttributeNames: { "#role": "role" },
        FilterExpression: "#role = :admin",
        ExclusiveStartKey: lastKey,
        Select: "COUNT"
      })
    );

    count += res.Count ?? 0;
    lastKey = res.LastEvaluatedKey;
  } while (lastKey);

  return count;
}