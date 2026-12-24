import { useCallback, useEffect, useRef, useState } from "react";
import {
  Brush,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  ImagePlus,
  LogOut,
  Shield,
  Sparkles,
  X,
  ZoomIn,
} from "lucide-react";
import {
  ApiError,
  cancelOwnJob,
  confirmJobDraft,
  createJob,
  downloadJobResultWithProgress,
  getActiveJob,
  getModelsCatalog,
  logout,
  streamJobEvents,
} from "../api/client";
import type { CompiledPlan, JobStatusEvent, ModelsCatalog, UserProfile } from "../types";
import { Composer, type ComposerAttachmentState } from "./Composer";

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
  ready: "Загружаем на устройство...",
};

interface CompletedResult {
  objectUrl: string;
  blob: Blob;
  plan: CompiledPlan | null;
  elapsed_s: number;
  warning: string | null;
}

export function Studio({ user, onUserChange, renderAdminPanel, renderMaskEditor }: Props) {
  const [catalog, setCatalog] = useState<ModelsCatalog | null>(null);
  const [quota, setQuota] = useState(user.quota);
  const [activeJob, setActiveJob] = useState<JobStatusEvent | null>(null);
  const [downloadPct, setDownloadPct] = useState<number | null>(null);
  const [result, setResult] = useState<CompletedResult | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [draftPrompt, setDraftPrompt] = useState("");
  const [promptOpen, setPromptOpen] = useState(false);
  const [zoomOpen, setZoomOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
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
  const [downloadFailedJob, setDownloadFailedJob] = useState<JobStatusEvent | null>(null);

  const clearPreviousResult = useCallback(() => {
    setResult((prev) => {
      if (prev) URL.revokeObjectURL(prev.objectUrl);
      return null;
    });
  }, []);

  const handleReadyDownload = useCallback(
    async (ev: JobStatusEvent) => {
      if (downloadingJobRef.current === ev.job_id) return;
      downloadingJobRef.current = ev.job_id;
      setDownloadFailedJob(null);
      setDownloadPct(1);
      try {
        const blob = await downloadJobResultWithProgress(ev.job_id, ev.size_bytes, setDownloadPct);
        // закрываем SSE до перерисовки, чтобы терминальный delivered_wiped не мешал результату
        streamAbortRef.current?.abort();
        const objectUrl = URL.createObjectURL(blob);
        setResult((prev) => {
          if (prev) URL.revokeObjectURL(prev.objectUrl);
          return {
            objectUrl,
            blob,
            plan: ev.plan,
            elapsed_s: ev.elapsed_s,
            warning: ev.warning,
          };
        });
        setActiveJob(null);
      } catch (err) {
        setDownloadFailedJob(ev);
        setErrorBanner(
          err instanceof Error ? err.message : "Не удалось скачать картинку, попробуйте ещё раз",
        );
      } finally {
        setDownloadPct(null);
        downloadingJobRef.current = null;
      }
    },
    [],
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
    };
  }, [syncActiveJob]);

  async function handleSubmitJob(payload: {
    prompt: string;
    model: string;
    reviewPrompt: boolean;
    overrides: Record<string, unknown> | null;
  }): Promise<boolean> {
    setErrorBanner(null);
    const form = new FormData();
    form.append("prompt", payload.prompt);
    form.append("model", payload.model);
    form.append("review_prompt", payload.reviewPrompt ? "true" : "false");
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
      setQuota(created.quota);
      setPromptOpen(false);
      attachStream(created.job_id);
      return true;
    } catch (err) {
      setErrorBanner(err instanceof ApiError ? err.message : "Ошибка отправки запроса");
      return false;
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
    const a = document.createElement("a");
    a.href = result.objectUrl;
    a.download = `uncens_${Date.now()}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function reuseResultAsRef() {
    if (!result) return;
    const file = new File([result.blob], "result_ref.png", { type: "image/png" });
    setAttachments({
      attachMode: "refs",
      refs: [file],
      initImage: null,
      maskImage: null,
    });
  }

  function reuseResultForMask() {
    if (!result) return;
    const file = new File([result.blob], "result_edit.png", { type: "image/png" });
    setAttachments({
      attachMode: "init",
      refs: [],
      initImage: file,
      maskImage: null,
    });
    setMaskEditorOpen(true);
  }

  const quotaLabel =
    quota.daily_limit < 0
      ? "Безлимит"
      : `${Math.max(0, quota.daily_limit - quota.daily_used)} / ${quota.daily_limit}`;

  const isBusy = activeJob !== null || downloadPct !== null;

  return (
    <div className="h-full flex flex-col bg-black text-[#f2f2f3]">
      <header className="shrink-0 h-13 px-4 border-b border-[#1b1b20] bg-black/90 backdrop-blur flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="text-[18px] font-bold tracking-[-0.03em] text-white">unCens</span>
          <span className="font-mono-tech text-[11px] px-2 py-0.5 rounded-full bg-[#121216] border border-[#24242b] text-[#a1a1ad]">
            {quotaLabel}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {user.role === "admin" && renderAdminPanel && (
            <button
              type="button"
              onClick={() => setAdminOpen(true)}
              className="h-8 px-2.5 rounded-lg bg-[#141418] border border-[#272730] text-[12px] text-[#e4e4ea] inline-flex items-center gap-1.5 hover:border-[#42424e]"
            >
              <Shield className="w-3.5 h-3.5" />
              Админка
            </button>
          )}
          <button
            type="button"
            onClick={async () => {
              clearPreviousResult();
              await logout();
              onUserChange(null);
            }}
            title="Выйти"
            className="w-8 h-8 rounded-lg bg-[#101014] border border-[#222229] flex items-center justify-center text-[#8e8e98] hover:text-white"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      <main className="flex-1 overflow-y-auto px-4 py-5">
        <div className="max-w-2xl mx-auto h-full flex flex-col justify-center gap-4">
          {errorBanner && (
            <div className="flex items-start justify-between gap-3 bg-[#240b12] border border-[#5c1628] text-[#fda4af] text-[13px] rounded-xl px-3.5 py-2.5">
              <span>{errorBanner}</span>
              <button type="button" onClick={() => setErrorBanner(null)} className="shrink-0">
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {activeJob?.state === "awaiting_confirm" && activeJob.plan && (
            <div className="bg-[#0b0b0e] border border-[#272730] rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="text-[14px] font-semibold text-white">
                  Промпт от Qwen4 ({activeJob.plan.model_id}, {activeJob.plan.width}×{activeJob.plan.height})
                </div>
                <span className="font-mono-tech text-[11px] text-[#8e8e98]">
                  {activeJob.plan.steps} шагов
                </span>
              </div>

              <textarea
                rows={4}
                value={draftPrompt}
                onChange={(e) => setDraftPrompt(e.target.value)}
                className="w-full p-3 rounded-xl bg-black border border-[#2c2c35] text-[13px] font-mono-tech text-[#ececf1] focus:outline-none focus:border-[#555564]"
              />

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleConfirmDraft}
                  className="flex-1 h-10 rounded-xl bg-white text-black font-semibold text-[13px] hover:bg-[#e4e4e7]"
                >
                  Запустить генерацию
                </button>
                <button
                  type="button"
                  onClick={handleCancelJob}
                  className="h-10 px-4 rounded-xl bg-[#15151a] border border-[#2a2a33] text-[#c7c7d1] text-[13px]"
                >
                  Отмена
                </button>
              </div>
            </div>
          )}

          {activeJob && activeJob.state !== "awaiting_confirm" && (
            <div className="bg-[#0b0b0e] border border-[#23232b] rounded-2xl p-5 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#f43f5e] animate-pulse shrink-0" />
                  <span className="text-[14px] font-medium text-white truncate">
                    {downloadPct !== null
                      ? `Загрузка на устройство (${downloadPct}%)`
                      : STAGE_LABELS[activeJob.stage] || "Обработка..."}
                  </span>
                </div>
                <span className="font-mono-tech text-[12px] text-[#9b9ba6] shrink-0">
                  {downloadPct !== null ? `${downloadPct}%` : `${activeJob.progress_pct}%`}
                </span>
              </div>

              <div className="h-1.5 rounded-full bg-[#1a1a20] overflow-hidden">
                <div
                  className="h-full bg-white transition-all duration-300"
                  style={{ width: `${Math.max(4, downloadPct ?? activeJob.progress_pct)}%` }}
                />
              </div>

              <div className="flex items-center justify-between text-[12px] text-[#7c7c88]">
                <span className="font-mono-tech">
                  {activeJob.model_id} · {activeJob.elapsed_s}с
                  {activeJob.queue_position > 0 ? ` · позиция #${activeJob.queue_position}` : ""}
                </span>
                <div className="flex items-center gap-3">
                  {downloadFailedJob && (
                    <button
                      type="button"
                      onClick={() => void handleReadyDownload(downloadFailedJob)}
                      className="text-white hover:underline font-medium"
                    >
                      Повторить загрузку
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleCancelJob}
                    className="text-[#fb7185] hover:text-white font-medium"
                  >
                    Отменить
                  </button>
                </div>
              </div>
            </div>
          )}

          {result && !activeJob && (
            <div className="space-y-3">
              <div className="relative rounded-2xl overflow-hidden bg-[#0a0a0c] border border-[#22222a]">
                <img
                  src={result.objectUrl}
                  alt="Результат генерации"
                  onClick={() => setZoomOpen(true)}
                  className="w-full max-h-[62vh] object-contain mx-auto cursor-zoom-in"
                />
                <button
                  type="button"
                  onClick={() => setZoomOpen(true)}
                  aria-label="Увеличить"
                  className="absolute top-3 right-3 w-9 h-9 rounded-full bg-black/70 border border-white/15 flex items-center justify-center text-white"
                >
                  <ZoomIn className="w-4 h-4" />
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleDownloadToDevice}
                  className="flex-1 min-w-[140px] h-11 rounded-xl bg-white text-black font-semibold text-[14px] inline-flex items-center justify-center gap-2 hover:bg-[#e4e4e7]"
                >
                  <Download className="w-4 h-4" />
                  Скачать PNG
                </button>
                <button
                  type="button"
                  onClick={reuseResultAsRef}
                  className="h-11 px-3.5 rounded-xl bg-[#121216] border border-[#272730] text-[13px] text-[#d4d4dc] inline-flex items-center gap-1.5 hover:text-white"
                >
                  <ImagePlus className="w-4 h-4" />
                  Как реф
                </button>
                <button
                  type="button"
                  onClick={reuseResultForMask}
                  className="h-11 px-3.5 rounded-xl bg-[#121216] border border-[#272730] text-[13px] text-[#d4d4dc] inline-flex items-center gap-1.5 hover:text-white"
                >
                  <Brush className="w-4 h-4" />
                  Маска
                </button>
              </div>

              <div className="flex items-center justify-between text-[12px] text-[#7c7c88] px-1">
                <span className="inline-flex items-center gap-1.5 text-[#86efac]">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Копия на сервере удалена
                </span>
                <span className="font-mono-tech">
                  {result.plan ? `${result.plan.model_id} · ${result.plan.width}×${result.plan.height}` : ""} ·{" "}
                  {result.elapsed_s}с
                </span>
              </div>

              {result.warning && (
                <div className="text-[12px] text-[#fcd34d] bg-[#241b08] border border-[#523c0e] rounded-xl px-3 py-2">
                  {result.warning}
                </div>
              )}

              {result.plan && (
                <div className="bg-[#0b0b0e] border border-[#202027] rounded-xl overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setPromptOpen((v) => !v)}
                    className="w-full px-3.5 py-2.5 flex items-center justify-between text-[12px] text-[#a1a1ad] hover:text-white"
                  >
                    <span>Промпт Qwen4 и параметры</span>
                    {promptOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                  </button>
                  {promptOpen && (
                    <div className="px-3.5 pb-3 pt-1 border-t border-[#1b1b21] space-y-2 text-[12px]">
                      <p className="font-mono-tech text-[#d4d4dc] leading-relaxed select-all">
                        {result.plan.prompt_en}
                      </p>
                      <div className="text-[#7c7c88] font-mono-tech">
                        steps={result.plan.steps} · cfg={result.plan.cfg_scale} · seed={result.plan.seed}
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
            <div className="text-center max-w-md mx-auto py-8 space-y-3">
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
        catalog={catalog}
        disabled={isBusy}
        attachments={attachments}
        onAttachmentsChange={setAttachments}
        onOpenMaskEditor={() => setMaskEditorOpen(true)}
        onSubmit={handleSubmitJob}
      />

      {zoomOpen && result && (
        <div
          onClick={() => setZoomOpen(false)}
          className="fixed inset-0 z-50 bg-black/95 flex items-center justify-center p-4"
        >
          <img src={result.objectUrl} alt="Полный размер" className="max-w-full max-h-full object-contain" />
          <button
            type="button"
            onClick={() => setZoomOpen(false)}
            className="absolute top-4 right-4 w-10 h-10 rounded-full bg-[#18181d] text-white flex items-center justify-center"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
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
