export type VideoFileStatus = 'awaiting_file' | 'queued' | 'running' | 'completed' | 'failed' | 'skipped';
export type VideoConclusion = 'clear' | 'review' | 'rerecord';

export interface VideoIssue {
  type: string;
  label: string;
  severity: 'info' | 'review' | 'critical';
  startSeconds?: number;
  endSeconds?: number;
  evidence: string;
  source: 'rule' | 'vision' | 'inventory';
}

export interface VideoAnalysis {
  durationSeconds: number;
  estimatedValidSeconds: number;
  longestInvalidSeconds: number;
  issues: VideoIssue[];
}

export interface VideoFile {
  id: string;
  path: string;
  name: string;
  size: number;
  status: VideoFileStatus;
  mode: 'standalone' | 'left' | 'inventory';
  auditedAt?: string;
  durationSeconds?: number;
  conclusion?: VideoConclusion;
  issues: VideoIssue[];
  error?: string;
  estimatedValidSeconds?: number;
  longestInvalidSeconds?: number;
  reviewCoverage?: 'local_rules' | 'vision' | 'vision_failed';
  reviewNote?: string;
}

export interface VideoBatchSnapshot {
  id: string;
  createdAt: string;
  finishedAt?: string;
  phase: 'preparing' | 'running' | 'completed';
  files: VideoFile[];
  summary: {
    total: number;
    completed: number;
    failed: number;
    skipped: number;
    pending: number;
    active: number;
    issues: number;
    estimatedDurationSeconds: number;
    estimatedValidSeconds: number;
  };
}
