export type AdminNotification = {
  key: string; kind: "application" | "withdrawal" | "instructor" | "payment" | "schedule";
  programId: string; studentId: string | null; requestId: string | null;
  title: string; classTitle: string; message: string; createdAt: string;
  needsAction: boolean; destination: string; unread: boolean;
};
export type AdminNotificationCursor = { createdAt: string; key: string };
export type AdminNotificationPage = { items: AdminNotification[]; hasMore: boolean; nextCursor: AdminNotificationCursor | null };
export type AdminNotificationCounts = { unreadCount: number; attentionCount: number; attentionUnreadCount: number; recentUnreadCount: number };

export function adminNotificationDestination(item: AdminNotification) {
  const eventId = item.kind === "payment" ? item.key.match(/^admin:finance:([0-9a-f-]{36})$/i)?.[1] : null;
  return eventId && item.studentId ? `${item.destination}${item.destination.includes("?") ? "&" : "?"}financeEventId=${encodeURIComponent(eventId)}` : item.destination;
}

export function mergeAdminNotifications(existing: AdminNotification[], incoming: AdminNotification[]) {
  return [...new Map([...existing,...incoming].map(item=>[item.key,item])).values()];
}
