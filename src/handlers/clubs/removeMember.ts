import { GetCommand, DeleteCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { clubMembersPK, clubMembersSK } from "../../db/keys";
import { requireAuth } from "../../middleware/requireAuth";
import { forbidden, json, notFound } from "../../middleware/http";
import { requirePermission } from "../../services/authzService";
import { requireActiveUser } from "../../middleware/requireActiveUser";

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const active = await requireActiveUser(event, authed.userId);
  if ((active as any).statusCode) return active;


  const clubId = event.pathParameters?.clubId as string;
  const targetUserId = event.pathParameters?.userId as string;

  const authz = await requirePermission(clubId, authed.userId, "manage");
  if (!authz.ok) return forbidden("Requires owner/admin", event);

  const mRes = await ddb.send(
    new GetCommand({
      TableName: process.env.CLUB_MEMBERS_TABLE!,
      Key: { PK: clubMembersPK(clubId), SK: clubMembersSK(targetUserId) },
    })
  );
  const membership = mRes.Item as any;
  if (!membership) return notFound("User is not a member", event);
  if (membership.role === "owner") return forbidden("Cannot remove owner", event);

  await ddb.send(
    new DeleteCommand({
      TableName: process.env.CLUB_MEMBERS_TABLE!,
      Key: { PK: clubMembersPK(clubId), SK: clubMembersSK(targetUserId) },
      ConditionExpression: "attribute_exists(PK)",
    })
  );

  return json(200, { ok: true }, event);
};
