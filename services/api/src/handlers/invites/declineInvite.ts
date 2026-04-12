import { QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@runapace/shared/db/dynamo";
import { inviteEmailGsiPK } from "@runapace/shared/db/keys";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { badRequest, conflict, json, notFound } from "@runapace/shared/middleware/http";
import { nowISO } from "@runapace/shared/utils/now";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const active = await requireActiveUser(event, authed.userId);
  if ((active as any).statusCode) return active;

  const inviteId = event.pathParameters?.inviteId as string;
  const emailLower = authed.email?.toLowerCase();
  if (!emailLower) return badRequest("Missing email claim on token", event);

  const res = await ddb.send(
    new QueryCommand({
      TableName: process.env.CLUB_INVITES_TABLE!,
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk",
      ExpressionAttributeValues: { ":pk": inviteEmailGsiPK(emailLower) },
    })
  );
  const invite = (res.Items || []).find((i: any) => i.inviteId === inviteId) as any;
  if (!invite) return notFound("Invite not found", event);
  if (invite.status !== "pending") return conflict("Invite is not pending", event);

  await ddb.send(
    new UpdateCommand({
      TableName: process.env.CLUB_INVITES_TABLE!,
      Key: { PK: invite.PK, SK: invite.SK },
      UpdateExpression: "SET #status = :declined, declinedAt = :t",
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: { ":declined": "declined", ":t": nowISO(), ":pending": "pending" },
      ConditionExpression: "#status = :pending",
    })
  );

  return json(200, { ok: true }, event);
};
