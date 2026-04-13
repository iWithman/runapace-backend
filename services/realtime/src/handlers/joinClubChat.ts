import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import {
  ApiGatewayManagementApiClient,
  PostToConnectionCommand,
} from "@aws-sdk/client-apigatewaymanagementapi";
import { ddb } from "@runapace/shared/db/dynamo";
import { requireClubMember } from "@runapace/shared/middleware/requireClubMember";

function connectionPK(connectionId: string) {
  return `CONN#${connectionId}`;
}

function connectionSK() {
  return "META";
}

function clubConnPK(clubId: string) {
  return `CHATCONN#CLUB#${clubId}`;
}

function clubConnSK(connectionId: string) {
  return `CONN#${connectionId}`;
}

function roomConnIndexPK(connectionId: string) {
  return `CONNROOM#${connectionId}`;
}

function roomConnIndexSK(clubId: string) {
  return `CLUB#${clubId}`;
}

function wsClient(event: any) {
  const domain = event?.requestContext?.domainName;
  const stage = event?.requestContext?.stage;

  if (!domain) throw new Error("Missing requestContext.domainName");

  const endpoint = domain.includes(".execute-api.")
    ? `https://${domain}/${stage}`
    : `https://${domain}`;

  console.log("[ws-join] management endpoint", endpoint);

  return new ApiGatewayManagementApiClient({ endpoint });
}

export const handler = async (event: any) => {
  try {
    console.log("[ws-join] requestContext", JSON.stringify(event?.requestContext, null, 2));
    console.log("[ws-join] raw body", event?.body);

    const connectionId = event?.requestContext?.connectionId;
    if (!connectionId) {
      return { statusCode: 400, body: "Missing connectionId" };
    }

    const connRes = await ddb.send(
      new GetCommand({
        TableName: process.env.CHAT_CONNECTIONS_TABLE!,
        Key: {
          PK: connectionPK(connectionId),
          SK: connectionSK(),
        },
      })
    );

    const connItem = connRes.Item as any | undefined;
    const userId = connItem?.userId;

    if (!userId) {
      return { statusCode: 401, body: "Unauthorized connection" };
    }

    const body = JSON.parse(event?.body || "{}");
    const clubId = body?.clubId;

    console.log("[ws-join] parsed", { connectionId, userId, clubId });

    if (!clubId) {
      return { statusCode: 400, body: "Missing clubId" };
    }

    const memberCheck = await requireClubMember(clubId, userId, event);
    if ((memberCheck as any)?.statusCode) {
      return { statusCode: 403, body: "Members only" };
    }

    const joinedAt = new Date().toISOString();

    await ddb.send(
      new PutCommand({
        TableName: process.env.CHAT_CONNECTIONS_TABLE!,
        Item: {
          PK: clubConnPK(clubId),
          SK: clubConnSK(connectionId),
          connectionId,
          clubId,
          userId,
          joinedAt,
        },
      })
    );

    await ddb.send(
      new PutCommand({
        TableName: process.env.CHAT_CONNECTIONS_TABLE!,
        Item: {
          PK: roomConnIndexPK(connectionId),
          SK: roomConnIndexSK(clubId),
          connectionId,
          clubId,
          userId,
          joinedAt,
        },
      })
    );

    const client = wsClient(event);

    await client.send(
      new PostToConnectionCommand({
        ConnectionId: connectionId,
        Data: Buffer.from(
          JSON.stringify({
            type: "joinedClubChat",
            clubId,
          })
        ),
      })
    );

    console.log("[ws-join] joined", {
      connectionId,
      userId,
      clubId,
      domainName: event?.requestContext?.domainName,
      stage: event?.requestContext?.stage,
    });

    return {
      statusCode: 200,
      body: "Joined.",
    };
  } catch (err: any) {
    console.error("[ws-join] failed", err);
    return {
      statusCode: 500,
      body: err?.message || "Failed to join club chat",
    };
  }
};