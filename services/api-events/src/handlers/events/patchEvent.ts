import { TransactWriteCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb"
import { ddb } from "../../../../shared/src/db/dynamo"
import { requireAuth } from "@runapace/shared/middleware/requireAuth"
import { forbidden, json, errorJson, notFound } from "@runapace/shared/middleware/http"
import { validateBody } from "@runapace/shared/middleware/validate"
import { patchEventSchema } from "../../../../shared/src/schemas/event.schema"
import { requirePermission } from "@runapace/shared/services/authzService"
import { lookupEventById } from "../../../../shared/src/services/eventLookup"
import { eventPK, eventSK } from "../../../../shared/src/db/keys"
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser"
import { nowISO } from "@runapace/shared/utils/now"
import { listClubMemberUserIds } from "@runapace/shared/services/listClubMemberUserIds"
import { notifyClubMembers } from "@runapace/shared/services/notificationService"
import { actorLabel } from "@runapace/shared/lib/actorLabel"
import { getActorForUser } from "@runapace/shared/lib/actor"

function summarizeChanges(existing: any, body: any) {
  const changes: string[] = []

  if (body.title !== undefined && body.title !== existing.title) changes.push("title")
  if (body.startAt !== undefined && body.startAt !== existing.startAt) changes.push("time")
  if (body.location !== undefined && body.location !== (existing.location ?? null)) changes.push("location")
  if (body.description !== undefined && body.description !== (existing.description ?? null)) changes.push("details")
  if (body.status !== undefined && body.status !== (existing.status ?? "active")) changes.push("status")

  const prevLat = typeof existing.lat === "number" ? existing.lat : null
  const prevLng = typeof existing.lng === "number" ? existing.lng : null
  const nextLat = body.lat !== undefined ? (typeof body.lat === "number" ? body.lat : null) : prevLat
  const nextLng = body.lng !== undefined ? (typeof body.lng === "number" ? body.lng : null) : prevLng
  const prevR = typeof existing.checkinRadiusM === "number" ? existing.checkinRadiusM : 150
  const nextR = body.checkinRadiusM !== undefined ? Number(body.checkinRadiusM) : prevR

  const geoChanged = nextLat !== prevLat || nextLng !== prevLng || nextR !== prevR
  if (geoChanged && !changes.includes("location")) changes.push("location")

  if (!changes.length) return "updated an event"
  if (changes.length === 1) return `updated the event ${changes[0]}`
  if (changes.length === 2) return `updated the event ${changes[0]} and ${changes[1]}`
  return `updated the event ${changes.slice(0, -1).join(", ")} and ${changes[changes.length - 1]}`
}

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event)
    if ((authed as any).statusCode) return authed

    const active = await requireActiveUser(event, authed.userId)
    if ((active as any).statusCode) return active

    const clubId = event.pathParameters?.clubId as string
    const eventId = event.pathParameters?.eventId as string
    if (!clubId || !eventId) {
      return errorJson(400, "BAD_REQUEST", "Missing clubId/eventId", event)
    }

    const authz = await requirePermission(clubId, authed.userId, "edit")
    if (!authz.ok) return forbidden("Requires owner/admin/editor", event)

    const body = await validateBody(event, patchEventSchema)
    if ((body as any).statusCode) return body

    const existing = await lookupEventById(clubId, eventId)
    if (!existing) return notFound("Event not found", event)

    const updatedAt = nowISO()

    const nextStatus = body.status ?? (existing.status ?? "active")
    const nextCanceledAt =
      body.status === undefined
        ? (existing.canceledAt ?? null)
        : body.status === "canceled"
        ? nowISO()
        : null

    const nextStartAt = body.startAt ?? existing.startAt
    const moving = nextStartAt !== existing.startAt

    const prevLat = typeof existing.lat === "number" ? existing.lat : null
    const prevLng = typeof existing.lng === "number" ? existing.lng : null
    const nextLat = body.lat !== undefined ? (typeof body.lat === "number" ? body.lat : null) : prevLat
    const nextLng = body.lng !== undefined ? (typeof body.lng === "number" ? body.lng : null) : prevLng
    const prevR = typeof existing.checkinRadiusM === "number" ? existing.checkinRadiusM : 150
    const nextR = body.checkinRadiusM !== undefined ? Number(body.checkinRadiusM) : prevR

    const basePreserve = { GSI1PK: `EVENT#${eventId}`, GSI1SK: `CLUB#${clubId}` }

    const nextItem = {
      ...basePreserve,

      PK: eventPK(clubId),
      SK: eventSK(nextStartAt, eventId),

      clubId,
      eventId,

      title: body.title ?? existing.title,
      startAt: nextStartAt,

      location: body.location !== undefined ? body.location : (existing.location ?? null),
      description: body.description !== undefined ? body.description : (existing.description ?? null),

      status: nextStatus,
      canceledAt: nextCanceledAt,

      createdByUserId: existing.createdByUserId,
      rsvpCount: existing.rsvpCount ?? 0,

      createdAt: existing.createdAt,
      updatedAt,
      lat: nextLat,
      lng: nextLng,
      checkinRadiusM: nextR
    }

    if (!moving) {
      await ddb.send(
        new UpdateCommand({
          TableName: process.env.EVENTS_TABLE!,
          Key: { PK: existing.PK, SK: existing.SK },
          UpdateExpression:
            "SET #ua = :ua, #t = :t, #loc = :loc, #desc = :desc, #st = :st, #ca = :ca, " +
            "#lat = :lat, #lng = :lng, #rad = :rad, " +
            "#g1pk = if_not_exists(#g1pk, :g1pk), #g1sk = if_not_exists(#g1sk, :g1sk)",
          ExpressionAttributeNames: {
            "#ua": "updatedAt",
            "#t": "title",
            "#loc": "location",
            "#desc": "description",
            "#st": "status",
            "#ca": "canceledAt",
            "#lat": "lat",
            "#lng": "lng",
            "#rad": "checkinRadiusM",
            "#g1pk": "GSI1PK",
            "#g1sk": "GSI1SK"
          },
          ExpressionAttributeValues: {
            ":ua": updatedAt,
            ":t": nextItem.title,
            ":loc": nextItem.location,
            ":desc": nextItem.description,
            ":st": nextItem.status,
            ":ca": nextItem.canceledAt,

            // NEW
            ":lat": nextItem.lat,
            ":lng": nextItem.lng,
            ":rad": nextItem.checkinRadiusM,

            ":g1pk": `EVENT#${eventId}`,
            ":g1sk": `CLUB#${clubId}`
          },
          ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK)"
        })
      )
    } else {
      await ddb.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: process.env.EVENTS_TABLE!,
                Item: nextItem,
                ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)"
              }
            },
            {
              Delete: {
                TableName: process.env.EVENTS_TABLE!,
                Key: { PK: existing.PK, SK: existing.SK },
                ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK)"
              }
            }
          ]
        })
      )
    }

    try {
      const memberIds = await listClubMemberUserIds(clubId)

      const actor = await getActorForUser(ddb, authed.userId, authed.email);
      const label = actorLabel(actor);
      
      const eventName = (body.title ?? existing.title ?? "an event") as string
      const summary = summarizeChanges(existing, body)

      const type =
        body.status === "canceled"
          ? "EVENT_CANCELED"
          : body.startAt !== undefined && body.startAt !== existing.startAt
          ? "EVENT_RESCHEDULED"
          : "EVENT_UPDATED"

      const title =
        type === "EVENT_CANCELED"
          ? "Event canceled"
          : type === "EVENT_RESCHEDULED"
          ? "Event rescheduled"
          : "Event updated"

      await notifyClubMembers({
        clubId,
        recipients: memberIds,
        actorUserId: authed.userId,
        actor,
        type,
        title,
        message: `${label} ${summary}: ${eventName}`,
        route: `/clubs/${clubId}/events/${eventId}`,
        entity: { kind: "event", id: eventId },
        metadata: { clubId, eventId, action: moving ? "moved" : "patched" }
      })
    } catch (err) {
      console.error("event notifications failed:", err)
    }

    return json(200, { ok: true, moved: moving, startAt: nextStartAt }, event)
  } catch (err) {
    console.error("patchEvent error:", err)
    return errorJson(500, "INTERNAL_ERROR", "Failed to patch event", event)
  }
}
