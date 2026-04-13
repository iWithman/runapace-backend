import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../db/dynamo";
import { clubMembersPK, clubMembersSK } from "../db/keys";
import { forbidden } from "./http";

export async function getClubMembership(clubId: string, userId: string) {
  const res = await ddb.send(
    new GetCommand({
      TableName: process.env.CLUB_MEMBERS_TABLE!,
      Key: {
        PK: clubMembersPK(clubId),
        SK: clubMembersSK(userId),
      },
    })
  );

  return res.Item as any | undefined;
}

export async function requireClubMember(clubId: string, userId: string, event: any) {
  const member = await getClubMembership(clubId, userId);

  if (!member) {
    return forbidden("Members only", event);
  }

  if (member.status && String(member.status).toUpperCase() !== "ACTIVE") {
    return forbidden("Active members only", event);
  }

  return null;
}