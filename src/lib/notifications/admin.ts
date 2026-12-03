export type AdminNotification = {
  key: string; kind: "application" | "withdrawal" | "instructor" | "payment";
  programId: string; studentId: string | null; requestId: string | null;
  title: string; classTitle: string; message: string; createdAt: string;
  needsAction: boolean; destination: string; unread: boolean;
};
export type AdminNotificationCursor = { createdAt: string; key: string };
export type AdminNotificationPage = { items: AdminNotification[]; hasMore: boolean; nextCursor: AdminNotificationCursor | null };
export type AdminNotificationCounts = { unreadCount: number; attentionCount: number; attentionUnreadCount: number; recentUnreadCount: number };

export function mergeAdminNotifications(existing: AdminNotification[], incoming: AdminNotification[]) {
  return [...new Map([...existing,...incoming].map(item=>[item.key,item])).values()];
}
