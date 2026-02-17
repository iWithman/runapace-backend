// scripts/backfillRsvpStartsAtEpoch.ts

import "dotenv/config";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, ScanCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { rsvpGsi2PK, rsvpGsi2SK, padEpoch } from "../src/db/keys";

const TABLE = process.env.EVENT_RSVPS_TABLE;
if (!TABLE) {
  throw new Error("Missing env EVENT_RSVPS_TABLE");
}

const client = new DynamoDBClient({});
const ddb = DynamoDBDocumentClient.from(client);

function isoToMs(iso?: string | null) {
  const t = iso ? Date.parse(String(iso)) : NaN;
  return Number.isFinite(t) ? t : 0;
}

function extractStartsAtFromLegacyRsvp(r: any): string | null {
  if (!r) return null;

  const gsi1 = String(r.GSI1SK || "");
  const startsAt =
    r.startAt ||
    r.startsAt ||
    (gsi1.includes("START#") ? gsi1.split("START#")[1]?.split("#EVENT#")[0] : null);

  return startsAt ? String(startsAt) : null;
}

function extractEventId(r: any): string | null {
  if (!r) return null;
  if (r.eventId) return String(r.eventId);

  const gsi1 = String(r.GSI1SK || "");
  if (gsi1.includes("#EVENT#")) return gsi1.split("#EVENT#")[1] || null;

  return null;
}

function extractUserId(r: any): string | null {
  if (!r) return null;

  // Common patterns: r.userId present
  if (r.userId) return String(r.userId);

  // Or embedded in GSI1PK like USER#<id> or RSVP#USER#<id>
  const gsi1pk = String(r.GSI1PK || "");
  const m = gsi1pk.match(/USER#([A-Za-z0-9\-_]+)/);
  if (m?.[1]) return m[1];

  return null;
}

async function run() {
  console.log(`Backfill start: ${TABLE}`);

  let scanned = 0;
  let updated = 0;
  let skipped = 0;

  let ExclusiveStartKey: any = undefined;

  for (;;) {
    const res = await ddb.send(
      new ScanCommand({
        TableName: TABLE,
        ExclusiveStartKey,
        Limit: 200
      })
    );

    const items = (res.Items || []) as any[];
    ExclusiveStartKey = res.LastEvaluatedKey;

    for (const it of items) {
      scanned++;

      const pk = it.PK;
      const sk = it.SK;

      if (!pk || !sk) {
        skipped++;
        continue;
      }

      // already backfilled?
      if (it.GSI2PK && it.GSI2SK && Number(it.startsAtEpoch || it.startsAtEpochSeconds)) {
        skipped++;
        continue;
      }

      const userId = extractUserId(it);
      const eventId = extractEventId(it);
      const startsAtIso = extractStartsAtFromLegacyRsvp(it) || (it.startsAt ? String(it.startsAt) : null);

      if (!userId || !eventId || !startsAtIso) {
        skipped++;
        continue;
      }

      const ms = isoToMs(startsAtIso);
      if (!ms) {
        skipped++;
        continue;
      }

      const epoch = Math.floor(ms / 1000);
      const gsi2pk = rsvpGsi2PK(userId);
      const gsi2sk = rsvpGsi2SK(epoch, eventId);

      try {
        await ddb.send(
          new UpdateCommand({
            TableName: TABLE,
            Key: { PK: pk, SK: sk },
            UpdateExpression:
              "SET startsAtEpoch = :e, GSI2PK = :p, GSI2SK = :s",
            ExpressionAttributeValues: {
              ":e": epoch,
              ":p": gsi2pk,
              ":s": gsi2sk
            }
          })
        );
        updated++;
      } catch (err) {
        console.error("Update failed", { PK: pk, SK: sk, epoch: padEpoch(epoch), err });
      }
    }

    console.log(`Progress scanned=${scanned} updated=${updated} skipped=${skipped}`);

    if (!ExclusiveStartKey) break;
  }

  console.log(`Backfill done scanned=${scanned} updated=${updated} skipped=${skipped}`);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
