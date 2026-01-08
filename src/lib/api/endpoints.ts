import type { FeedbackCategory, FeedbackItem, Paginated } from "./types";
import { request } from "./request"; // <- your existing wrapper

export function createFeedback(input: {
  category: FeedbackCategory;
  message: string;
  route?: string;
  metadata?: any;
}) {
  return request<{ ok: true; feedbackId: string }>("/feedback", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function listMyFeedback(params?: { cursor?: string | null; limit?: number }) {
  const qs = new URLSearchParams();
  if (params?.cursor) qs.set("cursor", params.cursor);
  if (params?.limit) qs.set("limit", String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return request<Paginated<FeedbackItem>>(`/feedback/mine${suffix}`);
}

// Admin
export function adminListFeedback(params?: { status?: string; cursor?: string | null; limit?: number }) {
  const qs = new URLSearchParams();
  if (params?.status) qs.set("status", params.status);
  if (params?.cursor) qs.set("cursor", params.cursor);
  if (params?.limit) qs.set("limit", String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return request<Paginated<FeedbackItem>>(`/admin/feedback${suffix}`);
}

export function adminGetFeedback(feedbackId: string) {
  return request<{ ok: true; item: FeedbackItem }>(`/admin/feedback/${feedbackId}`);
}

export function adminPatchFeedback(feedbackId: string, patch: { status?: string; priority?: string; adminNotes?: string }) {
  return request<{ ok: true }>(`/admin/feedback/${feedbackId}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}
