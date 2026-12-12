export type VideoFileStatus = 'awaiting_file' | 'receiving_file' | 'queued' | 'running' | 'completed' | 'failed' | 'skipped';
export type VideoConclusion = 'clear' | 'review' | 'rerecord';
export type VideoCamera = 'vst_left' | 'vst_right' | 'cv_upper' | 'cv_lower';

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
  camera: VideoCamera;
  size: number;
  status: VideoFileStatus;
  mode: 'left' | 'camera';
  auditedAt?: string;
  durationSeconds?: number;
  conclusion?: VideoConclusion;
  issues: VideoIssue[];
  error?: string;
  uploadRetryable?: boolean;
  estimatedValidSeconds?: number;
  longestInvalidSeconds?: number;
  reviewCoverage?: 'local_rules' | 'vision' | 'vision_failed';
  reviewNote?: string;
}

export interface VideoChunkInventory {
  path: string;
  videoCount: number;
  missingCameras: VideoCamera[];
}

export interface VideoBatchSnapshot {
  id: string;
  revision: number;
  createdAt: string;
  finishedAt?: string;
  phase: 'preparing' | 'running' | 'completed';
  files: VideoFile[];
  chunks: VideoChunkInventory[];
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
