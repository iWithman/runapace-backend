import { QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@runapace/shared/db/dynamo";
import { badRequest, forbidden, json, notFound, unauthorized } from "@runapace/shared/middleware/http";
import { getUserId, isAdmin } from "@runapace/shared/lib/auth";

const TABLE = process.env.FEEDBACK_TABLE!;
const GSI_ID = process.env.FEEDBACK_GSI_ID || "GSI3_FEEDBACKID";

const allowedStatus = new Set(["new", "triaged", "planned", "closed"]);
const allowedPriority = new Set(["low", "med", "high"]);

function parseBody(event: any) {
  if (!event?.body) return {};

  if (typeof event.body === "object") return event.body;

  if (typeof event.body !== "string") {
    throw new Error("Body is not string/object");
  }

  const raw = event.isBase64Encoded
    ? Buffer.from(event.body, "base64").toString("utf8")
    : event.body;

  return JSON.parse(raw);
}

async function getFeedbackItemById(feedbackId: string) {
  const resp = await ddb.send(
    new QueryCommand({
      TableName: TABLE,
      IndexName: GSI_ID,
      KeyConditionExpression: "GSI3PK = :pk",
      ExpressionAttributeValues: {
        ":pk": `FEEDBACKID#${feedbackId}`,
      },
      Limit: 1,
      ScanIndexForward: false,
    })
  );

  return (resp.Items ?? [])[0];
}

export async function handler(event: any) {
  const userId = getUserId(event);
  if (!userId) return unauthorized("Unauthorized", event);
  if (!isAdmin(event)) return forbidden("Admin only", event);

  const feedbackId = event?.pathParameters?.feedbackId;
  if (!feedbackId) return badRequest("Missing feedbackId", event);

  let body: any = {};
  try {
    body = parseBody(event);
  } catch {
    return badRequest("Invalid JSON body", event);
  }

  const status = body.status != null ? String(body.status).toLowerCase() : undefined;
  const priority = body.priority != null ? String(body.priority).toLowerCase() : undefined;
  const adminNotes = body.adminNotes != null ? String(body.adminNotes) : undefined;

  if (status && !allowedStatus.has(status)) {
    return badRequest("Invalid status: new, triaged, planned, closed", event);
  }
  if (priority && !allowedPriority.has(priority)) {
    return badRequest("Invalid priority: low, med, high", event);
  }
  if (adminNotes && adminNotes.length > 2000) {
    return badRequest("adminNotes too long (max 2000)", event);
  }

  const existing = await getFeedbackItemById(feedbackId);
  if (!existing) return notFound("Not found", event);

  const updates: string[] = [];
  const names: Record<string, string> = {};
  const values: Record<string, any> = {};

  if (status) {
    updates.push("#status = :status", "#gsi2pk = :gsi2pk");
    names["#status"] = "status";
    names["#gsi2pk"] = "GSI2PK";
    values[":status"] = status;
    values[":gsi2pk"] = `STATUS#${status}`;
  }

  if (priority) {
    updates.push("#priority = :priority");
    names["#priority"] = "priority";
    values[":priority"] = priority;
  }

  if (adminNotes !== undefined) {
    updates.push("#adminNotes = :adminNotes");
    names["#adminNotes"] = "adminNotes";
    values[":adminNotes"] = adminNotes;
  }

  if (updates.length === 0) return badRequest("No fields to update", event);

  await ddb.send(
    new UpdateCommand({
      TableName: TABLE,
      Key: { PK: existing.PK, SK: existing.SK },
      UpdateExpression: `SET ${updates.join(", ")}`,
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
    })
  );

  return json(200, { ok: true }, event);
}
