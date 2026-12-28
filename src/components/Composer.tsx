import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { ArrowUp, Brush, ImagePlus, Layers, SlidersHorizontal, Upload, X } from "lucide-react";
import type { LoraSelection, ModelsCatalog } from "../types";
import { compressImageFile } from "../utils/image";

export interface ComposerAttachmentState {
  attachMode: "refs" | "init";
  refs: File[];
  initImage: File | null;
  maskImage: File | null;
}

interface Props {
  userRole: "admin" | "user";
  catalog: ModelsCatalog | null;
  disabled: boolean;
  attachments: ComposerAttachmentState;
  onAttachmentsChange: (next: ComposerAttachmentState) => void;
  onOpenMaskEditor: () => void;
  onSubmit: (payload: {
    prompt: string;
    model: string;
    reviewPrompt: boolean;
    quality: "1k" | "2k" | "4k";
    outputFormat: "jpg" | "png";
    batchCount: number;
    overrides: Record<string, unknown> | null;
  }) => Promise<boolean>;
}

const MODEL_PILLS = [
  { id: "auto", label: "Авто", supportsRef: true },
  { id: "krea2", label: "Krea-2", supportsRef: false },
  { id: "qwen21", label: "Qwen 2.1", supportsRef: true },
  { id: "ideogram", label: "Ideogram 4.6", supportsRef: true },
  { id: "flux3", label: "FLUX.3", supportsRef: false },
];

