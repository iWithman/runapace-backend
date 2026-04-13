export const userPK = (userId: string) => `USER#${userId}`;

export const clubPK = (clubId: string) => `CLUB#${clubId}`;

export const clubMembersPK = (clubId: string) => `CLUB#${clubId}`;
export const clubMembersSK = (userId: string) => `USER#${userId}`;
export const clubMembersGsiPK = (userId: string) => `USER#${userId}`;
export const clubMembersGsiSK = (clubId: string) => `CLUB#${clubId}`;

export const invitePK = (clubId: string) => `CLUB#${clubId}`;
export const inviteSK = (inviteId: string) => `INVITE#${inviteId}`;
export const inviteEmailGsiPK = (emailLower: string) => `EMAIL#${emailLower}`;
export const inviteEmailGsiSK = (createdAt: string) => `CREATED#${createdAt}`;
export const inviteEmailSK = (emailLower: string) => `EMAIL#${emailLower}`;


export const postPK = (clubId: string) => `CLUB#${clubId}`;
export const postSK = (createdAt: string, postId: string) => `POST#${createdAt}#${postId}`;
export const postLookupGsiPK = (postId: string) => `POST#${postId}`;
export const postLookupGsiSK = (clubId: string, createdAt: string) => `CLUB#${clubId}#CREATED#${createdAt}`;

export const postLikesPK = (postId: string) => `POST#${postId}`;
export const postLikesSK = (userId: string) => `USER#${userId}`;

export const commentPK = (postId: string) => `POST#${postId}`;
export const commentSK = (createdAt: string, commentId: string) => `COMMENT#${createdAt}#${commentId}`;

export const eventPK = (clubId: string) => `CLUB#${clubId}`;
export const eventSK = (startAt: string, eventId: string) => `EVENT#${startAt}#${eventId}`;

export const rsvpPK = (eventId: string) => `EVENT#${eventId}`;
export const rsvpSK = (userId: string) => `USER#${userId}`;
export const rsvpGsiPK = (userId: string) => `USER#${userId}`;
export const rsvpGsiSK = (startAt: string, eventId: string) => `START#${startAt}#EVENT#${eventId}`;

const PAD_WIDTH = 11;

export const padEpoch = (epochSeconds: number) => String(epochSeconds).padStart(PAD_WIDTH, "0");

export const rsvpGsi2PK = (userId: string) => rsvpGsiPK(userId);

export const rsvpGsi2SK = (startsAtEpochSeconds: number, eventId: string) =>
  `TS#${padEpoch(startsAtEpochSeconds)}#EVENT#${eventId}`;

export const rsvpGsi2SkFromEpoch = (epochSeconds: number) => `TS#${padEpoch(epochSeconds)}`;

export const savedPK = (userId: string) => `USER#${userId}`;
export const savedPointerSK = (clubId: string) => `CLUB#${clubId}`;
export const savedListSK = (savedAtISO: string, clubId: string) =>
  `SAVED#${savedAtISO}#CLUB#${clubId}`;


export const clubAnalyticsPK = (clubId: string) => `CLUB#${clubId}`;
export const clubAnalyticsSK = (day: string) => `DAY#${day}`; // day = YYYY-MM-DD

export const clubUserActivityPK = (clubId: string) => `CLUB#${clubId}`;
export const clubUserActivitySK = (userId: string) => `USER#${userId}`;
export const clubUserActivityGsiPK = (clubId: string) => `CLUB#${clubId}`;
export const clubUserActivityGsiSK = (iso: string, userId: string) =>
  `LASTACTIVE#${iso}#USER#${userId}`;

export const attendancePK = (eventId: string) => `EVENT#${eventId}`;
export const attendanceSK = (userId: string) => `USER#${userId}`;

export const checkinPK = (eventId: string) => `EVENT#${eventId}`;
export const checkinSK = (userId: string) => `USER#${userId}`;
export const checkinGsiPK = (userId: string) => `USER#${userId}`;
export const checkinGsiSK = (checkedInAt: string, eventId: string) => `TS#${checkedInAt}#EVENT#${eventId}`;

export const clubBillingPK = (clubId: string) => `CLUB#${clubId}`;
export const clubBillingSK = () => `BILLING#SUBSCRIPTION`;

export const billingStoreGsiPK = (store: "apple" | "google", id: string) =>
  `STORE#${store}#${id}`;
export const billingStoreGsiSK = (clubId: string) => `CLUB#${clubId}`;

export const pushPk = (userId: string) => `USER#${userId}`;
export const pushSk = (token: string) => `TOKEN#${token}`;

export const notifPk = (userId: string) => `USER#${userId}`;
export const notifSk = (createdAt: string, notificationId: string) =>
  `NOTIF#${createdAt}#${notificationId}`;

export const notifUnreadGsi1Pk = (userId: string) => `UNREAD#${userId}`;
export const notifUnreadGsi1Sk = (createdAt: string, notificationId: string) =>
  `UNREAD#${createdAt}#${notificationId}`;

export const userInvitesPK = (userId: string) => `USER#${userId}`; // if invites stored under USER
export const userRsvpPK = (userId: string) => `USER#${userId}`; // same
export const clubFeedPK = (clubId: string) => `FEED#CLUB#${clubId}`;

export const feedActSK = (createdAtISO: string, kind: string, id: string) =>
  `ACT#${createdAtISO}#${kind.toUpperCase()}#${id}`;

export const feedPostActSK = (postCreatedAtISO: string, postId: string) =>
  feedActSK(postCreatedAtISO, "POST", postId);

export const feedEventActSK = (createdAtISO: string, eventId: string) =>
  feedActSK(createdAtISO, "EVENT", eventId);


export const clubChatPK = (clubId: string) => `CLUB#${clubId}`;
export const clubChatMessageSK = (createdAt: string, messageId: string) =>
  `MSG#${createdAt}#${messageId}`;

export const chatConnPK = (clubId: string) => `CLUB#${clubId}`;
export const chatConnSK = (connectionId: string) => `CONN#${connectionId}`;
export const chatConnGsi1PK = (connectionId: string) => `CONN#${connectionId}`;
export const chatConnGsi1SK = (clubId: string) => `CLUB#${clubId}`;