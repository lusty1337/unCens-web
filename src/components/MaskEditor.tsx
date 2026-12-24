import { useEffect, useRef, useState, type PointerEvent } from "react";
import { Brush, Check, Eraser, FlipHorizontal2, Hand, RotateCcw, Trash2, X, ZoomIn, ZoomOut } from "lucide-react";

interface Props {
  imageFile: File;
  initialMask?: File | null;
  onApply: (maskFile: File) => void;
  onClose: () => void;
}

const MAX_UNDO = 20;

export function MaskEditor({ imageFile, initialMask, onApply, onClose }: Props) {
  const [imgSize, setImgSize] = useState<{ w: number; h: number } | null>(null);
  const [imageUrl, setImageUrl] = useState<string>("");
  const [tool, setTool] = useState<"brush" | "eraser" | "pan">("brush");
  const [brushSize, setBrushSize] = useState(44);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [undoCount, setUndoCount] = useState(0);
  const [hint, setHint] = useState<string | null>(null);

  const maskCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const lastPtRef = useRef<{ x: number; y: number } | null>(null);
  const lastPanClientRef = useRef<{ x: number; y: number } | null>(null);
  const historyRef = useRef<ImageData[]>([]);

  useEffect(() => {
    const url = URL.createObjectURL(imageFile);
    setImageUrl(url);
    const img = new Image();
    img.onload = () => {
      setImgSize({ w: img.naturalWidth, h: img.naturalHeight });
    };
    img.src = url;
    return () => URL.revokeObjectURL(url);
  }, [imageFile]);

  useEffect(() => {
    if (!imgSize || !initialMask || !maskCanvasRef.current) return;
    const url = URL.createObjectURL(initialMask);
    const img = new Image();
    img.onload = () => {
      const canvas = maskCanvasRef.current;
      if (!canvas) return;
      const tmp = document.createElement("canvas");
      tmp.width = canvas.width;
      tmp.height = canvas.height;
      const tctx = tmp.getContext("2d", { willReadFrequently: true });
      const ctx = canvas.getContext("2d");
      if (!tctx || !ctx) return;
      tctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const src = tctx.getImageData(0, 0, canvas.width, canvas.height);
      const out = ctx.createImageData(canvas.width, canvas.height);
      for (let i = 0; i < src.data.length; i += 4) {
        if (src.data[i] > 127) {
          out.data[i] = 244;
          out.data[i + 1] = 63;
          out.data[i + 2] = 94;
          out.data[i + 3] = 184;
        }
      }
      ctx.putImageData(out, 0, 0);
      URL.revokeObjectURL(url);
    };
    img.onerror = () => URL.revokeObjectURL(url);
    img.src = url;
  }, [imgSize, initialMask]);

  function pushSnapshot() {
    const canvas = maskCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    const snap = ctx.getImageData(0, 0, canvas.width, canvas.height);
    historyRef.current.push(snap);
    if (historyRef.current.length > MAX_UNDO) {
      historyRef.current.shift();
    }
    setUndoCount(historyRef.current.length);
  }

  function getCanvasPoint(e: PointerEvent<HTMLCanvasElement>): { x: number; y: number } | null {
    const canvas = maskCanvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  }

  function drawSegment(from: { x: number; y: number }, to: { x: number; y: number }) {
    const canvas = maskCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const scaleRadius = Math.max(4, (brushSize / 600) * Math.max(canvas.width, canvas.height));
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = scaleRadius;
    if (tool === "eraser") {
      ctx.globalCompositeOperation = "destination-out";
      ctx.strokeStyle = "rgba(0,0,0,1)";
    } else {
      ctx.globalCompositeOperation = "source-over";
      ctx.strokeStyle = "rgba(244, 63, 94, 0.72)";
    }
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    ctx.restore();
  }

  function handlePointerDown(e: PointerEvent<HTMLCanvasElement>) {
    // игнорируем второе касание, чтобы мультитач не оставлял лишнюю полосу через всю маску
    if (activePointerIdRef.current !== null) return;
    activePointerIdRef.current = e.pointerId;
    e.currentTarget.setPointerCapture(e.pointerId);
    setHint(null);

    if (tool === "pan") {
      lastPanClientRef.current = { x: e.clientX, y: e.clientY };
      return;
    }

    const pt = getCanvasPoint(e);
    if (!pt) return;
    pushSnapshot();
    lastPtRef.current = pt;
    drawSegment(pt, { x: pt.x + 0.1, y: pt.y + 0.1 });
  }

  function handlePointerMove(e: PointerEvent<HTMLCanvasElement>) {
    if (activePointerIdRef.current !== e.pointerId) return;
    if (tool === "pan") {
      if (!lastPanClientRef.current) return;
      const dx = e.clientX - lastPanClientRef.current.x;
      const dy = e.clientY - lastPanClientRef.current.y;
      lastPanClientRef.current = { x: e.clientX, y: e.clientY };
      setPan((p) => ({ x: p.x + dx, y: p.y + dy }));
      return;
    }
    const pt = getCanvasPoint(e);
    if (!pt || !lastPtRef.current) return;
    drawSegment(lastPtRef.current, pt);
    lastPtRef.current = pt;
  }

  function handlePointerUp(e: PointerEvent<HTMLCanvasElement>) {
    if (activePointerIdRef.current !== e.pointerId) return;
    activePointerIdRef.current = null;
    lastPtRef.current = null;
    lastPanClientRef.current = null;
  }

  function handleUndo() {
    const canvas = maskCanvasRef.current;
    const snap = historyRef.current.pop();
    setUndoCount(historyRef.current.length);
    if (!canvas || !snap) return;
    const ctx = canvas.getContext("2d");
    ctx?.putImageData(snap, 0, 0);
  }

  function handleClear() {
    const canvas = maskCanvasRef.current;
    if (!canvas) return;
    pushSnapshot();
    const ctx = canvas.getContext("2d");
    ctx?.clearRect(0, 0, canvas.width, canvas.height);
  }

  function handleInvert() {
    const canvas = maskCanvasRef.current;
    if (!canvas) return;
    pushSnapshot();
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const d = imgData.data;
    for (let i = 0; i < d.length; i += 4) {
      const painted = d[i + 3] > 20;
      if (painted) {
        d[i + 3] = 0;
      } else {
        d[i] = 244;
        d[i + 1] = 63;
        d[i + 2] = 94;
        d[i + 3] = 184;
      }
    }
    ctx.putImageData(imgData, 0, 0);
  }

  async function handleExportMask() {
    const src = maskCanvasRef.current;
    if (!src) return;
    const srcCtx = src.getContext("2d", { willReadFrequently: true });
    if (!srcCtx) return;

    const srcData = srcCtx.getImageData(0, 0, src.width, src.height);
    const s = srcData.data;
    let paintedPixels = 0;
    const out = document.createElement("canvas");
    out.width = src.width;
    out.height = src.height;
    const outCtx = out.getContext("2d");
    if (!outCtx) return;
    const outData = outCtx.createImageData(src.width, src.height);
    const o = outData.data;

    for (let i = 0; i < s.length; i += 4) {
      const painted = s[i + 3] > 20;
      if (painted) paintedPixels++;
      const v = painted ? 255 : 0;
      o[i] = v;
      o[i + 1] = v;
      o[i + 2] = v;
      o[i + 3] = 255;
    }
    if (paintedPixels === 0) {
      setHint("Сначала закрасьте область на фото");
      return;
    }
    outCtx.putImageData(outData, 0, 0);

    const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, "image/png"));
    if (!blob) return;
    onApply(new File([blob], "mask.png", { type: "image/png" }));
  }

  return (
    <div className="fixed inset-0 z-50 bg-black flex flex-col h-[100dvh]">
      <header className="shrink-0 pt-[env(safe-area-inset-top)] border-b border-[#1f1f26]">
        <div className="h-14 px-3.5 flex items-center justify-between">
          <button
            type="button"
            onClick={onClose}
            className="h-10 px-3 rounded-xl bg-[#141418] text-[#c7c7d1] text-[13px] inline-flex items-center gap-1.5 active:scale-95"
          >
            <X className="w-4 h-4" />
            Закрыть
          </button>
          <span className="text-[13px] font-medium text-white">
            {zoom > 1 ? `Масштаб ${Math.round(zoom * 100)}%` : "Закрась зону правки"}
          </span>
          <button
            type="button"
            onClick={handleExportMask}
            className="h-10 px-4 rounded-xl bg-white text-black font-semibold text-[13px] inline-flex items-center gap-1.5 active:scale-95"
          >
            <Check className="w-4 h-4" />
            Готово
          </button>
        </div>
      </header>

      {hint && (
        <div className="bg-[#241b08] border-b border-[#523c0e] text-[#fcd34d] text-[12px] text-center py-1.5">
          {hint}
        </div>
      )}

      <div className="flex-1 overflow-hidden flex items-center justify-center p-4 bg-[#050507]">
        {imgSize && (
          <div
            className="relative inline-block origin-center"
            style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
          >
            <img
              src={imageUrl}
              alt="Исходное фото"
              draggable={false}
              className="block max-w-[90vw] max-h-[65vh] select-none pointer-events-none rounded-lg"
            />
            <canvas
              ref={maskCanvasRef}
              width={imgSize.w}
              height={imgSize.h}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              style={{ touchAction: "none" }}
              className={`absolute inset-0 w-full h-full rounded-lg ${
                tool === "pan" ? "cursor-grab active:cursor-grabbing" : "cursor-crosshair"
              }`}
            />
          </div>
        )}
      </div>

      <footer className="shrink-0 border-t border-[#1f1f26] bg-[#09090b] px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] space-y-3">
        <div className="max-w-lg mx-auto flex items-center gap-3">
          <span className="text-[12px] text-[#8e8e98] shrink-0">Кисть</span>
          <input
            type="range"
            min={10}
            max={120}
            value={brushSize}
            onChange={(e) => setBrushSize(Number(e.target.value))}
            className="flex-1 accent-white"
          />
          <span className="font-mono-tech text-[12px] text-[#a1a1ad] w-8 text-right">{brushSize}</span>
        </div>

        <div className="max-w-lg mx-auto flex items-center justify-between gap-1.5 flex-wrap">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setTool("brush")}
              className={`h-9 px-2.5 rounded-lg text-[12px] inline-flex items-center gap-1 border ${
                tool === "brush"
                  ? "bg-white text-black border-white font-medium"
                  : "bg-[#131317] text-[#a1a1ad] border-[#26262f]"
              }`}
            >
              <Brush className="w-3.5 h-3.5" />
              Кисть
            </button>
            <button
              type="button"
              onClick={() => setTool("eraser")}
              className={`h-9 px-2.5 rounded-lg text-[12px] inline-flex items-center gap-1 border ${
                tool === "eraser"
                  ? "bg-white text-black border-white font-medium"
                  : "bg-[#131317] text-[#a1a1ad] border-[#26262f]"
              }`}
            >
              <Eraser className="w-3.5 h-3.5" />
              Ластик
            </button>
            <button
              type="button"
              onClick={() => setTool("pan")}
              className={`h-9 px-2.5 rounded-lg text-[12px] inline-flex items-center gap-1 border ${
                tool === "pan"
                  ? "bg-white text-black border-white font-medium"
                  : "bg-[#131317] text-[#a1a1ad] border-[#26262f]"
              }`}
            >
              <Hand className="w-3.5 h-3.5" />
              Двигать
            </button>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={undoCount === 0}
              onClick={handleUndo}
              title="Отменить"
              className="w-9 h-9 rounded-lg bg-[#131317] border border-[#26262f] text-[#c7c7d1] flex items-center justify-center disabled:opacity-30"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleInvert}
              title="Инвертировать маску"
              className="w-9 h-9 rounded-lg bg-[#131317] border border-[#26262f] text-[#c7c7d1] flex items-center justify-center"
            >
              <FlipHorizontal2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                setZoom((z) => {
                  const next = Math.max(1, Number((z - 0.25).toFixed(2)));
                  if (next === 1) setPan({ x: 0, y: 0 });
                  return next;
                });
              }}
              title="Отдалить"
              className="w-9 h-9 rounded-lg bg-[#131317] border border-[#26262f] text-[#c7c7d1] flex items-center justify-center"
            >
              <ZoomOut className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(2.5, Number((z + 0.25).toFixed(2))))}
              title="Приблизить"
              className="w-9 h-9 rounded-lg bg-[#131317] border border-[#26262f] text-[#c7c7d1] flex items-center justify-center"
            >
              <ZoomIn className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleClear}
              title="Очистить"
              className="w-9 h-9 rounded-lg bg-[#131317] border border-[#26262f] text-[#fb7185] flex items-center justify-center"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
