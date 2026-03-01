export type FeedbackCategory = "bug" | "feature" | "general";
export type FeedbackStatus = "new" | "triaged" | "planned" | "closed";
export type FeedbackPriority = "low" | "med" | "high";

export type FeedbackItem = {
  feedbackId: string;
  userId: string;
  category: FeedbackCategory;
  message: string;
  route?: string;
  createdAt: string;

  status: FeedbackStatus;
  priority?: FeedbackPriority;
  adminNotes?: string;

  metadata?: any;

  // Dynamo keys may come back too (fine)
  PK?: string;
  SK?: string;
  GSI1PK?: string;
  GSI1SK?: string;
  GSI2PK?: string;
  GSI2SK?: string;
};

export type Paginated<T> = {
  ok: true;
  items: T[];
  nextCursor?: string | null;
};
