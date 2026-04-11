// actors.ts
import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { userPK } from "../db/keys";

export type Actor = {
  displayName?: string | null;
  email?: string | null;
  avatarKey?: string | null;
  avatarUrl?: string | null;
};

export async function getActorForUser(
  ddb: any,
  userId: string,
  email?: string | null
): Promise<Actor> {
  const res = await ddb.send(
    new GetCommand({
      TableName: process.env.USERS_TABLE!,
      Key: { PK: userPK(userId) }
    })
  );

  const user = res.Item as any;

  return {
    displayName: user?.displayName ?? null,
    avatarKey: user?.avatarKey ?? null,
    email: email ?? null
  };
}
