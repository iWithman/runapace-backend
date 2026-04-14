export function getMembershipJoinedAt(member: any): string {
  return (
    member?.chatJoinedAt ||
    member?.joinedAt ||
    member?.createdAt ||
    member?.acceptedAt ||
    "1970-01-01T00:00:00.000Z"
  );
}