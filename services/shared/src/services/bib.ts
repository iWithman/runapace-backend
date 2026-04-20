export function formatBibSortKey(bibId: number, userId: string) {
  return `BIB#${String(bibId).padStart(6, "0")}#USER#${userId}`;
}