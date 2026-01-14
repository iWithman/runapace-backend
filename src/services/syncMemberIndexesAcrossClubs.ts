import { QueryCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../db/dynamo";
import {
  clubPK,
  clubMembersPK,
  clubMembersSK,
  clubMembersGsiPK
} from "../db/keys";

const lower = (s?: string | null) => (s || "").trim().toLowerCase();

const normalizeNameForIndex = (name?: string | null) => {
  const raw = lower(name);
  if (!raw) return "unknown";
  const collapsed = raw.replace(/\s+/g, " ").trim();

  const cleaned = collapsed.replace(/[^\p{L}\p{N} .'-]/gu, "").trim();
  return cleaned || "unknown";
};

const normalizeCityForIndex = (city?: string | null) => {
  const raw = lower(city);
  if (!raw) return "unknown";
  const collapsed = raw.replace(/\s+/g, " ").trim();
  const cleaned = collapsed.replace(/[^\p{L}\p{N} .'-]/gu, "").trim();
  return cleaned || "unknown";
};

const chunk = <T,>(arr: T[], size: number) => {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
};

export async function syncMemberIndexesAcrossClubs(params: {
  userId: string;
  displayName: string | null;
  homeCity: string | null;
}) {
  const { userId } = params;

  const membershipsRes = await ddb.send(
    new QueryCommand({
      TableName: process.env.CLUB_MEMBERS_TABLE!,
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk",
      ExpressionAttributeValues: {
        ":pk": clubMembersGsiPK(userId)
      },
      Limit: 500
    })
  );

  const memberships = (membershipsRes.Items || []) as any[];
  if (!memberships.length) return { updated: 0 };

  const displayName = params.displayName ?? null;
  const homeCity = params.homeCity ?? null;

  const displayNameLower = normalizeNameForIndex(displayName);
  const homeCityLower = normalizeCityForIndex(homeCity);

  // Update each membership row so club-scoped member search works
  // Must match what your joinClub writes:
  //   GSI2PK = CLUB#clubId
  //   GSI2SK = NAME#<displayNameLower>#USER#<userId>
  //   GSI3PK = CLUB#clubId#CITY#<homeCityLower>
  //   GSI3SK = NAME#<displayNameLower>#USER#<userId>
  // NOTE: Even if you “only do name search for now”, keep city indexes updated
  // so you don’t have to backfill later.
  const transactItems = memberships.map((m) => {
    const clubId = String(m.clubId ?? "");
    if (!clubId) return null;

    const clubPk = clubPK(clubId);

    const gsi2pk = clubPk;
    const gsi2sk = `NAME#${displayNameLower}#USER#${userId}`;

    const gsi3pk = `${clubPk}#CITY#${homeCityLower}`;
    const gsi3sk = `NAME#${displayNameLower}#USER#${userId}`;

    return {
      Update: {
        TableName: process.env.CLUB_MEMBERS_TABLE!,
        Key: {
          PK: clubMembersPK(clubId),
          SK: clubMembersSK(userId),
        },
        UpdateExpression: `
          SET
            #dn = :dn,
            #dnl = :dnl,
            #hc = :hc,
            #hcl = :hcl,
            #g2pk = :g2pk,
            #g2sk = :g2sk,
            #g3pk = :g3pk,
            #g3sk = :g3sk
        `,
        ExpressionAttributeNames: {
          "#dn": "displayName",
          "#dnl": "displayNameLower",
          "#hc": "homeCity",
          "#hcl": "homeCityLower",
          "#g2pk": "GSI2PK",
          "#g2sk": "GSI2SK",
          "#g3pk": "GSI3PK",
          "#g3sk": "GSI3SK"
        },
        ExpressionAttributeValues: {
          ":dn": displayName,
          ":dnl": displayNameLower,
          ":hc": homeCity,
          ":hcl": homeCityLower,
          ":g2pk": gsi2pk,
          ":g2sk": gsi2sk,
          ":g3pk": gsi3pk,
          ":g3sk": gsi3sk
        },
        ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK)",
      },
    };
  }).filter(Boolean) as any[];

  const batches = chunk(transactItems, 25);

  let updated = 0;

  for (const b of batches) {
    await ddb.send(
      new TransactWriteCommand({
        TransactItems: b
      })
    );
    updated += b.length;
  }

  return { updated };
}
