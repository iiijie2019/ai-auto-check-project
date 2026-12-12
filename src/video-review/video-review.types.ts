export type VideoFileStatus =
  | 'awaiting_file' | 'receiving_file' | 'queued' | 'running'
  | 'completed' | 'failed' | 'skipped' | 'unreviewed' | 'inventory_only';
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
  frames?: VideoFrameSample[];
}

export interface VideoFrameSample {
  path: string;
  second: number;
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
  clipKind?: 'fragment' | 'tail';
  conclusion?: VideoConclusion;
  issues: VideoIssue[];
  error?: string;
  uploadRetryable?: boolean;
  estimatedValidSeconds?: number;
  longestInvalidSeconds?: number;
  incompleteHandsSeconds?: number;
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
  phase: 'preparing' | 'running' | 'completed' | 'stopped';
  files: VideoFile[];
  chunks: VideoChunkInventory[];
  summary: {
    total: number;
    completed: number;
    reviewed: number;
    unreviewed: number;
    inventoryOnly: number;
    failed: number;
    skipped: number;
    pending: number;
    active: number;
    issues: number;
    estimatedDurationSeconds: number;
    estimatedValidSeconds: number;
  };
}
