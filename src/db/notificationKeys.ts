export const notifPk = (userId: string) => `USER#${userId}`;

export const notifSk = (createdAt: string, notificationId: string) =>
  `NOTIF#${createdAt}#${notificationId}`;

export const notifUnreadGsi1Pk = (userId: string) => `USER#${userId}`;

export const notifUnreadGsi1Sk = (createdAt: string, notificationId: string) =>
  `UNREAD#${createdAt}#${notificationId}`;
