import { PutCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@runapace/shared/db/dynamo";
import { verifyWsToken } from "./auth";

function connectionPK(connectionId: string) {
  return `CONN#${connectionId}`;
}

function connectionSK() {
  return "META";
}

export const handler = async (event: any) => {
  try {

    const token =
      event?.queryStringParameters?.token ||
      event?.headers?.Authorization ||
      event?.headers?.authorization;

    const cleanedToken =
      typeof token === "string" ? token.replace(/^Bearer\s+/i, "") : undefined;

    const claims: any = await verifyWsToken(cleanedToken);
    const userId = claims?.sub;
    const connectionId = event?.requestContext?.connectionId;

    if (!userId || !connectionId) {
      return { statusCode: 401, body: "Unauthorized" };
    }

    await ddb.send(
      new PutCommand({
        TableName: process.env.CHAT_CONNECTIONS_TABLE!,
        Item: {
          PK: connectionPK(connectionId),
          SK: connectionSK(),
          connectionId,
          userId,
          connectedAt: new Date().toISOString(),
          domainName: event?.requestContext?.domainName,
          stage: event?.requestContext?.stage,
        },
      })
    );

    return {
      statusCode: 200,
      body: "Connected.",
    };
  } catch (err: any) {
    console.error("[ws-connect] failed", err);
    return {
      statusCode: 401,
      body: err?.message || "Unauthorized",
    };
  }
};