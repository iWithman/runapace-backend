import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../shared/src/db/dynamo";
import {
  clubAnalyticsPK,
  clubAnalyticsSK,
  clubUserActivityPK,
  clubUserActivitySK,
  clubUserActivityGsiPK,
  clubUserActivityGsiSK
} from "../../../shared/src/db/keys";

function dayFromIso(iso: string) {
  return String(iso).slice(0, 10);
}

export async function bumpClubDaily(
  clubId: string,
  isoNow: string,
  deltas: Record<string, number>
) {
  const day = dayFromIso(isoNow);

  const names: Record<string, string> = {
    "#day": "day"
  };

  const values: Record<string, any> = {
    ":ua": isoNow,
    ":day": day,
    ":clubId": clubId,
    ":z": 0
  };

  const sets: string[] = [
    "updatedAt = :ua",
    "#day = :day",
    "clubId = :clubId"
  ];

  let i = 0;
  for (const [field, inc] of Object.entries(deltas)) {
    if (!inc) continue;
    i += 1;
    const n = `#f${i}`;
    const v = `:v${i}`;
    names[n] = field;
    values[v] = inc;
    sets.push(`${n} = if_not_exists(${n}, :z) + ${v}`);
  }

  await ddb.send(
    new UpdateCommand({
      TableName: process.env.CLUB_ANALYTICS_DAILY_TABLE!,
      Key: { PK: clubAnalyticsPK(clubId), SK: clubAnalyticsSK(day) },
      UpdateExpression: `SET ${sets.join(", ")}`,
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values
    })
  );
}


export async function touchClubUserActivity(
  clubId: string,
  userId: string,
  isoNow: string,
  activityType: string
) {
  await ddb.send(
    new UpdateCommand({
      TableName: process.env.CLUB_USER_ACTIVITY_TABLE!,
      Key: { PK: clubUserActivityPK(clubId), SK: clubUserActivitySK(userId) },
      UpdateExpression:
        "SET clubId = :clubId, userId = :userId, lastActiveAt = :ts, lastActivityType = :t, updatedAt = :ts, " +
        "GSI1PK = :g1pk, GSI1SK = :g1sk",
      ExpressionAttributeValues: {
        ":clubId": clubId,
        ":userId": userId,
        ":ts": isoNow,
        ":t": activityType,
        ":g1pk": clubUserActivityGsiPK(clubId),
        ":g1sk": clubUserActivityGsiSK(isoNow, userId),
      },
    })
  );
}
