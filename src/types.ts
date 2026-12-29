export interface QuotaStatus {
  window_used?: number;
  window_limit?: number;
  window_hours?: number;
  window_reset_in_s?: number;
  daily_used: number;
  daily_limit: number;
  total_used: number;
  total_limit: number;
  max_concurrent: number;
}

export interface UserProfile {
  id: number;
  username: string;
  role: "admin" | "user";
  quota: QuotaStatus;
}

export interface LoraInfo {
  id: string;
  label_ru: string;
  min_weight: number;
  max_weight: number;
  default_weight: number;
  max_weight_on_turbo?: number | null;
  is_accelerator: boolean;
  allowed_modes: string[];
}

export interface ModelInfo {
  id: string;
  label: string;
  short_ru: string;
  supported_modes: string[];
  default_steps: number;
  default_cfg: number;
  loras: LoraInfo[];
}

export interface ResolutionOption {
  width: number;
  height: number;
  label: string;
}

export interface AspectRatioOption {
  id: string;
  label: string;
  width: number;
  height: number;
}

export interface QualityOption {
  id: "1k" | "2k" | "4k";
  label: string;
  desc: string;
}

export interface ModelsCatalog {
  resolutions: ResolutionOption[];
  aspect_ratios?: AspectRatioOption[];
  qualities?: QualityOption[];
  upscaler_available?: boolean;
  models: ModelInfo[];
}

export interface LoraSelection {
  id: string;
  weight: number;
}

export interface CompiledPlan {
  model_id: string;
  mode: string;
  prompt_en: string;
  negative_prompt: string;
  loras: LoraSelection[];
  width: number;
  height: number;
  steps: number;
  cfg_scale: number;
  strength: number;
  seed: number;
  sampling_method: string;
  scheduler: string;
  fast_cache: boolean;
  quality?: "1k" | "2k" | "4k";
  output_format?: "jpg" | "png";
  batch_count?: number;
  summary_ru: string;
}

export type JobState =
  | "queued"
  | "analyzing"
  | "awaiting_confirm"
  | "queued_sd"
  | "swapping_gpu"
  | "generating"
  | "ready"
  | "delivered_wiped"
  | "cancelled"
  | "failed";

export interface JobStatusEvent {
  job_id: string;
  state: JobState;
  stage: string;
  progress_pct: number;
  step_current?: number;
  step_total?: number;
  stage_detail?: string;
  speed_text?: string;
  eta_s?: number | null;
  queue_position: number;
  model_id: string;
  mode: string;
  elapsed_s: number;
  warning: string | null;
  error: string | null;
  size_bytes: number;
  out_sizes?: number[];
  out_mime?: string;
  output_format?: "jpg" | "png";
  batch_count?: number;
  plan: CompiledPlan | null;
}

export interface AdminQueueJob {
  job_id: string;
  username: string;
  model_id: string;
  mode: string;
  state: string;
  stage: string;
  progress_pct: number;
  elapsed_s: number;
}

export interface GpuStatus {
  total_mib: number;
  used_mib: number;
  free_mib: number;
  temp_c: number | null;
  engine_state: string;
  warning: string | null;
}

export interface InviteItem {
  code: string;
  max_uses: number;
  uses_count: number;
  default_window_limit?: number;
  default_daily_limit: number;
  default_total_limit: number;
  is_revoked: number;
  created_at: number;
}

export interface AdminUserItem {
  id: number;
  username: string;
  role: string;
  is_active: number;
  window_limit?: number;
  window_used?: number;
  window_hours?: number;
  window_reset_in_s?: number;
  daily_limit: number;
  total_limit: number;
  max_concurrent: number;
  daily_used: number;
  total_used: number;
  created_at: number;
}
