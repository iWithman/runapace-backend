// src/chat/getMembershipJoinedAt.ts

export function getMembershipJoinedAt(member: any): string {
  return (
    member?.joinedAt ||
    member?.createdAt ||
    member?.acceptedAt ||
    member?.updatedAt ||
    "1970-01-01T00:00:00.000Z"
  );
}