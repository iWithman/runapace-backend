import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { z } from "zod";

import { ddb } from "@runapace/shared/db/dynamo";
import { userPK } from "@runapace/shared/db/keys";

import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";
import { json, errorJson, forbidden } from "@runapace/shared/middleware/http";
import { validateBody } from "@runapace/shared/middleware/validate";

const schema = z.object({
  plan: z.enum(["free", "pro"]),
});

export const handler = async (event: any) => {
  try {
    if (process.env.STAGE !== "dev") {
      return forbidden("This endpoint is only available in dev", event);
    }

    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const body = await validateBody(event, schema);
    if ((body as any).statusCode) return body;

    const plan = body.plan;

    await ddb.send(
      new UpdateCommand({
        TableName: process.env.USERS_TABLE!,
        Key: { PK: userPK(authed.userId) },
        UpdateExpression: "SET #ownerPlan = :plan",
        ExpressionAttributeNames: {
          "#ownerPlan": "ownerPlan"
        },
        ExpressionAttributeValues: {
          ":plan": plan
        }
      })
    );

    return json(
      200,
      {
        ok: true,
        ownerPlan: plan
      },
      event
    );
  } catch (err) {
    console.error("devSetOwnerPlan error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to set owner plan", event);
  }
};
