import { GetCommand, PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { requireAuth } from "../../middleware/requireAuth";
import { json, errorJson } from "../../middleware/http";
import { nowISO } from "../../utils/now";
import { userPK } from "../../db/keys";
import { requireActiveUser } from "../../middleware/requireActiveUser";

const lower = (s?: string | null) => (s || "").trim().toLowerCase();
const digitsOnly = (s?: string | null) => (s || "").replace(/[^\d]/g, "").trim();
const bibPad6 = (bibId: number | null | undefined) => {
  if (typeof bibId !== "number") return null;
  return String(bibId).padStart(6, "0"); // 000123
};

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

function buildGlobalSearchFields(params: {
  userId: string;
  bibId: number;
  displayName?: string | null;
  homeCity?: string | null;
}) {
  const displayNameLower = lower(params.displayName);
  const homeCityLower = lower(params.homeCity);
  const bibPadded = bibPad6(params.bibId);

  // Keep these robust even when name/city isn't set yet.
  const safeName = displayNameLower || "unknown";
  const safeCity = homeCityLower || "unknown";
  const safeBib = bibPadded || "000000";

  return {
    displayNameLower: displayNameLower || null,
    homeCityLower: homeCityLower || null,

    // Name search
    GSI2PK: "MEMBERS",
    GSI2SK: `NAME#${safeName}#USER#${params.userId}`,

    // City + name search
    GSI3PK: `MEMBERS#CITY#${safeCity}`,
    GSI3SK: `NAME#${safeName}#USER#${params.userId}`,

    // Bib search
    GSI4PK: "MEMBERS",
    GSI4SK: `BIB#${safeBib}#USER#${params.userId}`
  };
}

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
  if ((active as any).statusCode) return active;

    const { userId, email, phoneNumber, cognitoUsername } = authed;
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

      // Build global search fields using what we have on the user record
      const bibId = typeof user.bibId === "number" ? user.bibId : null;

      // If somehow missing bibId (older data), allocate one (rare, but safe)
      let ensuredBibId = bibId;
      if (ensuredBibId == null) {
        ensuredBibId = await nextBibId();
      }

      const global = buildGlobalSearchFields({
        userId,
        bibId: ensuredBibId,
        displayName: user.displayName ?? null,
        homeCity: user.homeCity ?? null
      });

      // Best-effort update:
      // - last login
      // - cached contact
      // - email GSI (GSI1)
      // - global search GSIs (GSI2/3/4)
      // - store displayNameLower/homeCityLower for convenience (optional)
      ddb
        .send(
          new UpdateCommand({
            TableName: process.env.USERS_TABLE!,
            Key: { PK: userPK(userId) },
            UpdateExpression: `
              SET
                #lla = :t,
                #ua = :t,
                #ec = :e,
                #pc = :p,
                #cun = :cun,
                #g1pk = :g1pk,
                #g1sk = :g1sk,

                #g2pk = :g2pk,
                #g2sk = :g2sk,
                #g3pk = :g3pk,
                #g3sk = :g3sk,
                #g4pk = :g4pk,
                #g4sk = :g4sk,

                #dnl = :dnl,
                #hcl = :hcl
            `,
            ExpressionAttributeNames: {
              "#lla": "lastLoginAt",
              "#ua": "updatedAt",
              "#ec": "emailCached",
              "#pc": "phoneNumberCached",
              "#cun": "cognitoUsername",
              "#g1pk": "GSI1PK",
              "#g1sk": "GSI1SK",

              "#g2pk": "GSI2PK",
              "#g2sk": "GSI2SK",
              "#g3pk": "GSI3PK",
              "#g3sk": "GSI3SK",
              "#g4pk": "GSI4PK",
              "#g4sk": "GSI4SK",

              "#dnl": "displayNameLower",
              "#hcl": "homeCityLower",
            },
            ExpressionAttributeValues: {
              ":t": now,
              ":e": emailLower,
              ":p": phoneNumber ?? null,
              ":cun": cognitoUsername,
              ":g1pk": emailLower ? `EMAIL#${emailLower}` : null,
              ":g1sk": `USER#${userId}`,

              ":g2pk": global.GSI2PK,
              ":g2sk": global.GSI2SK,
              ":g3pk": global.GSI3PK,
              ":g3sk": global.GSI3SK,
              ":g4pk": global.GSI4PK,
              ":g4sk": global.GSI4SK,

              ":dnl": global.displayNameLower,
              ":hcl": global.homeCityLower
            },
            ConditionExpression: "attribute_exists(PK)"
          })
        )
        .catch(() => {});

      // Return existing user (even if update fails)
      return json(200, { user: toUserDto(user, email, phoneNumber) }, event);
    }

    // --- create new user
    const bibId = await nextBibId();
    const global = buildGlobalSearchFields({
      userId,
      bibId,
      displayName: null,
      homeCity: null
    });

    const newUser = {
      PK: userPK(userId),
      userId,
      cognitoUsername,
      bibId,

      displayName: null,
      displayNameLower: global.displayNameLower,

      avatarKey: null,
      about: null,
      pace: null,
      runTypes: [],
      availability: [],
      homeCity: null,
      homeCityLower: global.homeCityLower,

      showEmail: false,
      showPhoneNumber: false,

      emailCached: emailLower,
      phoneNumberCached: phoneNumber ?? null,

      // Existing email lookup index (GSI1)
      GSI1PK: emailLower ? `EMAIL#${emailLower}` : null,
      GSI1SK: `USER#${userId}`,

      // Global search indexes
      GSI2PK: global.GSI2PK,
      GSI2SK: global.GSI2SK,
      GSI3PK: global.GSI3PK,
      GSI3SK: global.GSI3SK,
      GSI4PK: global.GSI4PK,
      GSI4SK: global.GSI4SK,

      profileVisibility: "public",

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
