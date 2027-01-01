export type CorrectLetter = "A" | "B" | "C" | "D";

export type PlatformType = "FACEBOOK" | "INSTAGRAM";

export interface ReelRecord {
  mediaId: string;
  igMediaId?: string;
  igPermalink?: string;
  igViews?: number | null;
  igMatchedScore?: number;
  igUpdatedAt?: string;
  title: string;
  correctOption: CorrectLetter;
  correctReplies: string[];
  wrongReplies: string[];
  correctKeywords: string[];
  wrongKeywords: string[];
  active: boolean;
  manuallyPaused?: boolean;
  pauseReason?: string;
  views: number | null;
  updatedAt: string;
  source?: "SEED" | "IMPORT" | "FACEBOOK_SYNC" | "MANUAL";
}

export type CommentVerdict =
  | "PENDING"
  | "CORRECT (AI)"
  | "CORRECT (SHEET)"
  | "WRONG (AI)"
  | "WRONG (SHEET)"
  | "IGNORED"
  | "ALREADY_REPLIED"
  | "SKIPPED_ADMIN"
  | "INACTIVE_REEL"
  | "REPLY_ERROR";

export interface ProcessedCommentRecord {
  commentId: string;
  mediaId: string;
  platform?: PlatformType;
  userName: string;
  userComment: string;
  verdict: string;
  timestamp: string;
  replyText?: string;
}

export interface RunLogEntry {
  timestamp: string;
  level: "info" | "warn" | "error";
  phase: "INIT" | "SYNC" | "DELTA_PROBE" | "SCRAPE" | "REPLY" | "VIEWS" | "CLEANUP" | "DONE";
  message: string;
}

export interface AutomationRunRecord {
  id: string;
  platform?: PlatformType;
  trigger: "SCHEDULED" | "MANUAL" | "VIEWS_SYNC";
  mode: "LIVE" | "DRY_RUN";
  status: "RUNNING" | "COMPLETED" | "PARTIAL" | "FAILED";
  startedAt: string;
  finishedAt: string | null;
  durationMs: number;
  liveReels: number;
  probedCount: number;
  changedCount: number;
  newlyQueued: number;
  answeredAndLiked: number;
  ignoredCount: number;
  viewsUpdated: number;
  throttled: boolean;
  geminiExhausted: boolean;
  errorMessage: string | null;
  logs: RunLogEntry[];
}

export interface AutomationSettings {
  intervalMinutes: number;
  autoRunEnabled: boolean;
  igAutoRunEnabled: boolean;
  igIntervalMinutes: number;
  igOffsetMinutes: number;
  viewsSyncIntervalMinutes: number;
  onlyFirstRowPerMedia: boolean;
  deltaProbeBatchSize: number;
  maxDeltaProbePerCycle: number; // 0 = probe ALL Reels (no cap)
  alwaysProbeNewest: number;
  replyChunkSize: number;
  requestDelayMs: number;
  executionTimeGuardMinutes: number;
  dualFilterEnabled: boolean;
  graphApiVersion: string;
  geminiModels: string[];
}

export interface EnvStatus {
  hasGeminiKey: boolean;
  hasFacebookToken: boolean;
  hasPageId: boolean;
  pageIdPreview: string;
  hasInstagramToken: boolean;
  hasInstagramAccount: boolean;
  igAccountIdPreview: string;
  igUsername: string;
  igMode: "LIVE" | "DRY_RUN";
  graphApiVersion: string;
  mode: "LIVE" | "DRY_RUN";
}

export interface SchedulerState {
  isRunning: boolean;
  currentRunId: string | null;
  currentPhase: string | null;
  currentPlatform: PlatformType | null;
  autoRunEnabled: boolean;
  intervalMinutes: number;
  lastRunAt: string | null;
  lastRunFinishedAt: string | null;
  nextRunAt: string | null;
  igAutoRunEnabled: boolean;
  igIntervalMinutes: number;
  igOffsetMinutes: number;
  igLastRunAt: string | null;
  igLastRunFinishedAt: string | null;
  igNextRunAt: string | null;
  lastViewsSyncAt: string | null;
  lastCleanupAt: string | null;
  olderReelsScanCursor: number;
  igOlderReelsScanCursor: number;
  igInitialSyncCompleted?: boolean;
}

export interface DashboardSummary {
  totalReels: number;
  liveReels: number;
  activeReels: number;
  placeholderReels: number;
  igLinkedReels: number;
  igActiveReels: number;
  totalViews: number;
  totalCommentsLogged: number;
  fbCommentsCount: number;
  igCommentsCount: number;
  pendingCount: number;
  repliedCount: number;
  correctCount: number;
  wrongCount: number;
  ignoredCount: number;
  errorCount: number;
  deltaFingerprintsCount: number;
  scheduler: SchedulerState;
  settings: AutomationSettings;
  env: EnvStatus;
  latestRun: AutomationRunRecord | null;
  latestIgRun: AutomationRunRecord | null;
}
