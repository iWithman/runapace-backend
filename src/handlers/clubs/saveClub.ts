import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { clubPK, savedPK, savedSK } from "../../db/keys";
import { requireAuth } from "../../middleware/requireAuth";
import { json, notFound } from "../../middleware/http";
import { nowISO } from "../../utils/now";

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const clubId = event.pathParameters?.clubId as string;

  const clubRes = await ddb.send(
    new GetCommand({ TableName: process.env.CLUBS_TABLE!, Key: { PK: clubPK(clubId) } })
  );
  const club = clubRes.Item as any;
  if (!club) return notFound("Club not found", event);

  await ddb.send(
    new PutCommand({
      TableName: process.env.SAVED_CLUBS_TABLE!,
      Item: {
        PK: savedPK(authed.userId),
        SK: savedSK(clubId),
        clubId,
        savedAt: nowISO(),
        clubName: club.name,
        city: club.city,
        imageUrl: club.imageUrl ?? null,
        imageKey: club.imageKey ?? null
      }
    })
  );

  return json(200, { ok: true }, event);
};
