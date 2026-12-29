import { useCallback, useEffect, useRef, useState } from "react";
import {
  Brush,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Images,
  ImagePlus,
  LogOut,
  Maximize2,
  RefreshCw,
  Shield,
  Sparkles,
  Wand2,
  X,
  ZoomIn,
} from "lucide-react";
import {
  ApiError,
  cancelOwnJob,
  confirmJobDraft,
  createJob,
  createUpscaleJob,
  downloadJobResultWithProgress,
  downloadJobResultsBatch,
  getActiveJob,
  getModelsCatalog,
  logout,
  streamJobEvents,
  type DownloadProgressInfo,
} from "../api/client";
import type { CompiledPlan, JobStatusEvent, ModelsCatalog, UserProfile } from "../types";
import {
  clearGallery,
  deleteGalleryItem,
  listGalleryItems,
  saveGalleryItem,
  type GalleryItem,
} from "../utils/galleryDb";
import { Composer, type ComposerAttachmentState } from "./Composer";
import { GalleryModal } from "./GalleryModal";

interface Props {
  user: UserProfile;
  onUserChange: (next: UserProfile | null) => void;
  renderAdminPanel?: (onClose: () => void) => React.ReactNode;
  renderMaskEditor?: (opts: {
    imageFile: File;
    initialMask: File | null;
    onApply: (mask: File) => void;
    onClose: () => void;
  }) => React.ReactNode;
}

const STAGE_LABELS: Record<string, string> = {
  queued: "В очереди...",
  analyzing: "Qwen4 собирает промпт...",
  awaiting_confirm: "Проверьте промпт перед стартом",
  queued_sd: "В очереди на генерацию...",
  swapping_gpu: "Освобождаем видеокарту...",
  loading_model: "Загружаем веса модели...",
  diffusion: "Рисуем изображение...",
  vae_decode: "Декодируем финальный кадр (VAE)...",
  upscaling: "Апскейлим изображение (UltraSharp)...",
  ready: "Загружаем на устройство...",
};

const PROGRESS_PHASES = [
  { id: "analyze", label: "Анализ" },
  { id: "gpu", label: "GPU" },
  { id: "render", label: "Генерация" },
  { id: "download", label: "Загрузка" },
] as const;

function resolvePhaseIndex(job: JobStatusEvent, downloadPct: number | null): number {
  if (downloadPct !== null || job.state === "ready") return 3;
  if (
    job.state === "generating" ||
    job.stage === "loading_model" ||
    job.stage === "diffusion" ||
    job.stage === "vae_decode" ||
    job.stage === "upscaling"
  ) {
    return 2;
  }
  if (job.state === "swapping_gpu" || job.state === "queued_sd") return 1;
  return 0;
}

function formatSeconds(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s}с`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}м ${rem}с`;
}

function formatBytesKb(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
}

function computeUserSmoothPct(job: JobStatusEvent | null, downloadPct: number | null): number {
  if (!job) return 0;
  if (downloadPct !== null) {
    return Math.min(100, 95 + Math.round((downloadPct / 100) * 5));
  }
  if (job.state === "ready") return 95;
  if (job.state === "queued") return 2;
  if (job.state === "analyzing") return Math.max(4, Math.min(10, job.progress_pct || 5));
  if (job.state === "queued_sd" || job.state === "swapping_gpu") return 12;
  // раскладываем прогресс диффузии в 12..94%, чтобы полоска пользователя шла ровно вперёд
  const raw = Math.max(0, Math.min(100, job.progress_pct || 0));
  return Math.min(94, 12 + Math.round((raw / 100) * 82));
}

interface ResultVariant {
  objectUrl: string;
  blob: Blob;
  mimeType: string;
  seed: number;
}

interface CompletedResult {
  variants: ResultVariant[];
  selectedIdx: number;
  plan: CompiledPlan | null;
  originalPrompt: string | null;
  modelLabel: string;
  quality: string;
  outputFormat: "jpg" | "png";
  elapsed_s: number;
  warning: string | null;
}

const JOB_PROMPT_STORAGE_KEY = "uncens_job_prompts_v1";

// храним исходный промпт только в sessionStorage вкладки клиента: переживает рефреш на телефоне и не нарушает zero-retention сервера
function saveOriginalPromptForJob(jobId: string, prompt: string): void {
  const clean = prompt.trim();
  if (!clean) return;
  try {
    const raw = sessionStorage.getItem(JOB_PROMPT_STORAGE_KEY);
    const map: Record<string, string> = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    map[jobId] = clean;
    const keys = Object.keys(map);
    if (keys.length > 8) {
      for (const oldKey of keys.slice(0, keys.length - 8)) {
        delete map[oldKey];
      }
    }
    sessionStorage.setItem(JOB_PROMPT_STORAGE_KEY, JSON.stringify(map));
  } catch {
  }
}

