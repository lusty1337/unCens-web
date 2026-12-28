import { useEffect, useMemo, useState } from "react";
import { Brush, Check, Copy, Download, ImagePlus, Maximize2, Trash2, X } from "lucide-react";
import type { GalleryItem } from "../utils/galleryDb";

interface Props {
  items: GalleryItem[];
  onClose: () => void;
  onDeleteItem: (id: string) => void;
  onClearAll: () => void;
  onUseAsRef: (blob: Blob, mimeType: string) => void;
  onUseForMask: (blob: Blob, mimeType: string) => void;
  onUpscale: (blob: Blob, mimeType: string, target: "2k" | "4k", originalPrompt: string | null) => void;
  onCopyText: (text: string) => Promise<boolean>;
}

function formatDateTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString("ru-RU", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export function GalleryModal({
  items,
  onClose,
  onDeleteItem,
  onClearAll,
  onUseAsRef,
  onUseForMask,
  onUpscale,
  onCopyText,
}: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const urlMap = useMemo(() => {
    const map = new Map<string, string>();
    if (typeof URL.createObjectURL !== "function") return map;
    for (const item of items) {
      map.set(item.id, URL.createObjectURL(item.blob));
    }
    return map;
  }, [items]);

  useEffect(() => {
    return () => {
      urlMap.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [urlMap]);

  const selected = items.find((i) => i.id === selectedId) || null;
  const selectedUrl = selected ? urlMap.get(selected.id) || "" : "";

  function downloadItem(item: GalleryItem) {
    const url = urlMap.get(item.id);
    if (!url) return;
    const ext = item.mimeType === "image/jpeg" ? "jpg" : "png";
    const a = document.createElement("a");
    a.href = url;
    a.download = `uncens_${item.modelId}_${item.createdAt}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/95 backdrop-blur-sm flex flex-col">
      <div className="shrink-0 pt-[env(safe-area-inset-top)] border-b border-[#1d1d24] px-4 h-14 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[15px] font-semibold text-white truncate">
            Локальная галерея ({items.length})
          </div>
          <div className="text-[11px] text-[#7c7c88]">
            Хранится только в этом браузере, на сервере ничего не остаётся
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {items.length > 0 && !selected && (
            <button
              type="button"
              onClick={onClearAll}
              className="h-9 px-3 rounded-xl bg-[#1a0d12] border border-[#4a1826] text-[12px] text-[#fda4af] hover:text-white"
            >
              Очистить
            </button>
          )}
          <button
            type="button"
            onClick={() => (selected ? setSelectedId(null) : onClose())}
            aria-label="Закрыть галерею"
            className="w-9 h-9 rounded-xl bg-[#141418] border border-[#262630] flex items-center justify-center text-[#c7c7d1] hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-3.5 sm:p-4">
        {selected ? (
          <div className="max-w-2xl mx-auto space-y-3">
            <div className="rounded-2xl overflow-hidden bg-[#0a0a0c] border border-[#22222a]">
              <img
                src={selectedUrl}
                alt="Сохранённое изображение"
                className="w-full max-h-[55dvh] object-contain mx-auto"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => downloadItem(selected)}
                className="flex-1 min-w-[140px] h-11 px-4 rounded-xl bg-white text-black font-semibold text-[13px] inline-flex items-center justify-center gap-1.5"
              >
                <Download className="w-4 h-4" />
                Скачать {selected.mimeType === "image/jpeg" ? "JPG" : "PNG"}
              </button>
              <button
                type="button"
                onClick={() => {
                  onUpscale(selected.blob, selected.mimeType, "2k", selected.originalPrompt);
                  onClose();
                }}
                className="h-11 px-3 rounded-xl bg-[#141419] border border-[#2a2a34] text-[12px] text-[#e4e4ea] inline-flex items-center gap-1.5"
              >
                <Maximize2 className="w-3.5 h-3.5" />
                2K
              </button>
              <button
                type="button"
                onClick={() => {
                  onUpscale(selected.blob, selected.mimeType, "4k", selected.originalPrompt);
                  onClose();
                }}
                className="h-11 px-3 rounded-xl bg-[#141419] border border-[#2a2a34] text-[12px] text-[#e4e4ea] inline-flex items-center gap-1.5"
              >
                <Maximize2 className="w-3.5 h-3.5" />
                4K
              </button>
              <button
                type="button"
                onClick={() => {
                  onUseAsRef(selected.blob, selected.mimeType);
                  onClose();
                }}
                className="h-11 px-3 rounded-xl bg-[#121216] border border-[#272730] text-[12px] text-[#d4d4dc] inline-flex items-center gap-1.5"
              >
                <ImagePlus className="w-3.5 h-3.5" />
                Как реф
              </button>
              <button
                type="button"
                onClick={() => {
                  onUseForMask(selected.blob, selected.mimeType);
                  onClose();
                }}
                className="h-11 px-3 rounded-xl bg-[#121216] border border-[#272730] text-[12px] text-[#d4d4dc] inline-flex items-center gap-1.5"
              >
                <Brush className="w-3.5 h-3.5" />
                Маска
              </button>
              <button
                type="button"
                aria-label="Удалить из галереи"
                onClick={() => {
                  onDeleteItem(selected.id);
                  setSelectedId(null);
                }}
                className="h-11 w-11 rounded-xl bg-[#1a0d12] border border-[#4a1826] text-[#fda4af] inline-flex items-center justify-center"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>

            <div className="text-[12px] font-mono-tech text-[#8e8e98] flex flex-wrap items-center justify-between gap-2 px-1">
              <span>
                {selected.modelId} · {selected.width}×{selected.height} · {selected.quality.toUpperCase()} · seed={selected.seed}
              </span>
              <span>{formatDateTime(selected.createdAt)}</span>
            </div>

            {selected.originalPrompt && (
              <div className="bg-[#0b0b0e] border border-[#202027] rounded-xl p-3 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] text-[#a1a1ad]">Ваш промпт</span>
                  <button
                    type="button"
                    onClick={async () => {
                      const ok = await onCopyText(selected.originalPrompt!);
                      if (ok) {
                        setCopied(true);
                        setTimeout(() => setCopied(false), 1600);
                      }
                    }}
                    className="h-8 px-2.5 rounded-lg bg-[#15151b] border border-[#292933] text-[12px] text-white inline-flex items-center gap-1"
                  >
                    {copied ? <Check className="w-3.5 h-3.5 text-[#86efac]" /> : <Copy className="w-3.5 h-3.5" />}
                    {copied ? "Скопировано" : "Копировать"}
                  </button>
                </div>
                <p className="text-[13px] text-[#ececf1] whitespace-pre-wrap break-words leading-relaxed">
                  {selected.originalPrompt}
                </p>
              </div>
            )}

            <button
              type="button"
              onClick={() => setSelectedId(null)}
              className="w-full h-10 rounded-xl bg-[#121216] border border-[#25252e] text-[13px] text-[#b4b4be]"
            >
              Назад к сетке
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center text-[#7c7c88] py-16 gap-2">
            <div className="text-[14px] text-[#c7c7d1]">Галерея пока пуста</div>
            <div className="text-[12px] max-w-xs">
              Сгенерированные картинки будут автоматически сохраняться здесь на твоём устройстве.
            </div>
          </div>
        ) : (
          <div className="max-w-3xl mx-auto grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5">
            {items.map((item) => {
              const u = urlMap.get(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedId(item.id)}
                  className="group relative aspect-[3/4] rounded-xl overflow-hidden bg-[#101014] border border-[#23232c] text-left focus:outline-none focus:border-white"
                >
                  {u && (
                    <img
                      src={u}
                      alt={item.originalPrompt || item.modelId}
                      className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform"
                    />
                  )}
                  <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/50 to-transparent p-2 pt-6">
                    <div className="font-mono-tech text-[10px] text-[#d4d4dc] truncate">
                      {item.modelId} · {item.quality.toUpperCase()}
                    </div>
                    {item.originalPrompt && (
                      <div className="text-[11px] text-[#9b9ba6] truncate">{item.originalPrompt}</div>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
