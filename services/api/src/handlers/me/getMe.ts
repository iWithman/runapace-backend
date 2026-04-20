import { GetCommand, PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@runapace/shared/db/dynamo";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { json, errorJson } from "@runapace/shared/middleware/http";
import { nowISO } from "@runapace/shared/utils/now";
import { userPK } from "@runapace/shared/db/keys";
import { restorePendingDeleteUser } from "@runapace/shared/services/accountRestoreService";
import { signPublicMediaUrl } from "@runapace/shared/services/publicMediaService";
import { nextBibId } from "@runapace/shared/lib/bibCounter";

const lower = (s?: string | null) => (s || "").trim().toLowerCase();

const bibPad6 = (bibId: number | null | undefined) => {
  if (typeof bibId !== "number") return null;
  return String(bibId).padStart(6, "0");
};

const formatBibSortKey = (bibId: number, userId: string) =>
  `BIB#${String(bibId).padStart(6, "0")}#USER#${userId}`;

const toUserDto = (
  item: any,
  claimsEmail?: string,
  claimsPhone?: string,
  avatarUrl?: string | null
) => {
  const showEmail = item.showEmail === true;
  const showPhoneNumber = item.showPhoneNumber === true;

  const email = claimsEmail ?? item.emailCached ?? null;
  const phoneNumber = claimsPhone ?? item.phoneNumberCached ?? null;

  return {
    userId: item.userId,
    bibId: item.bibId,
    displayName: item.displayName ?? null,
    avatarKey: item.avatarKey ?? null,
    avatarUrl: avatarUrl ?? null,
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

  const safeName = displayNameLower || "unknown";
  const safeCity = homeCityLower || "unknown";
  const safeBib = bibPadded || "000000";

  return {
    displayNameLower: displayNameLower || null,
    homeCityLower: homeCityLower || null,

    GSI2PK: "MEMBERS",
    GSI2SK: `NAME#${safeName}#USER#${params.userId}`,

    GSI3PK: `MEMBERS#CITY#${safeCity}`,
    GSI3SK: `NAME#${safeName}#USER#${params.userId}`,

    GSI4PK: "MEMBERS",
    GSI4SK: `BIB#${safeBib}#USER#${params.userId}`
  };
}

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const { userId, email, phoneNumber, cognitoUsername } = authed;
    const now = nowISO();
    const emailLower = email ? email.toLowerCase() : null;
    const bucket = process.env.UPLOAD_BUCKET;

    if (!bucket) {
      return errorJson(500, "CONFIG_ERROR", "Missing UPLOAD_BUCKET", event);
    }

    const existing = await ddb.send(
      new GetCommand({
        TableName: process.env.USERS_TABLE!,
        Key: { PK: userPK(userId) },
        ConsistentRead: true
      })
    );

    if (existing.Item) {
      let user = existing.Item as any;
      const status = String(user.status ?? "active");
      const deleteStatus = String(user.deleteStatus ?? "");
      const purgeAt = user.purgeAt ? String(user.purgeAt) : undefined;

      const isPendingDelete =
        status === "pending_delete" || deleteStatus === "pending_delete";

      if (isPendingDelete) {
        if (!purgeAt || purgeAt <= now) {
          return errorJson(
            403,
            "ACCOUNT_DELETED",
            "Account can no longer be restored.",
            event
          );
        }

        const restored = await restorePendingDeleteUser({
          userId,
          now
        });

        if (!restored.restored && restored.reason === "expired") {
          return errorJson(
            403,
            "ACCOUNT_DELETED",
            "Account can no longer be restored.",
            event
          );
        }

        user = {
          ...user,
          status: "active",
          profileVisibility: "public",
          updatedAt: now
        };
        delete user.deletedAt;
        delete user.deleteStatus;
        delete user.purgeAt;
      } else if (status !== "active") {
        return errorJson(403, "FORBIDDEN", "Account disabled", event);
      }

      let ensuredBibId =
        typeof user.bibId === "number" && user.bibId > 0 ? user.bibId : null;

      let ensuredGsi4Pk =
        typeof user.GSI4PK === "string" && user.GSI4PK ? user.GSI4PK : null;

      let ensuredGsi4Sk =
        typeof user.GSI4SK === "string" && user.GSI4SK ? user.GSI4SK : null;

      if (ensuredBibId == null) {
        ensuredBibId = await nextBibId();
      }

      if (!ensuredGsi4Pk) {
        ensuredGsi4Pk = "MEMBERS";
      }

      if (!ensuredGsi4Sk) {
        ensuredGsi4Sk = formatBibSortKey(ensuredBibId, userId);
      }

      const global = buildGlobalSearchFields({
        userId,
        bibId: ensuredBibId,
        displayName: user.displayName ?? null,
        homeCity: user.homeCity ?? null
      });

      await ddb.send(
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
              #dnl = :dnl,
              #hcl = :hcl,
              #status = :active,
              #bibId = if_not_exists(#bibId, :bibId),
              #g4pk = if_not_exists(#g4pk, :g4pk),
              #g4sk = if_not_exists(#g4sk, :g4sk)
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
            "#status": "status",
            "#bibId": "bibId"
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
            ":g4pk": ensuredGsi4Pk,
            ":g4sk": ensuredGsi4Sk,
            ":dnl": global.displayNameLower,
            ":hcl": global.homeCityLower,
            ":active": "active",
            ":bibId": ensuredBibId
          },
          ConditionExpression: "attribute_exists(PK)"
        })
      );

      const finalUser = {
        ...user,
        userId,
        bibId: ensuredBibId,
        GSI4PK: ensuredGsi4Pk,
        GSI4SK: ensuredGsi4Sk,
        emailCached: emailLower,
        phoneNumberCached: phoneNumber ?? null,
        cognitoUsername,
        lastLoginAt: now,
        updatedAt: now,
        status: "active",
        displayNameLower: global.displayNameLower,
        homeCityLower: global.homeCityLower,
        GSI2PK: global.GSI2PK,
        GSI2SK: global.GSI2SK,
        GSI3PK: global.GSI3PK,
        GSI3SK: global.GSI3SK,
        GSI1PK: emailLower ? `EMAIL#${emailLower}` : null,
        GSI1SK: `USER#${userId}`
      };

      const avatarUrl = await signPublicMediaUrl(bucket, finalUser.avatarKey);

      return json(
        200,
        { user: toUserDto(finalUser, email, phoneNumber, avatarUrl) },
        event
      );
    }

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

      GSI1PK: emailLower ? `EMAIL#${emailLower}` : null,
      GSI1SK: `USER#${userId}`,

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

    const avatarUrl = await signPublicMediaUrl(bucket, newUser.avatarKey);

    return json(
      200,
      { user: toUserDto(newUser, email, phoneNumber, avatarUrl), created: true },
      event
    );
  } catch (err) {
    console.error("getMe failed:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to load profile", event);
  }
};