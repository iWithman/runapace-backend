import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../db/dynamo";
import { clubPK } from "../db/keys";
import { forbidden, notFound } from "../middleware/http";

export async function getClubById(clubId: string) {
  const res = await ddb.send(
    new GetCommand({
      TableName: process.env.CLUBS_TABLE!,
      Key: { PK: clubPK(clubId) },
    })
  );
  return res.Item as any | undefined;
}

export async function requireClubOwner(clubId: string, userId: string, event: any) {
  const club = await getClubById(clubId);
  if (!club) return notFound("Club not found", event);

  if (club.ownerUserId !== userId) {
    return forbidden("Owner only", event);
  }
  return null;
}
