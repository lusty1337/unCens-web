import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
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
  catalog: ModelsCatalog | null;
  disabled: boolean;
  attachments: ComposerAttachmentState;
  onAttachmentsChange: (next: ComposerAttachmentState) => void;
  onOpenMaskEditor: () => void;
  onSubmit: (payload: {
    prompt: string;
    model: string;
    reviewPrompt: boolean;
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
  const [selectedLoras, setSelectedLoras] = useState<LoraSelection[]>([]);
  const [strength, setStrength] = useState(0.75);
  const [seed, setSeed] = useState("");
  const [fastCache, setFastCache] = useState(false);
  const [compressing, setCompressing] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const refsInputRef = useRef<HTMLInputElement>(null);
  const initInputRef = useRef<HTMLInputElement>(null);
  const maskInputRef = useRef<HTMLInputElement>(null);

  const hasRefs = attachments.attachMode === "refs" && attachments.refs.length > 0;
  const hasInit = attachments.attachMode === "init" && attachments.initImage !== null;
  const activeModelMeta = catalog?.models.find((m) => m.id === model) || null;

  useEffect(() => {
    // при подстановке референса из результата ("Как реф") автоматически уводим несовместимые krea2/flux3 на Авто
    if (hasRefs && (model === "krea2" || model === "flux3")) {
      setModel("auto");
      setSelectedLoras([]);
    }
  }, [hasRefs, model]);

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

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!prompt.trim() || disabled || compressing) return;
    setLocalError(null);

    let overrides: Record<string, unknown> | null = null;
    if (proOpen) {
      overrides = {};
      if (selectedRes !== "auto") {
        const [w, h] = selectedRes.split("x").map(Number);
        if (w && h) {
          overrides.width = w;
          overrides.height = h;
        }
      }
      if (selectedLoras.length > 0 && model !== "auto") {
        overrides.loras = selectedLoras;
      }
      if (hasInit) {
        overrides.strength = strength;
      }
      if (seed.trim()) {
        const parsed = Number(seed.trim());
        if (Number.isInteger(parsed) && parsed >= 0) {
          overrides.seed = parsed;
        }
      }
      if (fastCache) {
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
      overrides,
    });
    if (ok) {
      setPrompt("");
    }
  }

  return (
    <div className="border-t border-[#1d1d22] bg-[#060608]/95 backdrop-blur-md px-3 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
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
                className={`shrink-0 h-8 px-3 rounded-full text-[12px] font-medium border transition-colors ${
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
            className={`ml-auto shrink-0 h-8 px-2.5 rounded-full text-[12px] font-medium border inline-flex items-center gap-1.5 transition-colors ${
              proOpen
                ? "bg-[#1f1f26] text-white border-[#4c4c59]"
                : "bg-[#0e0e11] text-[#8d8d98] border-[#222228] hover:text-white"
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            Профи
          </button>
        </div>

        {proOpen && (
          <div className="bg-[#0c0c0f] border border-[#222228] rounded-xl p-3 space-y-3 text-[12px]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex items-center gap-2 text-[#d4d4dc] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={reviewPrompt}
                  onChange={(e) => setReviewPrompt(e.target.checked)}
                  className="accent-white w-4 h-4 rounded"
                />
                Проверить промпт Qwen4 перед стартом
              </label>

              <label className="inline-flex items-center gap-2 text-[#9b9ba6] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={fastCache}
                  onChange={(e) => setFastCache(e.target.checked)}
                  className="accent-white w-4 h-4 rounded"
                />
                Ускоренный кэш (spectrum)
              </label>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              <div>
                <div className="text-[#7c7c88] mb-1">Размер</div>
                <select
                  value={selectedRes}
                  onChange={(e) => setSelectedRes(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-lg bg-black border border-[#282830] text-white text-[12px]"
                >
                  <option value="auto">Авто (Qwen4)</option>
                  {(catalog?.resolutions || []).map((r) => (
                    <option key={r.label} value={r.label}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div className="text-[#7c7c88] mb-1">Seed (опц.)</div>
                <input
                  type="number"
                  min={0}
                  value={seed}
                  onChange={(e) => setSeed(e.target.value)}
                  placeholder="случайный"
                  className="w-full h-9 px-2.5 rounded-lg bg-black border border-[#282830] text-white font-mono-tech text-[12px]"
                />
              </div>

              {hasInit && (
                <div>
                  <div className="text-[#7c7c88] mb-1">Сила правки: {strength.toFixed(2)}</div>
                  <input
                    type="range"
                    min={0.25}
                    max={0.95}
                    step={0.05}
                    value={strength}
                    onChange={(e) => setStrength(Number(e.target.value))}
                    className="w-full accent-white mt-1.5"
                  />
                </div>
              )}
            </div>

            {activeModelMeta && activeModelMeta.loras.length > 0 && (
              <div>
                <div className="text-[#7c7c88] mb-1.5">LoRA для {activeModelMeta.label}</div>
                <div className="flex flex-wrap gap-1.5">
                  {activeModelMeta.loras.map((l) => {
                    const checked = selectedLoras.some((s) => s.id === l.id);
                    return (
                      <button
                        key={l.id}
                        type="button"
                        onClick={() => toggleLora(l.id, l.default_weight)}
                        className={`px-2.5 py-1 rounded-lg border text-[11px] transition-colors ${
                          checked
                            ? "bg-white text-black border-white font-medium"
                            : "bg-black text-[#a1a1ad] border-[#26262e]"
                        }`}
                      >
                        {l.label_ru}
                      </button>
                    );
                  })}
                </div>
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
                  className="relative shrink-0 h-14 px-2.5 rounded-xl bg-[#121216] border border-[#272730] flex items-center gap-2"
                >
                  <span className="text-[11px] text-[#d4d4dc] max-w-[110px] truncate">
                    Реф {idx + 1}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      onAttachmentsChange({
                        ...attachments,
                        refs: attachments.refs.filter((_, i) => i !== idx),
                      })
                    }
                    className="w-5 h-5 rounded-full bg-[#24242c] flex items-center justify-center text-[#c7c7d1] hover:text-white"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ))}

            {hasInit && attachments.initImage && (
              <div className="flex items-center gap-2 flex-wrap">
                <div className="h-10 px-3 rounded-xl bg-[#121216] border border-[#272730] inline-flex items-center gap-2 text-[12px]">
                  <span className="text-white">Фото</span>
                  <span className="text-[#7c7c88] max-w-[100px] truncate">{attachments.initImage.name}</span>
                  <button
                    type="button"
                    onClick={() =>
                      onAttachmentsChange({
                        attachMode: "refs",
                        refs: [],
                        initImage: null,
                        maskImage: null,
                      })
                    }
                    className="text-[#8e8e9a] hover:text-white"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={onOpenMaskEditor}
                  className={`h-10 px-3 rounded-xl border text-[12px] inline-flex items-center gap-1.5 ${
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
                  className="h-10 px-3 rounded-xl bg-[#111114] border border-[#26262e] text-[#b4b4be] text-[12px] inline-flex items-center gap-1.5 hover:text-white"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Файл маски
                </button>

                {attachments.maskImage && (
                  <button
                    type="button"
                    onClick={() => onAttachmentsChange({ ...attachments, maskImage: null })}
                    className="text-[11px] text-[#8e8e9a] hover:text-[#fb7185]"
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
          <div className="flex items-center gap-1 shrink-0 pb-1">
            <button
              type="button"
              disabled={disabled || compressing || (hasRefs && attachments.refs.length >= 3)}
              onClick={() => refsInputRef.current?.click()}
              title="Прикрепить референсы (до 3)"
              className={`w-10 h-10 rounded-xl border flex items-center justify-center transition-colors disabled:opacity-40 ${
                hasRefs
                  ? "bg-white text-black border-white"
                  : "bg-[#111114] text-[#b4b4be] border-[#232329] hover:text-white"
              }`}
            >
              <ImagePlus className="w-4 h-4" />
            </button>

            <button
              type="button"
              disabled={disabled || compressing}
              onClick={() => initInputRef.current?.click()}
              title="Фото для правки / маски (Inpaint / Img2Img)"
              className={`w-10 h-10 rounded-xl border flex items-center justify-center transition-colors disabled:opacity-40 ${
                hasInit
                  ? "bg-white text-black border-white"
                  : "bg-[#111114] text-[#b4b4be] border-[#232329] hover:text-white"
              }`}
            >
              <Layers className="w-4 h-4" />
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
            className="flex-1 min-h-[44px] max-h-32 py-2.5 px-3.5 rounded-xl bg-[#111114] border border-[#25252c] text-[15px] text-white placeholder:text-[#5c5c68] resize-none focus:outline-none focus:border-[#4e4e5c]"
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