export function Composer({
  userRole,
  catalog,
  disabled,
  attachments,
  onAttachmentsChange,
  onOpenMaskEditor,
  onSubmit,
}: Props) {
  const [prompt, setPrompt] = useState("");
  const [model, setModel] = useState("auto");
  const [proOpen, setProOpen] = useState(false);
  const [reviewPrompt, setReviewPrompt] = useState(false);
  const [selectedRes, setSelectedRes] = useState("auto");
  const [quality, setQuality] = useState<"1k" | "2k" | "4k">("1k");
  const [outputFormat, setOutputFormat] = useState<"jpg" | "png">("jpg");
  const [batchCount, setBatchCount] = useState(1);
  const [selectedLoras, setSelectedLoras] = useState<LoraSelection[]>([]);
  const [strength, setStrength] = useState(0.75);
  const [seed, setSeed] = useState("");
  const [fastCache, setFastCache] = useState(false);
  const [compressing, setCompressing] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const refsInputRef = useRef<HTMLInputElement>(null);
  const initInputRef = useRef<HTMLInputElement>(null);
  const maskInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const hasRefs = attachments.attachMode === "refs" && attachments.refs.length > 0;
  const hasInit = attachments.attachMode === "init" && attachments.initImage !== null;
  const currentMode = hasInit
    ? attachments.maskImage
      ? "inpaint"
      : "img2img"
    : hasRefs
      ? "ref_edit"
      : "t2i";

  const activeModelMeta = catalog?.models.find((m) => m.id === model) || null;
  const modeLoras = useMemo(() => {
    if (!activeModelMeta) return [];
    return activeModelMeta.loras.filter((l) => l.allowed_modes.includes(currentMode));
  }, [activeModelMeta, currentMode]);

  const refPreviews = useMemo(() => {
    if (!hasRefs || typeof URL.createObjectURL !== "function") return [];
    return attachments.refs.map((file) => URL.createObjectURL(file));
  }, [attachments.refs, hasRefs]);

  const initPreview = useMemo(() => {
    if (!hasInit || !attachments.initImage || typeof URL.createObjectURL !== "function") return null;
    return URL.createObjectURL(attachments.initImage);
  }, [attachments.initImage, hasInit]);

  useEffect(() => {
    return () => {
      refPreviews.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [refPreviews]);

  useEffect(() => {
    return () => {
      if (initPreview) URL.revokeObjectURL(initPreview);
    };
  }, [initPreview]);

  useEffect(() => {
    // при подстановке референса из результата ("Как реф") автоматически уводим несовместимые krea2/flux3 на Авто
    if (hasRefs && (model === "krea2" || model === "flux3")) {
      setModel("auto");
      setSelectedLoras([]);
    }
  }, [hasRefs, model]);

  useEffect(() => {
    const allowedIds = new Set(modeLoras.map((l) => l.id));
    setSelectedLoras((prev) => {
      const next = prev.filter((item) => allowedIds.has(item.id));
      return next.length === prev.length ? prev : next;
    });
  }, [modeLoras]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
  }, [prompt]);

  async function handleRefsSelected(e: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (!files.length) return;
    setLocalError(null);
    setCompressing(true);
    try {
      const remaining = Math.max(0, 3 - (attachments.attachMode === "refs" ? attachments.refs.length : 0));
      const picked = files.slice(0, remaining);
      const compressed = await Promise.all(picked.map((f) => compressImageFile(f, 1024, 0.82)));
      const nextRefs = attachments.attachMode === "refs" ? [...attachments.refs, ...compressed] : compressed;
      onAttachmentsChange({
        attachMode: "refs",
        refs: nextRefs.slice(0, 3),
        initImage: null,
        maskImage: null,
      });
      if (model === "krea2" || model === "flux3") {
        setModel("auto");
      }
    } catch {
      setLocalError("Не удалось обработать референс");
    } finally {
      setCompressing(false);
    }
  }

  async function handleInitSelected(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setLocalError(null);
    setCompressing(true);
    try {
      const compressed = await compressImageFile(file, 1024, 0.85);
      onAttachmentsChange({
        attachMode: "init",
        refs: [],
        initImage: compressed,
        maskImage: null,
      });
    } catch {
      setLocalError("Не удалось обработать исходное фото");
    } finally {
      setCompressing(false);
    }
  }

  async function handleMaskFileSelected(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !attachments.initImage) return;
    setLocalError(null);
    onAttachmentsChange({
      ...attachments,
      attachMode: "init",
      maskImage: file,
    });
  }

  function toggleLora(id: string, defaultWeight: number) {
    setSelectedLoras((prev) => {
      if (prev.some((l) => l.id === id)) {
        return prev.filter((l) => l.id !== id);
      }
      return [...prev, { id, weight: defaultWeight }];
    });
  }

  function updateLoraWeight(id: string, weight: number) {
    setSelectedLoras((prev) =>
      prev.map((item) => (item.id === id ? { ...item, weight: Number(weight.toFixed(2)) } : item)),
    );
  }

  const hasTurboSelected = selectedLoras.some((s) =>
    modeLoras.some((m) => m.id === s.id && m.is_accelerator),
  );

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!prompt.trim() || disabled || compressing) return;
    setLocalError(null);

    let overrides: Record<string, unknown> | null = null;
    if (
      proOpen ||
      selectedRes !== "auto" ||
      (userRole === "admin" && selectedLoras.length > 0)
    ) {
      overrides = {};
      if (selectedRes !== "auto") {
        const [w, h] = selectedRes.split("x").map(Number);
        if (w && h) {
          overrides.width = w;
          overrides.height = h;
        }
      }
      if (userRole === "admin" && selectedLoras.length > 0 && model !== "auto") {
        overrides.loras = selectedLoras;
      }
      if (hasInit && proOpen) {
        overrides.strength = strength;
      }
      if (seed.trim() && proOpen) {
        const parsed = Number(seed.trim());
        if (Number.isInteger(parsed) && parsed >= 0) {
          overrides.seed = parsed;
        }
      }
      if (fastCache && proOpen) {
        overrides.fast_cache = true;
      }
      if (Object.keys(overrides).length === 0) {
        overrides = null;
      }
    }

    const ok = await onSubmit({
      prompt: prompt.trim(),
      model,
      reviewPrompt: proOpen && reviewPrompt,
      quality,
      outputFormat,
      batchCount,
      overrides,
    });
    if (ok) {
      setPrompt("");
    }
  }

  const proBadgeParts: string[] = [];
  if (quality !== "1k") proBadgeParts.push(quality.toUpperCase());
  if (batchCount > 1) proBadgeParts.push(`×${batchCount}`);
  if (outputFormat === "png") proBadgeParts.push("PNG");
  if (userRole === "admin" && selectedLoras.length > 0) proBadgeParts.push(`${selectedLoras.length}L`);

  return (
    <div className="shrink-0 border-t border-[#1d1d22] bg-[#060608]/95 backdrop-blur-md px-3 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <div className="max-w-2xl mx-auto space-y-2">
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
          {MODEL_PILLS.map((m) => {
            const blockedByRef = hasRefs && !m.supportsRef;
            const active = model === m.id;
            return (
              <button
                key={m.id}
                type="button"
                disabled={blockedByRef}
                onClick={() => {
                  setModel(m.id);
                  setSelectedLoras([]);
                }}
                title={blockedByRef ? "Не поддерживает референсы (выбери Авто, Qwen 2.1 или Ideogram)" : undefined}
                className={`shrink-0 min-h-[36px] sm:min-h-[32px] px-3 rounded-full text-[13px] sm:text-[12px] font-medium border transition active:scale-[0.97] ${
                  active
                    ? "bg-white text-black border-white"
                    : blockedByRef
                      ? "bg-[#0c0c0e] text-[#3d3d46] border-[#18181d] cursor-not-allowed"
                      : "bg-[#111114] text-[#b4b4be] border-[#232329] hover:border-[#3b3b45]"
                }`}
              >
                {m.label}
              </button>
            );
          })}

          <button
            type="button"
            onClick={() => setProOpen((v) => !v)}
            className={`ml-auto shrink-0 min-h-[36px] sm:min-h-[32px] px-3 rounded-full text-[13px] sm:text-[12px] font-medium border inline-flex items-center gap-1.5 transition active:scale-[0.97] ${
              proOpen || proBadgeParts.length > 0
                ? "bg-[#1f1f26] text-white border-[#4c4c59]"
                : "bg-[#0e0e11] text-[#8d8d98] border-[#222228] hover:text-white"
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            Профи
            {proBadgeParts.length > 0 && (
              <span className="font-mono-tech text-[10px] px-1.5 py-0.2 rounded-full bg-white text-black">
                {proBadgeParts.join("·")}
              </span>
            )}
          </button>
        </div>

        {proOpen && (
          <div className="bg-[#0c0c0f] border border-[#222228] rounded-xl p-3 space-y-3 text-[13px] sm:text-[12px] max-h-[50dvh] overflow-y-auto">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div>
                <div className="text-[12px] text-[#7c7c88] mb-1">Качество</div>
                <div className="grid grid-cols-3 gap-1">
                  {(["1k", "2k", "4k"] as const).map((q) => {
                    const disabledQ = q !== "1k" && catalog?.upscaler_available === false;
                    return (
                      <button
                        key={q}
                        type="button"
                        disabled={disabledQ}
                        onClick={() => setQuality(q)}
                        className={`h-10 sm:h-9 rounded-lg border font-mono-tech text-[12px] font-medium transition ${
                          quality === q
                            ? "bg-white text-black border-white"
                            : "bg-black text-[#b4b4be] border-[#282830] hover:border-[#444452] disabled:opacity-35"
                        }`}
                      >
                        {q.toUpperCase()}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="text-[12px] text-[#7c7c88] mb-1">Варианты (серия)</div>
                <div className="grid grid-cols-4 gap-1">
                  {[1, 2, 3, 4].map((cnt) => (
                    <button
                      key={cnt}
                      type="button"
                      onClick={() => setBatchCount(cnt)}
                      className={`h-10 sm:h-9 rounded-lg border font-mono-tech text-[12px] font-medium transition ${
                        batchCount === cnt
                          ? "bg-white text-black border-white"
                          : "bg-black text-[#b4b4be] border-[#282830] hover:border-[#444452]"
                      }`}
                    >
                      {cnt}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="text-[12px] text-[#7c7c88] mb-1">Формат файла</div>
                <div className="grid grid-cols-2 gap-1">
                  {(
                    [
                      { id: "jpg", label: "JPG (быстро)" },
                      { id: "png", label: "PNG" },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setOutputFormat(f.id)}
                      className={`h-10 sm:h-9 rounded-lg border text-[12px] font-medium transition ${
                        outputFormat === f.id
                          ? "bg-white text-black border-white"
                          : "bg-black text-[#b4b4be] border-[#282830] hover:border-[#444452]"
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
              <label className="inline-flex items-center gap-2.5 text-[#d4d4dc] cursor-pointer select-none min-h-[32px]">
                <input
                  type="checkbox"
                  checked={reviewPrompt}
                  onChange={(e) => setReviewPrompt(e.target.checked)}
                  className="accent-white w-4 h-4 rounded"
                />
                Проверить промпт Qwen4 перед стартом
              </label>

              <label className="inline-flex items-center gap-2.5 text-[#9b9ba6] cursor-pointer select-none min-h-[32px]">
                <input
                  type="checkbox"
                  checked={fastCache}
                  onChange={(e) => setFastCache(e.target.checked)}
                  className="accent-white w-4 h-4 rounded"
                />
                Ускоренный кэш (spectrum)
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div>
                <div className="text-[12px] text-[#7c7c88] mb-1">Соотношение сторон</div>
                <select
                  value={selectedRes}
                  onChange={(e) => setSelectedRes(e.target.value)}
                  className="w-full h-11 sm:h-9 px-3 rounded-lg bg-black border border-[#282830] text-white text-[16px] sm:text-[12px]"
                >
                  <option value="auto">Авто (Qwen4)</option>
                  {(catalog?.aspect_ratios && catalog.aspect_ratios.length > 0
                    ? catalog.aspect_ratios.map((ar) => ({
                        val: `${ar.width}x${ar.height}`,
                        label: `${ar.label} (${ar.width}×${ar.height})`,
                      }))
                    : (catalog?.resolutions || []).map((r) => ({
                        val: r.label,
                        label: r.label,
                      }))
                  ).map((opt) => (
                    <option key={opt.val} value={opt.val}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div className="text-[12px] text-[#7c7c88] mb-1">Seed (опц.)</div>
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  value={seed}
                  onChange={(e) => setSeed(e.target.value)}
                  placeholder="случайный"
                  className="w-full h-11 sm:h-9 px-3 rounded-lg bg-black border border-[#282830] text-white font-mono-tech text-[16px] sm:text-[12px]"
                />
              </div>

              {hasInit && (
                <div>
                  <div className="text-[12px] text-[#7c7c88] mb-1">
                    Сила правки: <span className="font-mono-tech text-white">{strength.toFixed(2)}</span>
                  </div>
                  <input
                    type="range"
                    min={0.25}
                    max={0.95}
                    step={0.05}
                    value={strength}
                    onChange={(e) => setStrength(Number(e.target.value))}
                    className="w-full accent-white h-8"
                  />
                </div>
              )}
            </div>

            {userRole === "admin" && (
              <div className="pt-2 border-t border-[#1c1c23] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-medium text-[#d4d4dc]">
                    LoRA и веса {activeModelMeta ? `(${activeModelMeta.label})` : ""}
                  </span>
                  {selectedLoras.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedLoras([])}
                      className="text-[11px] text-[#8e8e9a] hover:text-white"
                    >
                      Сбросить на авто
                    </button>
                  )}
                </div>

                {model === "auto" ? (
                  <p className="text-[12px] text-[#7c7c88]">
                    Выбери конкретную модель выше, чтобы вручную включить LoRA и настроить их веса.
                  </p>
                ) : modeLoras.length === 0 ? (
                  <p className="text-[12px] text-[#7c7c88]">
                    Для {activeModelMeta?.label} в этом режиме LoRA не требуются.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {modeLoras.map((l) => {
                      const picked = selectedLoras.find((s) => s.id === l.id);
                      const effectiveMax =
                        hasTurboSelected && !l.is_accelerator && l.max_weight_on_turbo
                          ? Math.min(l.max_weight, l.max_weight_on_turbo)
                          : l.max_weight;
                      const displayedWeight = picked ? Math.min(picked.weight, effectiveMax) : l.default_weight;

                      return (
                        <div
                          key={l.id}
                          className={`rounded-xl border p-2.5 transition-colors ${
                            picked
                              ? "bg-[#131318] border-[#454554]"
                              : "bg-black border-[#22222a]"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => toggleLora(l.id, Math.min(l.default_weight, effectiveMax))}
                              className="flex-1 text-left min-h-[32px] flex items-center gap-2"
                            >
                              <span
                                className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 text-[10px] ${
                                  picked
                                    ? "bg-white text-black border-white font-bold"
                                    : "border-[#3c3c48] text-transparent"
                                }`}
                              >
                                ✓
                              </span>
                              <span className={picked ? "text-white font-medium" : "text-[#a1a1ad]"}>
                                {l.label_ru}
                              </span>
                            </button>
                            {picked && (
                              <span className="font-mono-tech text-[12px] text-white shrink-0 px-1.5 py-0.5 rounded bg-black border border-[#2a2a34]">
                                {displayedWeight.toFixed(2)}
                              </span>
                            )}
                          </div>

                          {picked && (
                            <div className="mt-2 pt-2 border-t border-[#22222b] flex items-center gap-3">
                              <span className="font-mono-tech text-[11px] text-[#7c7c88]">
                                {l.min_weight.toFixed(1)}
                              </span>
                              <input
                                type="range"
                                aria-label={`Вес LoRA ${l.label_ru}`}
                                min={l.min_weight}
                                max={effectiveMax}
                                step={0.05}
                                value={displayedWeight}
                                onChange={(e) => updateLoraWeight(l.id, Number(e.target.value))}
                                className="flex-1 accent-white h-7"
                              />
                              <span className="font-mono-tech text-[11px] text-[#7c7c88]">
                                {effectiveMax.toFixed(2)}
                              </span>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {(hasRefs || hasInit) && (
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-0.5">
            {hasRefs &&
              attachments.refs.map((file, idx) => (
                <div
                  key={`${file.name}-${idx}`}
                  className="relative shrink-0 h-14 pl-1.5 pr-2.5 rounded-xl bg-[#121216] border border-[#272730] flex items-center gap-2"
                >
                  {refPreviews[idx] && (
                    <img
                      src={refPreviews[idx]}
                      alt={`Реф ${idx + 1}`}
                      className="w-10 h-10 rounded-lg object-cover shrink-0 bg-black"
                    />
                  )}
                  <span className="text-[12px] text-[#d4d4dc] whitespace-nowrap">Реф {idx + 1}</span>
                  <button
                    type="button"
                    aria-label={`Удалить референс ${idx + 1}`}
                    onClick={() =>
                      onAttachmentsChange({
                        ...attachments,
                        refs: attachments.refs.filter((_, i) => i !== idx),
                      })
                    }
                    className="w-6 h-6 rounded-full bg-[#24242c] flex items-center justify-center text-[#c7c7d1] hover:text-white"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}

            {hasInit && attachments.initImage && (
              <div className="flex items-center gap-2 flex-wrap">
                <div className="h-12 pl-1.5 pr-2.5 rounded-xl bg-[#121216] border border-[#272730] inline-flex items-center gap-2 text-[12px]">
                  {initPreview && (
                    <img
                      src={initPreview}
                      alt="Исходное фото"
                      className="w-9 h-9 rounded-lg object-cover shrink-0 bg-black"
                    />
                  )}
                  <span className="text-white">Фото</span>
                  <button
                    type="button"
                    aria-label="Убрать фото"
                    onClick={() =>
                      onAttachmentsChange({
                        attachMode: "refs",
                        refs: [],
                        initImage: null,
                        maskImage: null,
                      })
                    }
                    className="w-6 h-6 rounded-full bg-[#24242c] flex items-center justify-center text-[#c7c7d1] hover:text-white"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={onOpenMaskEditor}
                  className={`min-h-[42px] px-3 rounded-xl border text-[12px] inline-flex items-center gap-1.5 active:scale-[0.97] ${
                    attachments.maskImage
                      ? "bg-[#2a0f18] border-[#7a2038] text-[#fda4af]"
                      : "bg-[#141418] border-[#2c2c35] text-white"
                  }`}
                >
                  <Brush className="w-3.5 h-3.5" />
                  {attachments.maskImage ? "Изменить маску" : "Нарисовать маску"}
                </button>

                <button
                  type="button"
                  onClick={() => maskInputRef.current?.click()}
                  className="min-h-[42px] px-3 rounded-xl bg-[#111114] border border-[#26262e] text-[#b4b4be] text-[12px] inline-flex items-center gap-1.5 hover:text-white"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Файл маски
                </button>

                {attachments.maskImage && (
                  <button
                    type="button"
                    onClick={() => onAttachmentsChange({ ...attachments, maskImage: null })}
                    className="min-h-[36px] px-2 text-[12px] text-[#8e8e9a] hover:text-[#fb7185]"
                  >
                    Сбросить маску
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {localError && <div className="text-[12px] text-[#fb7185]">{localError}</div>}

        <form onSubmit={handleSubmit} className="flex items-end gap-2">
          <div className="flex items-center gap-1.5 shrink-0 pb-0.5">
            <button
              type="button"
              disabled={disabled || compressing || (hasRefs && attachments.refs.length >= 3)}
              onClick={() => refsInputRef.current?.click()}
              title="Прикрепить референсы (до 3)"
              aria-label="Прикрепить референсы"
              className={`w-11 h-11 rounded-xl border flex items-center justify-center transition active:scale-95 disabled:opacity-40 ${
                hasRefs
                  ? "bg-white text-black border-white"
                  : "bg-[#111114] text-[#b4b4be] border-[#232329] hover:text-white"
              }`}
            >
              <ImagePlus className="w-4.5 h-4.5" />
            </button>

            <button
              type="button"
              disabled={disabled || compressing}
              onClick={() => initInputRef.current?.click()}
              title="Фото для правки / маски (Inpaint / Img2Img)"
              aria-label="Фото или маска"
              className={`w-11 h-11 rounded-xl border flex items-center justify-center transition active:scale-95 disabled:opacity-40 ${
                hasInit
                  ? "bg-white text-black border-white"
                  : "bg-[#111114] text-[#b4b4be] border-[#232329] hover:text-white"
              }`}
            >
              <Layers className="w-4.5 h-4.5" />
            </button>
          </div>

          <input
            ref={refsInputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={handleRefsSelected}
          />
          <input
            ref={initInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={handleInitSelected}
          />
          <input
            ref={maskInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={handleMaskFileSelected}
          />

          <textarea
            ref={textareaRef}
            rows={1}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleSubmit(e as unknown as FormEvent);
              }
            }}
            disabled={disabled}
            placeholder={
              compressing
                ? "Сжимаем фото..."
                : hasRefs
                  ? "Опиши, что изменить с опорой на референсы..."
                  : hasInit
                    ? attachments.maskImage
                      ? "Опиши, что должно появиться в зоне маски..."
                      : "Опиши, как переработать это фото..."
                    : "Опиши картинку на русском или английском..."
            }
            className="flex-1 min-h-[44px] max-h-32 py-2.5 px-3.5 rounded-xl bg-[#111114] border border-[#25252c] text-[16px] sm:text-[15px] leading-snug text-white placeholder:text-[#5c5c68] resize-none focus:outline-none focus:border-[#4e4e5c]"
          />

          <button
            type="submit"
            disabled={disabled || compressing || !prompt.trim()}
            aria-label="Сгенерировать"
            className="shrink-0 w-11 h-11 rounded-xl bg-white text-black flex items-center justify-center hover:bg-[#e4e4e7] active:scale-95 transition disabled:opacity-30"
          >
            <ArrowUp className="w-5 h-5" />
          </button>
        </form>
      </div>
    </div>
  );
}
