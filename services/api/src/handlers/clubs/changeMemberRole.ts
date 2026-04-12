import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@runapace/shared/db/dynamo";
import { clubMembersPK, clubMembersSK } from "@runapace/shared/db/keys";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { forbidden, json } from "@runapace/shared/middleware/http";
import { validateBody } from "@runapace/shared/middleware/validate";
import { changeRoleSchema } from "@runapace/shared/schemas/club.schema";
import { requirePermission } from "@runapace/shared/services/authzService";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";
import { requireProForAdmin } from "@runapace/shared/middleware/adminGate";

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const active = await requireActiveUser(event, authed.userId);
  if ((active as any).statusCode) return active;


  const clubId = event.pathParameters?.clubId as string;
  const targetUserId = event.pathParameters?.userId as string;

  const authz = await requirePermission(clubId, authed.userId, "manage");
  if (!authz.ok) return forbidden("Requires owner/admin", event);

  const body = await validateBody(event, changeRoleSchema);
  if ((body as any).statusCode) return body;

  if (body.role === "owner" && authz.role !== "owner") return forbidden("Only owner can assign owner", event);

  if (body.role === "admin") {
    const gate = await requireProForAdmin(clubId, event);
    if (gate) return gate;
  }


  await ddb.send(
    new UpdateCommand({
      TableName: process.env.CLUB_MEMBERS_TABLE!,
      Key: { PK: clubMembersPK(clubId), SK: clubMembersSK(targetUserId) },
      UpdateExpression: "SET #role = :role",
      ExpressionAttributeNames: { "#role": "role" },
      ExpressionAttributeValues: { ":role": body.role },
      ConditionExpression: "attribute_exists(PK)"
    })
  );

  return json(200, { ok: true }, event);
};
