// сжимаем фото с камеры телефона до 1024px jpeg, чтобы не гнать по 8 мб через мобильный туннель
export async function compressImageFile(
  file: File,
  maxSide = 1024,
  quality = 0.82,
): Promise<File> {
  if (!file.type.startsWith("image/")) {
    return file;
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Не удалось прочитать изображение"));
      el.src = url;
    });
    const ratio = Math.min(1, maxSide / Math.max(img.width, img.height));
    const width = Math.max(16, Math.round(img.width * ratio));
    const height = Math.max(16, Math.round(img.height * ratio));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(img, 0, 0, width, height);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), "image/jpeg", quality),
    );
    if (!blob) return file;
    const baseName = file.name.replace(/\.[^.]+$/, "") || "image";
    return new File([blob], `${baseName}.jpg`, { type: "image/jpeg" });
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function readBlobPrefix(blob: Blob, bytes: number): Promise<Uint8Array> {
  const slice = blob.slice(0, bytes);
  if (typeof slice.arrayBuffer === "function") {
    return new Uint8Array(await slice.arrayBuffer());
  }
  const buf = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error("FileReader error"));
    reader.readAsArrayBuffer(slice);
  });
  return new Uint8Array(buf);
}

export async function isValidPngBlob(blob: Blob): Promise<boolean> {
  if (blob.size < 8) return false;
  const header = await readBlobPrefix(blob, 8);
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  return sig.every((b, idx) => header[idx] === b);
}

export async function isValidJpegBlob(blob: Blob): Promise<boolean> {
  if (blob.size < 3) return false;
  const header = await readBlobPrefix(blob, 3);
  return header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff;
}

export async function isValidImageBlob(blob: Blob): Promise<boolean> {
  return (await isValidPngBlob(blob)) || (await isValidJpegBlob(blob));
}
