import { DeleteCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@runapace/shared/db/dynamo";

function connectionPK(connectionId: string) {
  return `CONN#${connectionId}`;
}

function connectionSK() {
  return "META";
}

function roomConnIndexPK(connectionId: string) {
  return `CONNROOM#${connectionId}`;
}

function clubConnPK(clubId: string) {
  return `CHATCONN#CLUB#${clubId}`;
}

function clubConnSK(connectionId: string) {
  return `CONN#${connectionId}`;
}

export const handler = async (event: any) => {
  const connectionId = event?.requestContext?.connectionId;

  try {

    if (!connectionId) {
      return { statusCode: 200, body: "No connectionId." };
    }

    await ddb.send(
      new DeleteCommand({
        TableName: process.env.CHAT_CONNECTIONS_TABLE!,
        Key: {
          PK: connectionPK(connectionId),
          SK: connectionSK(),
        },
      })
    );

    const joinedRooms = await ddb.send(
      new QueryCommand({
        TableName: process.env.CHAT_CONNECTIONS_TABLE!,
        KeyConditionExpression: "PK = :pk",
        ExpressionAttributeValues: {
          ":pk": roomConnIndexPK(connectionId),
        },
      })
    );

    for (const item of joinedRooms.Items || []) {
      const clubId = item.clubId;

      await ddb.send(
        new DeleteCommand({
          TableName: process.env.CHAT_CONNECTIONS_TABLE!,
          Key: {
            PK: item.PK,
            SK: item.SK,
          },
        })
      );

      if (clubId) {
        await ddb.send(
          new DeleteCommand({
            TableName: process.env.CHAT_CONNECTIONS_TABLE!,
            Key: {
              PK: clubConnPK(clubId),
              SK: clubConnSK(connectionId),
            },
          })
        );
      }
    }

    return {
      statusCode: 200,
      body: "Disconnected.",
    };
  } catch (err: any) {
    console.error("[ws-disconnect] failed", err);
    return {
      statusCode: 200,
      body: "Disconnect cleanup failed.",
    };
  }
};