function readOriginalPromptForJob(jobId: string): string | null {
  try {
    const raw = sessionStorage.getItem(JOB_PROMPT_STORAGE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, string>;
    return typeof map[jobId] === "string" ? map[jobId] : null;
  } catch {
    return null;
  }
}

function clearSavedOriginalPrompts(): void {
  try {
    sessionStorage.removeItem(JOB_PROMPT_STORAGE_KEY);
  } catch {
  }
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export function Studio({ user, onUserChange, renderAdminPanel, renderMaskEditor }: Props) {
  const [catalog, setCatalog] = useState<ModelsCatalog | null>(null);
  const [quota, setQuota] = useState(user.quota);
  const [activeJob, setActiveJob] = useState<JobStatusEvent | null>(null);
  const [liveElapsed, setLiveElapsed] = useState(0);
  const [downloadPct, setDownloadPct] = useState<number | null>(null);
  const [downloadStats, setDownloadStats] = useState<DownloadProgressInfo | null>(null);
  const [result, setResult] = useState<CompletedResult | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [draftPrompt, setDraftPrompt] = useState("");
  const [promptOpen, setPromptOpen] = useState(false);
  const [originalExpanded, setOriginalExpanded] = useState(false);
  const [copiedTarget, setCopiedTarget] = useState<"original" | "compiled" | null>(null);
  const [critiqueOpen, setCritiqueOpen] = useState(false);
  const [critiqueNote, setCritiqueNote] = useState("");
  const [zoomOpen, setZoomOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [galleryItems, setGalleryItems] = useState<GalleryItem[]>([]);
  const [maskEditorOpen, setMaskEditorOpen] = useState(false);
  const [attachments, setAttachments] = useState<ComposerAttachmentState>({
    attachMode: "refs",
    refs: [],
    initImage: null,
    maskImage: null,
  });

  const streamAbortRef = useRef<AbortController | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const downloadingJobRef = useRef<string | null>(null);
  const copyResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resultUrlsRef = useRef<string[]>([]);
  const userPctHighWaterRef = useRef<{ jobId: string | null; pct: number }>({ jobId: null, pct: 0 });
  const [downloadFailedJob, setDownloadFailedJob] = useState<JobStatusEvent | null>(null);

  const revokeResultUrls = useCallback((urls: string[]) => {
    for (const u of urls) {
      URL.revokeObjectURL(u);
    }
  }, []);

  const clearPreviousResult = useCallback(() => {
    setResult((prev) => {
      if (prev) revokeResultUrls(prev.variants.map((v) => v.objectUrl));
      resultUrlsRef.current = [];
      return null;
    });
  }, [revokeResultUrls]);

  const refreshGallery = useCallback(async () => {
    const items = await listGalleryItems();
    setGalleryItems(items);
  }, []);

  const handleCopyPrompt = useCallback(async (text: string, target: "original" | "compiled") => {
    const ok = await copyTextToClipboard(text);
    if (!ok) return;
    setCopiedTarget(target);
    if (copyResetTimerRef.current) clearTimeout(copyResetTimerRef.current);
    copyResetTimerRef.current = setTimeout(() => setCopiedTarget(null), 1800);
  }, []);

  useEffect(() => {
    if (!activeJob || activeJob.state === "awaiting_confirm") return;
    setLiveElapsed(activeJob.elapsed_s);
    const id = setInterval(() => {
      setLiveElapsed((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(id);
  }, [activeJob?.job_id, activeJob?.elapsed_s, activeJob?.state]);

  const handleReadyDownload = useCallback(
    async (ev: JobStatusEvent) => {
      if (downloadingJobRef.current === ev.job_id) return;
      downloadingJobRef.current = ev.job_id;
      setDownloadFailedJob(null);
      setDownloadPct(1);
      setDownloadStats(null);
      try {
        const sizes = ev.out_sizes && ev.out_sizes.length > 0 ? ev.out_sizes : [ev.size_bytes];
        let blobs: Blob[];
        if (sizes.length > 1) {
          blobs = await downloadJobResultsBatch(ev.job_id, sizes, (info) => {
            setDownloadPct(info.pct);
            setDownloadStats(info);
          });
        } else {
          const single = await downloadJobResultWithProgress(
            ev.job_id,
            sizes[0] || ev.size_bytes,
            setDownloadPct,
            setDownloadStats,
          );
          blobs = [single];
        }

        // закрываем SSE до перерисовки, чтобы терминальный delivered_wiped не мешал результату
        streamAbortRef.current?.abort();

        const baseSeed = ev.plan?.seed ?? 0;
        const fallbackMime = ev.out_mime || (ev.output_format === "jpg" ? "image/jpeg" : "image/png");
        const variants: ResultVariant[] = blobs.map((blob, idx) => ({
          objectUrl: URL.createObjectURL(blob),
          blob,
          mimeType: blob.type || fallbackMime,
          seed: baseSeed ? baseSeed + idx : idx,
        }));
        const originalPrompt = readOriginalPromptForJob(ev.job_id);
        const quality =
          ev.plan?.quality ||
          (ev.model_id.includes("4k") ? "4k" : ev.model_id.includes("2k") ? "2k" : "1k");
        const outFmt: "jpg" | "png" =
          ev.output_format === "jpg" || variants[0]?.mimeType === "image/jpeg" ? "jpg" : "png";

        setOriginalExpanded(false);
        setCopiedTarget(null);
        setCritiqueOpen(false);
        setCritiqueNote("");
        setResult((prev) => {
          if (prev) revokeResultUrls(prev.variants.map((v) => v.objectUrl));
          resultUrlsRef.current = variants.map((v) => v.objectUrl);
          return {
            variants,
            selectedIdx: 0,
            plan: ev.plan,
            originalPrompt,
            modelLabel: ev.plan?.model_id || ev.model_id,
            quality,
            outputFormat: outFmt,
            elapsed_s: ev.elapsed_s,
            warning: ev.warning,
          };
        });
        setActiveJob(null);

        // сохраняем в локальную IndexedDB-галерею устройства (на сервере ничего не хранится)
        const now = Date.now();
        for (let i = 0; i < variants.length; i++) {
          const v = variants[i];
          await saveGalleryItem({
            id: `${ev.job_id}_${i}`,
            createdAt: now + i,
            blob: v.blob,
            mimeType: v.mimeType,
            originalPrompt,
            compiledPrompt: ev.plan?.prompt_en || null,
            modelId: ev.plan?.model_id || ev.model_id,
            width: ev.plan?.width || 0,
            height: ev.plan?.height || 0,
            steps: ev.plan?.steps || 0,
            seed: v.seed,
            quality,
          });
        }
        void refreshGallery();
      } catch (err) {
        setDownloadFailedJob(ev);
        setErrorBanner(
          err instanceof Error ? err.message : "Не удалось скачать картинку, попробуйте ещё раз",
        );
      } finally {
        setDownloadPct(null);
        setDownloadStats(null);
        downloadingJobRef.current = null;
      }
    },
    [refreshGallery, revokeResultUrls],
  );

  const syncActiveJobRef = useRef<() => Promise<void>>(async () => {});

  const attachStream = useCallback(
    (jobId: string) => {
      streamAbortRef.current?.abort();
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      const ctrl = new AbortController();
      streamAbortRef.current = ctrl;
      let reachedTerminal = false;

      void streamJobEvents(
        jobId,
        (ev) => {
          if (ev.state === "delivered_wiped") {
            reachedTerminal = true;
            setActiveJob(null);
            return;
          }
          if (ev.state === "failed" || ev.state === "cancelled") {
            reachedTerminal = true;
            if (ev.error) setErrorBanner(ev.error);
            setActiveJob(null);
            void getActiveJob()
              .then((res) => setQuota(res.quota))
              .catch(() => {});
            return;
          }
          setActiveJob(ev);
          if (ev.state === "awaiting_confirm" && ev.plan) {
            setDraftPrompt(ev.plan.prompt_en);
          } else if (ev.state === "ready") {
            reachedTerminal = true;
            void handleReadyDownload(ev);
          }
        },
        ctrl.signal,
      )
        .then(() => {
          if (!reachedTerminal && !ctrl.signal.aborted && document.visibilityState === "visible") {
            reconnectTimerRef.current = setTimeout(() => void syncActiveJobRef.current(), 2500);
          }
        })
        .catch(() => {
          if (!reachedTerminal && !ctrl.signal.aborted && document.visibilityState === "visible") {
            reconnectTimerRef.current = setTimeout(() => void syncActiveJobRef.current(), 2500);
          }
        });
    },
    [handleReadyDownload],
  );

  const syncActiveJob = useCallback(async () => {
    try {
      const res = await getActiveJob();
      setQuota(res.quota);
      if (res.job) {
        setActiveJob(res.job);
        if (res.job.state === "awaiting_confirm" && res.job.plan) {
          setDraftPrompt(res.job.plan.prompt_en);
        } else if (res.job.state === "ready") {
          void handleReadyDownload(res.job);
        } else {
          attachStream(res.job.job_id);
        }
      } else if (!downloadingJobRef.current) {
        setActiveJob(null);
      }
    } catch {
    }
  }, [attachStream, handleReadyDownload]);

  useEffect(() => {
    syncActiveJobRef.current = syncActiveJob;
  }, [syncActiveJob]);

  useEffect(() => {
    void getModelsCatalog()
      .then(setCatalog)
      .catch(() => {});
    void syncActiveJob();
    void refreshGallery();

    const onVis = () => {
      if (document.visibilityState === "visible") {
        void syncActiveJob();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      streamAbortRef.current?.abort();
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      if (copyResetTimerRef.current) clearTimeout(copyResetTimerRef.current);
      if (resultUrlsRef.current.length > 0) {
        revokeResultUrls(resultUrlsRef.current);
        resultUrlsRef.current = [];
      }
    };
  }, [refreshGallery, revokeResultUrls, syncActiveJob]);

  async function handleSubmitJob(payload: {
    prompt: string;
    model: string;
    reviewPrompt: boolean;
    quality: "1k" | "2k" | "4k";
    outputFormat: "jpg" | "png";
    batchCount: number;
    overrides: Record<string, unknown> | null;
  }): Promise<boolean> {
    setErrorBanner(null);
    const form = new FormData();
    form.append("prompt", payload.prompt);
    form.append("model", payload.model);
    form.append("review_prompt", payload.reviewPrompt ? "true" : "false");
    form.append("quality", payload.quality);
    form.append("output_format", payload.outputFormat);
    form.append("batch_count", String(payload.batchCount));
    if (payload.overrides) {
      form.append("overrides_json", JSON.stringify(payload.overrides));
    }
    if (attachments.attachMode === "refs") {
      for (const refFile of attachments.refs) {
        form.append("refs", refFile, refFile.name);
      }
    } else if (attachments.initImage) {
      form.append("init_image", attachments.initImage, attachments.initImage.name);
      if (attachments.maskImage) {
        form.append("mask_image", attachments.maskImage, attachments.maskImage.name);
      }
    }

    try {
      const created = await createJob(form);
      saveOriginalPromptForJob(created.job_id, payload.prompt);
      setQuota(created.quota);
      setPromptOpen(false);
      attachStream(created.job_id);
      return true;
    } catch (err) {
      setErrorBanner(err instanceof ApiError ? err.message : "Ошибка отправки запроса");
      return false;
    }
  }

  async function handleRerunNewSeed() {
    if (!result || !result.plan || isBusy) return;
    setErrorBanner(null);
    const form = new FormData();
    form.append("model", result.plan.model_id);
    form.append("quality", (result.plan.quality as "1k" | "2k" | "4k") || "1k");
    form.append("output_format", result.outputFormat);
    form.append("batch_count", "1");
    form.append("reuse_plan_json", JSON.stringify(result.plan));
    if (result.originalPrompt) {
      form.append("prompt", result.originalPrompt);
    }
    try {
      const created = await createJob(form);
      if (result.originalPrompt) {
        saveOriginalPromptForJob(created.job_id, result.originalPrompt);
      }
      setQuota(created.quota);
      attachStream(created.job_id);
    } catch (err) {
      setErrorBanner(err instanceof ApiError ? err.message : "Не удалось повторить генерацию");
    }
  }

  async function handleUpscaleBlob(
    blob: Blob,
    mimeType: string,
    target: "2k" | "4k",
    originalPrompt: string | null,
    outputFormat: "jpg" | "png" = "jpg",
  ) {
    if (isBusy) return;
    setErrorBanner(null);
    const ext = mimeType === "image/jpeg" ? "jpg" : "png";
    const file = new File([blob], `upscale.${ext}`, { type: mimeType || "image/png" });
    try {
      const created = await createUpscaleJob(file, target, outputFormat);
      if (originalPrompt) {
        saveOriginalPromptForJob(created.job_id, originalPrompt);
      }
      setQuota(created.quota);
      attachStream(created.job_id);
    } catch (err) {
      setErrorBanner(err instanceof ApiError ? err.message : "Не удалось запустить апскейл");
    }
  }

  async function handleVisionCritique() {
    if (!result || isBusy) return;
    const activeVariant = result.variants[result.selectedIdx];
    if (!activeVariant) return;
    setErrorBanner(null);
    const ext = activeVariant.mimeType === "image/jpeg" ? "jpg" : "png";
    const file = new File([activeVariant.blob], `critique.${ext}`, {
      type: activeVariant.mimeType || "image/png",
    });
    const combinedPrompt = [result.originalPrompt || "", critiqueNote.trim()].filter(Boolean).join("\nУлучшение: ");
    const form = new FormData();
    form.append("prompt", combinedPrompt || "Улучши качество, детали, свет и анатомию на картинке");
    form.append("model", result.plan?.model_id || "auto");
    form.append("quality", "1k");
    form.append("output_format", result.outputFormat);
    form.append("prev_prompt_en", result.plan?.prompt_en || "");
    form.append("critique_image", file, file.name);

    try {
      const created = await createJob(form);
      if (combinedPrompt) {
        saveOriginalPromptForJob(created.job_id, combinedPrompt);
      }
      setQuota(created.quota);
      setCritiqueOpen(false);
      setCritiqueNote("");
      attachStream(created.job_id);
    } catch (err) {
      setErrorBanner(err instanceof ApiError ? err.message : "Не удалось запустить улучшение");
    }
  }

  async function handleConfirmDraft() {
    if (!activeJob) return;
    setErrorBanner(null);
    try {
      const updated = await confirmJobDraft(activeJob.job_id, { prompt_en: draftPrompt });
      setActiveJob(updated);
      attachStream(activeJob.job_id);
    } catch (err) {
      setErrorBanner(err instanceof ApiError ? err.message : "Не удалось подтвердить промпт");
    }
  }

  async function handleCancelJob() {
    if (!activeJob) return;
    try {
      const res = await cancelOwnJob(activeJob.job_id);
      setQuota(res.quota);
      streamAbortRef.current?.abort();
      setActiveJob(null);
    } catch {
      setActiveJob(null);
    }
  }

  function handleDownloadToDevice() {
    if (!result) return;
    const v = result.variants[result.selectedIdx];
    if (!v) return;
    const ext = v.mimeType === "image/jpeg" ? "jpg" : "png";
    const a = document.createElement("a");
    a.href = v.objectUrl;
    a.download = `uncens_${Date.now()}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function reuseBlobAsRef(blob: Blob, mimeType: string) {
    const ext = mimeType === "image/jpeg" ? "jpg" : "png";
    const file = new File([blob], `result_ref.${ext}`, { type: mimeType || "image/png" });
    setAttachments({
      attachMode: "refs",
      refs: [file],
      initImage: null,
      maskImage: null,
    });
  }

  function reuseBlobForMask(blob: Blob, mimeType: string) {
    const ext = mimeType === "image/jpeg" ? "jpg" : "png";
    const file = new File([blob], `result_edit.${ext}`, { type: mimeType || "image/png" });
    setAttachments({
      attachMode: "init",
      refs: [],
      initImage: file,
      maskImage: null,
    });
    setMaskEditorOpen(true);
  }

  const windowLimit = quota.window_limit ?? quota.daily_limit;
  const windowUsed = quota.window_used ?? quota.daily_used;
  const windowHours = quota.window_hours ?? 5;
  const quotaLabel =
    windowLimit < 0
      ? "Безлимит"
      : `${Math.max(0, windowLimit - windowUsed)} / ${windowLimit} · ${windowHours}ч`;

  const isAdmin = user.role === "admin";
  const isBusy = activeJob !== null || downloadPct !== null;
  const activePhaseIdx = activeJob ? resolvePhaseIndex(activeJob, downloadPct) : 0;
  const displayPct = downloadPct ?? activeJob?.progress_pct ?? 0;

  let userDisplayPct = 0;
  if (activeJob) {
    const rawUserPct = computeUserSmoothPct(activeJob, downloadPct);
    if (userPctHighWaterRef.current.jobId !== activeJob.job_id) {
      userPctHighWaterRef.current = { jobId: activeJob.job_id, pct: rawUserPct };
    } else if (rawUserPct > userPctHighWaterRef.current.pct) {
      userPctHighWaterRef.current.pct = rawUserPct;
    }
    userDisplayPct = userPctHighWaterRef.current.pct;
  } else {
    userPctHighWaterRef.current = { jobId: null, pct: 0 };
  }

  const isDownloading = downloadPct !== null;
  const displayHeadline = isDownloading
    ? downloadStats && downloadStats.totalCount > 1
      ? `Загрузка (${downloadStats.currentIndex + 1}/${downloadStats.totalCount}) — ${downloadPct}%`
      : `Загрузка на устройство (${downloadPct}%)`
    : activeJob?.stage_detail || (activeJob ? STAGE_LABELS[activeJob.stage] : "") || "Обработка...";

  const activeVariant = result ? result.variants[result.selectedIdx] || result.variants[0] : null;
  const canUpscale = catalog?.upscaler_available !== false;

  return (
    <div className="h-[100dvh] flex flex-col bg-black text-[#f2f2f3] overflow-hidden">
      <header className="shrink-0 pt-[env(safe-area-inset-top)] border-b border-[#1b1b20] bg-black/90 backdrop-blur">
        <div className="h-14 px-3.5 sm:px-4 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[18px] font-bold tracking-[-0.03em] text-white">unCens</span>
            <span className="font-mono-tech text-[11px] px-2 py-0.5 rounded-full bg-[#121216] border border-[#24242b] text-[#a1a1ad] truncate">
              {quotaLabel}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setGalleryOpen(true)}
              aria-label="Открыть галерею"
              className="h-9 px-2.5 sm:px-3 rounded-xl bg-[#141418] border border-[#272730] text-[12px] text-[#e4e4ea] inline-flex items-center gap-1.5 hover:border-[#42424e] active:scale-[0.97]"
            >
              <Images className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Галерея</span>
              {galleryItems.length > 0 && (
                <span className="font-mono-tech text-[10px] px-1.5 rounded-full bg-[#24242e] text-white">
                  {galleryItems.length}
                </span>
              )}
            </button>
            {user.role === "admin" && renderAdminPanel && (
              <button
                type="button"
                onClick={() => setAdminOpen(true)}
                className="h-9 px-2.5 sm:px-3 rounded-xl bg-[#141418] border border-[#272730] text-[12px] text-[#e4e4ea] inline-flex items-center gap-1.5 hover:border-[#42424e] active:scale-[0.97]"
              >
                <Shield className="w-3.5 h-3.5" />
                <span className="hidden xs:inline sm:inline">Админка</span>
              </button>
            )}
            <button
              type="button"
              onClick={async () => {
                clearPreviousResult();
                clearSavedOriginalPrompts();
                await logout();
                onUserChange(null);
              }}
              title="Выйти"
              aria-label="Выйти"
              className="w-9 h-9 rounded-xl bg-[#101014] border border-[#222229] flex items-center justify-center text-[#8e8e98] hover:text-white active:scale-95"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 overflow-y-auto px-3.5 sm:px-4 py-4">
        <div className="max-w-2xl mx-auto min-h-full flex flex-col justify-center gap-4">
          {errorBanner && (
            <div className="flex items-start justify-between gap-3 bg-[#240b12] border border-[#5c1628] text-[#fda4af] text-[13px] rounded-xl px-3.5 py-2.5">
              <span>{errorBanner}</span>
              <button type="button" onClick={() => setErrorBanner(null)} className="shrink-0 p-0.5">
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {activeJob?.state === "awaiting_confirm" && activeJob.plan && (
            <div className="bg-[#0b0b0e] border border-[#272730] rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="text-[14px] font-semibold text-white">
                  Промпт от Qwen4 ({activeJob.plan.model_id}, {activeJob.plan.width}×{activeJob.plan.height})
                </div>
                <span className="font-mono-tech text-[11px] text-[#8e8e98]">
                  {activeJob.plan.steps} шагов
                </span>
              </div>

              {activeJob.plan.loras.length > 0 && (
                <div className="text-[11px] font-mono-tech text-[#9b9ba6]">
                  LoRA: {activeJob.plan.loras.map((l) => `${l.id}:${l.weight}`).join(", ")}
                </div>
              )}

              <textarea
                rows={4}
                value={draftPrompt}
                onChange={(e) => setDraftPrompt(e.target.value)}
                className="w-full p-3 rounded-xl bg-black border border-[#2c2c35] text-[16px] sm:text-[13px] font-mono-tech text-[#ececf1] focus:outline-none focus:border-[#555564]"
              />

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleConfirmDraft}
                  className="flex-1 h-11 rounded-xl bg-white text-black font-semibold text-[14px] hover:bg-[#e4e4e7] active:scale-[0.99]"
                >
                  Запустить генерацию
                </button>
                <button
                  type="button"
                  onClick={handleCancelJob}
                  className="h-11 px-4 rounded-xl bg-[#15151a] border border-[#2a2a33] text-[#c7c7d1] text-[13px]"
                >
                  Отмена
                </button>
              </div>
            </div>
          )}

          {activeJob && activeJob.state !== "awaiting_confirm" && (
            isAdmin ? (
              <div className="bg-[#0b0b0e] border border-[#23232b] rounded-2xl p-4 sm:p-5 space-y-4">
                <div className="grid grid-cols-4 gap-1.5">
                  {PROGRESS_PHASES.map((phase, idx) => {
                    const done = idx < activePhaseIdx;
                    const current = idx === activePhaseIdx;
                    return (
                      <div
                        key={phase.id}
                        className={`rounded-xl px-2 py-2 border text-center transition-colors ${
                          current
                            ? "bg-[#16161d] border-[#454556] text-white"
                            : done
                              ? "bg-[#0f1712] border-[#21412d] text-[#86efac]"
                              : "bg-black border-[#1c1c22] text-[#5c5c68]"
                        }`}
                      >
                        <div className="text-[11px] font-medium flex items-center justify-center gap-1">
                          {done && <Check className="w-3 h-3 shrink-0" />}
                          {current && <span className="w-1.5 h-1.5 rounded-full bg-[#f43f5e] animate-pulse shrink-0" />}
                          <span className="truncate">{phase.label}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[15px] sm:text-[14px] font-medium text-white leading-snug">
                      {displayHeadline}
                    </div>
                    {isDownloading ? (
                      downloadStats && downloadStats.totalBytes > 0 && (
                        <div className="mt-1 font-mono-tech text-[12px] text-[#9b9ba6] flex flex-wrap items-center gap-x-2">
                          <span>
                            {formatBytesKb(downloadStats.receivedBytes)} / {formatBytesKb(downloadStats.totalBytes)}
                          </span>
                          {downloadStats.speedBps > 0 && (
                            <span>{formatBytesKb(downloadStats.speedBps)}/с</span>
                          )}
                        </div>
                      )
                    ) : (
                      (activeJob.speed_text ||
                        (activeJob.eta_s !== null && activeJob.eta_s !== undefined && activeJob.eta_s > 0)) && (
                        <div className="mt-1 font-mono-tech text-[12px] text-[#9b9ba6] flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          {activeJob.speed_text && <span>{activeJob.speed_text}</span>}
                          {activeJob.eta_s !== null && activeJob.eta_s !== undefined && activeJob.eta_s > 0 && (
                            <span>осталось ~{formatSeconds(activeJob.eta_s)}</span>
                          )}
                        </div>
                      )
                    )}
                  </div>
                  <span className="font-mono-tech text-[15px] font-semibold text-white shrink-0">
                    {displayPct}%
                  </span>
                </div>

                <div className="relative h-2 rounded-full bg-[#1a1a20] overflow-hidden">
                  <div
                    className="h-full bg-white transition-all duration-300 relative overflow-hidden"
                    style={{ width: `${Math.max(4, displayPct)}%` }}
                  >
                    <div className="progress-shimmer absolute inset-y-0 w-1/2 bg-gradient-to-r from-transparent via-black/25 to-transparent" />
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 text-[12px] text-[#7c7c88] flex-wrap">
                  <span className="font-mono-tech">
                    {activeJob.model_id}
                    {activeJob.plan ? ` · ${activeJob.plan.width}×${activeJob.plan.height}` : ""} ·{" "}
                    {formatSeconds(liveElapsed)}
                    {activeJob.queue_position > 0 ? ` · очередь #${activeJob.queue_position}` : ""}
                  </span>
                  <div className="flex items-center gap-3">
                    {downloadFailedJob && (
                      <button
                        type="button"
                        onClick={() => void handleReadyDownload(downloadFailedJob)}
                        className="text-white hover:underline font-medium min-h-[32px]"
                      >
                        Повторить загрузку
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleCancelJob}
                      className="text-[#fb7185] hover:text-white font-medium min-h-[32px]"
                    >
                      Отменить
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="bg-[#0b0b0e] border border-[#23232b] rounded-2xl p-4 sm:p-5 space-y-3.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="text-[15px] sm:text-[14px] font-medium text-white leading-snug inline-flex items-baseline">
                    <span>Генерируем изображение</span>
                    <span className="live-ellipsis inline-flex ml-[1px]" aria-hidden="true">
                      <span className="dot-1">.</span>
                      <span className="dot-2">.</span>
                      <span className="dot-3">.</span>
                    </span>
                  </div>
                  <span className="font-mono-tech text-[15px] font-semibold text-white shrink-0">
                    {userDisplayPct}%
                  </span>
                </div>

                <div className="relative h-2 rounded-full bg-[#1a1a20] overflow-hidden">
                  <div
                    className="h-full bg-white transition-all duration-300 relative overflow-hidden"
                    style={{ width: `${Math.max(4, userDisplayPct)}%` }}
                  >
                    <div className="progress-shimmer absolute inset-y-0 w-1/2 bg-gradient-to-r from-transparent via-black/25 to-transparent" />
                  </div>
                </div>

                <div className="flex items-center justify-end gap-3 text-[12px]">
                  {downloadFailedJob && (
                    <button
                      type="button"
                      onClick={() => void handleReadyDownload(downloadFailedJob)}
                      className="text-white hover:underline font-medium min-h-[32px]"
                    >
                      Повторить загрузку
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleCancelJob}
                    className="text-[#fb7185] hover:text-white font-medium min-h-[32px]"
                  >
                    Отменить
                  </button>
                </div>
              </div>
            )
          )}

          {result && activeVariant && !activeJob && (
            <div className="space-y-3">
              <div className="relative rounded-2xl overflow-hidden bg-[#0a0a0c] border border-[#22222a]">
                <img
                  src={activeVariant.objectUrl}
                  alt="Результат генерации"
                  onClick={() => setZoomOpen(true)}
                  className="w-full max-h-[56dvh] object-contain mx-auto cursor-zoom-in"
                />
                <button
                  type="button"
                  onClick={() => setZoomOpen(true)}
                  aria-label="Увеличить"
                  className="absolute top-3 right-3 w-10 h-10 rounded-full bg-black/75 border border-white/15 flex items-center justify-center text-white"
                >
                  <ZoomIn className="w-4 h-4" />
                </button>
              </div>

              {result.variants.length > 1 && (
                <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5">
                  {result.variants.map((v, idx) => (
                    <button
                      key={`${v.seed}-${idx}`}
                      type="button"
                      onClick={() => setResult((prev) => (prev ? { ...prev, selectedIdx: idx } : prev))}
                      className={`relative shrink-0 w-16 h-16 rounded-xl overflow-hidden border-2 transition ${
                        idx === result.selectedIdx
                          ? "border-white scale-[1.02]"
                          : "border-[#25252e] opacity-65 hover:opacity-100"
                      }`}
                    >
                      <img src={v.objectUrl} alt={`Вариант ${idx + 1}`} className="w-full h-full object-cover" />
                      <span className="absolute bottom-0.5 right-1 font-mono-tech text-[10px] bg-black/80 px-1 rounded text-white">
                        #{idx + 1}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleDownloadToDevice}
                  className="col-span-2 sm:flex-1 sm:min-w-[150px] h-12 sm:h-11 rounded-xl bg-white text-black font-semibold text-[14px] inline-flex items-center justify-center gap-2 hover:bg-[#e4e4e7] active:scale-[0.99]"
                >
                  <Download className="w-4 h-4" />
                  Скачать {activeVariant.mimeType === "image/jpeg" ? "JPG" : "PNG"}
                </button>
                {result.plan && (
                  <button
                    type="button"
                    onClick={() => void handleRerunNewSeed()}
                    className="h-11 px-3 rounded-xl bg-[#121216] border border-[#272730] text-[13px] text-[#e4e4ea] inline-flex items-center justify-center gap-1.5 hover:border-[#444452] active:scale-[0.98]"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Новый seed
                  </button>
                )}
                {result.plan && (
                  <button
                    type="button"
                    onClick={() => setCritiqueOpen((v) => !v)}
                    className={`h-11 px-3 rounded-xl border text-[13px] inline-flex items-center justify-center gap-1.5 active:scale-[0.98] ${
                      critiqueOpen
                        ? "bg-[#1f1f29] border-[#525264] text-white"
                        : "bg-[#121216] border-[#272730] text-[#e4e4ea] hover:border-[#444452]"
                    }`}
                  >
                    <Wand2 className="w-3.5 h-3.5" />
                    Улучшить
                  </button>
                )}
                {canUpscale && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        void handleUpscaleBlob(
                          activeVariant.blob,
                          activeVariant.mimeType,
                          "2k",
                          result.originalPrompt,
                          result.outputFormat,
                        )
                      }
                      className="h-11 px-3 rounded-xl bg-[#121216] border border-[#272730] text-[13px] text-[#d4d4dc] inline-flex items-center justify-center gap-1 hover:text-white active:scale-[0.98]"
                    >
                      <Maximize2 className="w-3.5 h-3.5" />
                      2K
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void handleUpscaleBlob(
                          activeVariant.blob,
                          activeVariant.mimeType,
                          "4k",
                          result.originalPrompt,
                          result.outputFormat,
                        )
                      }
                      className="h-11 px-3 rounded-xl bg-[#121216] border border-[#272730] text-[13px] text-[#d4d4dc] inline-flex items-center justify-center gap-1 hover:text-white active:scale-[0.98]"
                    >
                      <Maximize2 className="w-3.5 h-3.5" />
                      4K
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => reuseBlobAsRef(activeVariant.blob, activeVariant.mimeType)}
                  className="h-11 px-3 rounded-xl bg-[#121216] border border-[#272730] text-[13px] text-[#d4d4dc] inline-flex items-center justify-center gap-1.5 hover:text-white active:scale-[0.98]"
                >
                  <ImagePlus className="w-4 h-4" />
                  Как реф
                </button>
                <button
                  type="button"
                  onClick={() => reuseBlobForMask(activeVariant.blob, activeVariant.mimeType)}
                  className="h-11 px-3 rounded-xl bg-[#121216] border border-[#272730] text-[13px] text-[#d4d4dc] inline-flex items-center justify-center gap-1.5 hover:text-white active:scale-[0.98]"
                >
                  <Brush className="w-4 h-4" />
                  Маска
                </button>
              </div>

              {critiqueOpen && (
                <div className="bg-[#0c0c10] border border-[#2b2b36] rounded-xl p-3 space-y-2">
                  <div className="text-[12px] text-[#b4b4be]">
                    Qwen4 Vision посмотрит на этот кадр, найдёт косяки и доработает его. Можно оставить поле пустым для авто-критики:
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={critiqueNote}
                      onChange={(e) => setCritiqueNote(e.target.value)}
                      placeholder="Например: поправь пальцы, мягче свет..."
                      className="flex-1 h-10 px-3 rounded-lg bg-black border border-[#2b2b36] text-[16px] sm:text-[13px] text-white placeholder:text-[#5c5c68] focus:outline-none focus:border-[#525264]"
                    />
                    <button
                      type="button"
                      onClick={() => void handleVisionCritique()}
                      className="shrink-0 h-10 px-3.5 rounded-lg bg-white text-black font-semibold text-[13px]"
                    >
                      Запустить
                    </button>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between gap-2 text-[12px] text-[#7c7c88] px-1 flex-wrap">
                <span className="inline-flex items-center gap-1.5 text-[#86efac]">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Копия на сервере удалена
                </span>
                <span className="font-mono-tech">
                  {result.modelLabel}
                  {result.plan ? ` · ${result.plan.width}×${result.plan.height}` : ""} ·{" "}
                  {result.quality.toUpperCase()} · {formatSeconds(result.elapsed_s)}
                </span>
              </div>

              {result.warning && (
                <div className="text-[12px] text-[#fcd34d] bg-[#241b08] border border-[#523c0e] rounded-xl px-3 py-2">
                  {result.warning}
                </div>
              )}

              {result.originalPrompt && (
                <div className="bg-[#0b0b0e] border border-[#202027] rounded-xl px-3.5 py-2.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] text-[#a1a1ad]">Ваш промпт</span>
                    <button
                      type="button"
                      aria-label="Копировать исходный промпт"
                      onClick={() => void handleCopyPrompt(result.originalPrompt!, "original")}
                      className="min-h-[32px] px-2.5 rounded-lg bg-[#15151b] border border-[#292933] text-[12px] text-[#e4e4ea] inline-flex items-center gap-1.5 hover:border-[#454554] active:scale-[0.97]"
                    >
                      {copiedTarget === "original" ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-[#86efac]" />
                          <span className="text-[#86efac]">Скопировано</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Копировать</span>
                        </>
                      )}
                    </button>
                  </div>
                  <p
                    onClick={() => setOriginalExpanded((v) => !v)}
                    className={`text-[13px] text-[#ececf1] leading-relaxed whitespace-pre-wrap break-words cursor-pointer ${
                      originalExpanded ? "" : "line-clamp-3"
                    }`}
                  >
                    {result.originalPrompt}
                  </p>
                </div>
              )}

              {result.plan && (
                <div className="bg-[#0b0b0e] border border-[#202027] rounded-xl overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setPromptOpen((v) => !v)}
                    className="w-full min-h-[42px] px-3.5 py-2.5 flex items-center justify-between text-[12px] text-[#a1a1ad] hover:text-white"
                  >
                    <span>Промпт Qwen4 и параметры</span>
                    {promptOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                  </button>
                  {promptOpen && (
                    <div className="px-3.5 pb-3 pt-2 border-t border-[#1b1b21] space-y-2 text-[12px]">
                      {result.plan.summary_ru && (
                        <div className="text-[#a1a1ad] leading-snug">{result.plan.summary_ru}</div>
                      )}
                      <div className="flex items-start justify-between gap-2">
                        <p className="font-mono-tech text-[#d4d4dc] leading-relaxed select-all break-words flex-1">
                          {result.plan.prompt_en}
                        </p>
                        <button
                          type="button"
                          aria-label="Копировать промпт Qwen4"
                          onClick={() => void handleCopyPrompt(result.plan!.prompt_en, "compiled")}
                          className="shrink-0 min-h-[32px] px-2.5 rounded-lg bg-[#15151b] border border-[#292933] text-[12px] text-[#d4d4dc] inline-flex items-center gap-1 hover:text-white active:scale-[0.97]"
                        >
                          {copiedTarget === "compiled" ? (
                            <Check className="w-3.5 h-3.5 text-[#86efac]" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                      <div className="text-[#7c7c88] font-mono-tech break-words">
                        steps={result.plan.steps} · cfg={result.plan.cfg_scale} · seed={activeVariant.seed}
                        {result.plan.loras.length > 0
                          ? ` · lora=${result.plan.loras.map((l) => `${l.id}:${l.weight}`).join(", ")}`
                          : ""}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {!activeJob && !result && (
            <div className="text-center max-w-md mx-auto py-6 sm:py-8 space-y-3 px-2">
              <div className="w-11 h-11 rounded-2xl bg-[#111115] border border-[#25252d] mx-auto flex items-center justify-center text-[#d4d4dc]">
                <Sparkles className="w-5 h-5" />
              </div>
              <h2 className="text-[22px] font-semibold tracking-[-0.02em] text-white">unCens</h2>
              <p className="text-[13px] text-[#8a8a96] leading-relaxed">
                Онлайн генератор изображений без цензуры и ограничений, помимо системных.
              </p>
              <p className="text-[12px] text-[#5c5c66] leading-relaxed">
                Опиши задачу, прикрепи референсы или нарисуй маску — Qwen4 сам соберёт промпт под модель. После скачивания файл мгновенно удаляется с сервера.
              </p>
            </div>
          )}
        </div>
      </main>

      <Composer
        userRole={user.role}
        catalog={catalog}
        disabled={isBusy}
        attachments={attachments}
        onAttachmentsChange={setAttachments}
        onOpenMaskEditor={() => setMaskEditorOpen(true)}
        onSubmit={handleSubmitJob}
      />

      {zoomOpen && activeVariant && (
        <div
          onClick={() => setZoomOpen(false)}
          className="fixed inset-0 z-50 bg-black/95 flex items-center justify-center p-3"
        >
          <img src={activeVariant.objectUrl} alt="Полный размер" className="max-w-full max-h-full object-contain" />
          <button
            type="button"
            onClick={() => setZoomOpen(false)}
            aria-label="Закрыть просмотр"
            className="absolute top-[max(1rem,env(safe-area-inset-top))] right-4 w-11 h-11 rounded-full bg-[#18181d] text-white flex items-center justify-center"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      )}

      {galleryOpen && (
        <GalleryModal
          items={galleryItems}
          onClose={() => setGalleryOpen(false)}
          onDeleteItem={(id) => {
            void deleteGalleryItem(id).then(() => void refreshGallery());
          }}
          onClearAll={() => {
            void clearGallery().then(() => void refreshGallery());
          }}
          onUseAsRef={reuseBlobAsRef}
          onUseForMask={reuseBlobForMask}
          onUpscale={(blob, mime, target, prompt) => void handleUpscaleBlob(blob, mime, target, prompt)}
          onCopyText={copyTextToClipboard}
        />
      )}

      {adminOpen && renderAdminPanel && renderAdminPanel(() => setAdminOpen(false))}

      {maskEditorOpen &&
        attachments.initImage &&
        renderMaskEditor &&
        renderMaskEditor({
          imageFile: attachments.initImage,
          initialMask: attachments.maskImage,
          onApply: (maskFile) => {
            setAttachments((prev) => ({ ...prev, maskImage: maskFile }));
            setMaskEditorOpen(false);
          },
          onClose: () => setMaskEditorOpen(false),
        })}
    </div>
  );
}
