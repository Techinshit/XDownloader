export type BroadcastJobStatus =
  | "queued"
  | "probing"
  | "downloading"
  | "converting"
  | "done"
  | "error"
  | "canceled";

export type BroadcastJob = {
  id: string;
  broadcastId: string;
  url: string;
  status: BroadcastJobStatus;
  title: string;
  uploader: string;
  thumbnail: string;
  durationSec: number | null;
  isLive: boolean;
  /** True when the user asked for WEBM at enqueue time. */
  webm: boolean;
  /** 0–100, or null when indeterminate/unavailable. */
  progress: number | null;
  downloadedBytes: number;
  totalBytes: number | null;
  speedBps: number | null;
  etaSec: number | null;
  fileSize: number | null;
  /** Actual output kind after conversion/fallback. */
  outputKind: "webm" | "mp4" | null;
  outputName: string | null;
  note: string | null;
  error: string | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
};

export const BROADCAST_ACTIVE_STATUSES: BroadcastJobStatus[] = [
  "queued",
  "probing",
  "downloading",
  "converting",
];
