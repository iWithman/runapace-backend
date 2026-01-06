import { GetCommand, PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { requireAuth } from "../../middleware/requireAuth";
import { json, errorJson } from "../../middleware/http";
import { nowISO } from "../../utils/now";
import { userPK } from "../../db/keys";

const nextBibId = async (): Promise<number> => {
  const res = await ddb.send(
    new UpdateCommand({
      TableName: process.env.COUNTERS_TABLE!,
      Key: { PK: "COUNTER#USER_BIB" },
      UpdateExpression: "ADD #v :inc",
      ExpressionAttributeNames: { "#v": "value" },
      ExpressionAttributeValues: { ":inc": 1 },
      ReturnValues: "UPDATED_NEW"
    })
  );

  const bibId = (res.Attributes as any)?.value;
  if (typeof bibId !== "number") throw new Error("Failed to allocate bibId");
  return bibId;
};

const toUserDto = (item: any, claimsEmail?: string, claimsPhone?: string) => {
  const showEmail = item.showEmail === true;
  const showPhoneNumber = item.showPhoneNumber === true;

  const email = claimsEmail ?? item.emailCached ?? null;
  const phoneNumber = claimsPhone ?? item.phoneNumberCached ?? null;

  return {
    userId: item.userId,
    bibId: item.bibId,
    displayName: item.displayName ?? null,
    avatarKey: item.avatarKey ?? null,
    about: item.about ?? null,
    pace: item.pace ?? null,
    runTypes: item.runTypes ?? [],
    availability: item.availability ?? [],
    homeCity: item.homeCity ?? null,
    showEmail,
    showPhoneNumber,
    email: showEmail ? email : null,
    phoneNumber: showPhoneNumber ? phoneNumber : null,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    lastLoginAt: item.lastLoginAt ?? null
  };
};

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const { userId, email, phoneNumber } = authed;
    const now = nowISO();
    const emailLower = email ? email.toLowerCase() : null;

    const existing = await ddb.send(
      new GetCommand({
        TableName: process.env.USERS_TABLE!,
        Key: { PK: userPK(userId) }
      })
    );

    if (existing.Item) {
      const user = existing.Item as any;

      ddb.send(
        new UpdateCommand({
          TableName: process.env.USERS_TABLE!,
          Key: { PK: userPK(userId) },
          UpdateExpression: `
            SET
              #lla = :t,
              #ua = :t,
              #ec = :e,
              #pc = :p,
              #g1pk = :g1pk,
              #g1sk = :g1sk
          `,
          ExpressionAttributeNames: {
            "#lla": "lastLoginAt",
            "#ua": "updatedAt",
            "#ec": "emailCached",
            "#pc": "phoneNumberCached",
            "#g1pk": "GSI1PK",
            "#g1sk": "GSI1SK"
          },
          ExpressionAttributeValues: {
            ":t": now,
            ":e": emailLower,
            ":p": phoneNumber ?? null,
            ":g1pk": emailLower ? `EMAIL#${emailLower}` : null,
            ":g1sk": `USER#${userId}`
          }
        })
      ).catch(() => {});

      return json(200, { user: toUserDto(user, email, phoneNumber) }, event);
    }

    const bibId = await nextBibId();

    const newUser = {
      PK: userPK(userId),
      userId,
      bibId,

      displayName: null,
      avatarKey: null,
      about: null,
      pace: null,
      runTypes: [],
      availability: [],
      homeCity: null,

      showEmail: false,
      showPhoneNumber: false,

      emailCached: emailLower,
      phoneNumberCached: phoneNumber ?? null,

      GSI1PK: emailLower ? `EMAIL#${emailLower}` : null,
      GSI1SK: `USER#${userId}`,

      status: "active",
      createdAt: now,
      updatedAt: now,
      lastLoginAt: now
    };

    await ddb.send(
      new PutCommand({
        TableName: process.env.USERS_TABLE!,
        Item: newUser,
        ConditionExpression: "attribute_not_exists(PK)"
      })
    );

    return json(200, { user: toUserDto(newUser, email, phoneNumber), created: true }, event);
  } catch (err) {
    console.error("getMe failed:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to load profile", event);
  }
};
