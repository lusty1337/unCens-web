import type {
  AdminQueueJob,
  AdminUserItem,
  GpuStatus,
  InviteItem,
  JobStatusEvent,
  ModelsCatalog,
  UserProfile,
} from "../types";
import { isValidImageBlob } from "../utils/image";

interface RuntimeConfig {
  apiBase?: string;
  localPort?: number;
  gistId?: string;
  gistUser?: string;
  gistFile?: string;
}

declare global {
  interface Window {
    UNCENS_CONFIG?: RuntimeConfig;
  }
}

const TOKEN_STORAGE_KEY = "uncens_auth_token";
const RETRYABLE_TUNNEL_STATUSES = new Set([404, 502, 503, 504, 530]);

let cachedBaseUrl: string | null = null;

export function resetResolvedBaseForTest(): void {
  cachedBaseUrl = null;
}

export function getAuthToken(): string | null {
  return localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function setAuthToken(token: string | null): void {
  if (token) {
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  }
}

export function buildTunnelHeaders(baseUrl: string): Record<string, string> {
  // заголовок нужен только на доменах pinggy, чтобы мобильные браузеры не ловили html-заглушку
  if (/pinggy/i.test(baseUrl)) {
    return { "X-Pinggy-No-Screen": "1" };
  }
  return {};
}

function getRuntimeConfig(): RuntimeConfig {
  return window.UNCENS_CONFIG || {};
}

function getLocalFallbackUrl(): string {
  const cfg = getRuntimeConfig();
  if (cfg.apiBase && cfg.apiBase.trim()) {
    return cfg.apiBase.trim().replace(/\/+$/, "");
  }
  const host = window.location.hostname || "127.0.0.1";
  const proto = window.location.protocol === "https:" ? "https:" : "http:";
  const port = cfg.localPort ?? 8000;
  return `${proto}//${host}:${port}`;
}

async function fetchUrlFromGist(cfg: RuntimeConfig): Promise<string | null> {
  if (!cfg.gistId) return null;
  const file = cfg.gistFile || "uncens.json";

  // сначала идём в api.github.com - он отдаёт свежий url без cdn-кэша в отличие от raw
  try {
    const r = await fetch(`https://api.github.com/gists/${cfg.gistId}`, {
      cache: "no-store",
      headers: { Accept: "application/vnd.github+json" },
    });
    if (r.ok) {
      const data = await r.json();
      const content = data?.files?.[file]?.content;
      if (typeof content === "string") {
        const parsed = JSON.parse(content.replace(/^\uFEFF/, ""));
        if (typeof parsed?.api === "string" && parsed.api.startsWith("http")) {
          return parsed.api.replace(/\/+$/, "");
        }
      }
    }
  } catch {
  }

  // raw gist нужен как резерв на случай исчерпания 60 req/h у api.github.com без токена
  if (cfg.gistUser) {
    try {
      const r = await fetch(
        `https://gist.githubusercontent.com/${cfg.gistUser}/${cfg.gistId}/raw/${file}?t=${Date.now()}`,
        { cache: "no-store" },
      );
      if (r.ok) {
        const text = await r.text();
        const parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
        if (typeof parsed?.api === "string" && parsed.api.startsWith("http")) {
          return parsed.api.replace(/\/+$/, "");
        }
      }
    } catch {
      return null;
    }
  }
  return null;
}

function isLocalOverrideRequested(): boolean {
  try {
    return new URLSearchParams(window.location.search).get("local") === "1";
  } catch {
    return false;
  }
}

export async function resolveApiBase(forceRefresh = false): Promise<string> {
  if (!forceRefresh && cachedBaseUrl) {
    return cachedBaseUrl;
  }
  const cfg = getRuntimeConfig();
  if (cfg.gistId && !cfg.apiBase && !isLocalOverrideRequested()) {
    const fromGist = await fetchUrlFromGist(cfg);
    if (fromGist) {
      cachedBaseUrl = fromGist;
      return cachedBaseUrl;
    }
  }
  cachedBaseUrl = getLocalFallbackUrl();
  return cachedBaseUrl;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function isRetryableTunnelResponse(resp: Response): boolean {
  if (!RETRYABLE_TUNNEL_STATUSES.has(resp.status)) {
    return false;
  }
  // обычный json 404 от fastapi не означает смерть туннеля - не жжём лимит 60 req/h у github gist
  if (resp.status === 404) {
    const ct = (resp.headers.get("content-type") || "").toLowerCase();
    if (ct.includes("application/json")) {
      return false;
    }
  }
  return true;
}

export async function apiFetch(
  path: string,
  init: RequestInit = {},
  { skipAuth = false, allowGistRetry = true }: { skipAuth?: boolean; allowGistRetry?: boolean } = {},
): Promise<Response> {
  const cfg = getRuntimeConfig();
  const hasGist = Boolean(cfg.gistId && !cfg.apiBase && !isLocalOverrideRequested());
  const attempts = allowGistRetry && hasGist ? 3 : 1;
  const shouldTimeout = !init.signal && !(init.body instanceof FormData) && !path.endsWith("/events");

  let lastErr: unknown = null;
  for (let i = 0; i < attempts; i++) {
    const base = await resolveApiBase(i > 0);
    const headers = new Headers(init.headers || {});
    for (const [k, v] of Object.entries(buildTunnelHeaders(base))) {
      headers.set(k, v);
    }
    if (!skipAuth) {
      const tok = getAuthToken();
      if (tok) {
        headers.set("Authorization", `Bearer ${tok}`);
      }
    }

    let timeoutCtrl: AbortController | null = null;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    if (shouldTimeout) {
      // короткий таймаут нужен, чтобы мёртвый адрес из старого gist не вешал мобильный браузер на минуту
      timeoutCtrl = new AbortController();
      timeoutId = setTimeout(() => timeoutCtrl?.abort(), 12_000);
    }

    try {
      const resp = await fetch(`${base}${path}`, {
        ...init,
        headers,
        signal: timeoutCtrl ? timeoutCtrl.signal : init.signal,
      });
      if (hasGist && i + 1 < attempts && isRetryableTunnelResponse(resp)) {
        cachedBaseUrl = null;
        await new Promise((r) => setTimeout(r, 400 * (i + 1)));
        continue;
      }
      return resp;
    } catch (err) {
      lastErr = err;
      if (hasGist && i + 1 < attempts) {
        cachedBaseUrl = null;
        await new Promise((r) => setTimeout(r, 400 * (i + 1)));
        continue;
      }
      throw err;
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  }
  throw lastErr ?? new Error("Сервер недоступен");
}

async function parseJsonOrThrow<T>(resp: Response): Promise<T> {
  const text = await resp.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!resp.ok) {
    const detail =
      data && typeof data === "object" && "detail" in data && typeof (data as { detail: unknown }).detail === "string"
        ? (data as { detail: string }).detail
        : `Ошибка сервера (${resp.status})`;
    throw new ApiError(resp.status, detail);
  }
  return data as T;
}

export async function login(username: string, password: string): Promise<{ token: string; user: UserProfile }> {
  const resp = await apiFetch(
    "/api/auth/login",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    },
    { skipAuth: true },
  );
  return parseJsonOrThrow(resp);
}

export async function register(payload: {
  username: string;
  password: string;
  password_confirm: string;
  invite_code: string;
}): Promise<{ token: string; user: UserProfile }> {
  const resp = await apiFetch(
    "/api/auth/register",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    { skipAuth: true },
  );
  return parseJsonOrThrow(resp);
}

export async function logout(): Promise<void> {
  try {
    await apiFetch("/api/auth/logout", { method: "POST" });
  } catch {
  }
  setAuthToken(null);
}

export async function getMe(): Promise<UserProfile> {
  const resp = await apiFetch("/api/auth/me", { method: "GET" });
  return parseJsonOrThrow(resp);
}

export async function getModelsCatalog(): Promise<ModelsCatalog> {
  const resp = await apiFetch("/api/models", { method: "GET" });
  return parseJsonOrThrow(resp);
}

export async function getActiveJob(): Promise<{ job: JobStatusEvent | null; quota: UserProfile["quota"] }> {
  const resp = await apiFetch("/api/jobs/active", { method: "GET" });
  return parseJsonOrThrow(resp);
}

export async function createJob(form: FormData): Promise<{
  job_id: string;
  state: string;
  queue_position: number;
  quota: UserProfile["quota"];
}> {
  const resp = await apiFetch("/api/jobs", { method: "POST", body: form });
  return parseJsonOrThrow(resp);
}

export async function createUpscaleJob(
  file: File | Blob,
  targetQuality: "2k" | "4k",
  outputFormat: "jpg" | "png",
): Promise<{
  job_id: string;
  state: string;
  queue_position: number;
  quota: UserProfile["quota"];
}> {
  const form = new FormData();
  const fname = file instanceof File && file.name ? file.name : "upscale.png";
  form.append("image", file, fname);
  form.append("target_quality", targetQuality);
  form.append("output_format", outputFormat);
  const resp = await apiFetch("/api/jobs/upscale", { method: "POST", body: form });
  return parseJsonOrThrow(resp);
}

export async function confirmJobDraft(jobId: string, body: Record<string, unknown>): Promise<JobStatusEvent> {
  const resp = await apiFetch(`/api/jobs/${jobId}/confirm`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return parseJsonOrThrow(resp);
}

export async function cancelOwnJob(jobId: string): Promise<{ status: string; quota: UserProfile["quota"] }> {
  const resp = await apiFetch(`/api/jobs/${jobId}/cancel`, { method: "POST" });
  return parseJsonOrThrow(resp);
}

export async function streamJobEvents(
  jobId: string,
  onEvent: (ev: JobStatusEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  // POST SSE проходит через cloudflare quick tunnel без буферизации
  const resp = await apiFetch(`/api/jobs/${jobId}/events`, { method: "POST", signal });
  if (!resp.ok || !resp.body) {
    throw new ApiError(resp.status, "Не удалось подключиться к стриму генерации");
  }
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    // нормализуем CRLF от прокси вроде cloudflare/pinggy, чтобы разделитель \n\n всегда находился
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
    let idx = buffer.indexOf("\n\n");
    while (idx !== -1) {
      const chunk = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const dataLines = chunk
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim());
      if (dataLines.length > 0) {
        try {
          const parsed = JSON.parse(dataLines.join("\n")) as JobStatusEvent;
          onEvent(parsed);
        } catch {
        }
      }
      idx = buffer.indexOf("\n\n");
    }
  }
}

export interface DownloadProgressInfo {
  pct: number;
  receivedBytes: number;
  totalBytes: number;
  speedBps: number;
  currentIndex: number;
  totalCount: number;
}

async function fetchSingleResultWithStallTimeout(
  jobId: string,
  index: number,
  expectedSizeBytes: number,
  onChunk: (received: number, total: number, speedBps: number) => void,
): Promise<Blob> {
  let lastError: unknown = null;
  const query = index > 0 ? `?index=${index}` : "";

  for (let attempt = 0; attempt < 3; attempt++) {
    const controller = new AbortController();
    // таймер сбрасываем на каждом пришедшем чанке, чтобы медленная но живая сеть не рвалась по общему лимиту
    let stallTimer: ReturnType<typeof setTimeout> | null = null;
    const armStallTimer = () => {
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => controller.abort(), 20_000);
    };
    armStallTimer();
    const startedAt = Date.now();
    try {
      const resp = await apiFetch(`/api/jobs/${jobId}/result${query}`, {
        method: "GET",
        signal: controller.signal,
      });
      if (!resp.ok) {
        throw new ApiError(resp.status, "Не удалось скачать результат");
      }
      const total = Number(resp.headers.get("content-length")) || expectedSizeBytes || 0;
      const mime = (resp.headers.get("content-type") || "image/png").split(";")[0].trim();
      let blob: Blob;
      if (resp.body && typeof resp.body.getReader === "function") {
        const reader = resp.body.getReader();
        const chunks: BlobPart[] = [];
        let received = 0;
        while (true) {
          armStallTimer();
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(new Uint8Array(value));
            received += value.byteLength;
            const elapsedS = Math.max(0.05, (Date.now() - startedAt) / 1000);
            onChunk(received, total, received / elapsedS);
          }
        }
        blob = new Blob(chunks, { type: mime });
      } else {
        blob = await resp.blob();
        const elapsedS = Math.max(0.05, (Date.now() - startedAt) / 1000);
        onChunk(blob.size, total || blob.size, blob.size / elapsedS);
      }

      if (expectedSizeBytes > 0 && blob.size !== expectedSizeBytes) {
        throw new Error("Файл скачался не полностью, повторяем загрузку");
      }
      if (!(await isValidImageBlob(blob))) {
        throw new Error("Повреждённый файл изображения");
      }
      return blob;
    } catch (err) {
      lastError = err;
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    } finally {
      if (stallTimer) clearTimeout(stallTimer);
    }
  }

  throw lastError ?? new Error("Ошибка скачивания результата");
}

async function sendAckBestEffort(jobId: string): Promise<void> {
  // ACK вынесен за пределы цикла скачивания: даже если ответ на ACK оборвётся, валидные файлы уже у клиента
  for (let i = 0; i < 2; i++) {
    try {
      await apiFetch(`/api/jobs/${jobId}/ack`, { method: "POST" });
      break;
    } catch {
      if (i === 0) await new Promise((r) => setTimeout(r, 300));
    }
  }
}

export async function downloadJobResultWithProgress(
  jobId: string,
  expectedSizeBytes: number,
  onProgress: (pct: number) => void,
  onStats?: (info: DownloadProgressInfo) => void,
): Promise<Blob> {
  const blob = await fetchSingleResultWithStallTimeout(
    jobId,
    0,
    expectedSizeBytes,
    (received, total, speedBps) => {
      const pct = total > 0 ? Math.min(99, Math.round((received / total) * 100)) : 0;
      if (total > 0) {
        onProgress(pct);
      }
      if (onStats) {
        onStats({
          pct,
          receivedBytes: received,
          totalBytes: total,
          speedBps,
          currentIndex: 0,
          totalCount: 1,
        });
      }
    },
  );
  onProgress(100);
  if (onStats) {
    onStats({
      pct: 100,
      receivedBytes: blob.size,
      totalBytes: expectedSizeBytes || blob.size,
      speedBps: 0,
      currentIndex: 0,
      totalCount: 1,
    });
  }
  await sendAckBestEffort(jobId);
  return blob;
}

export async function downloadJobResultsBatch(
  jobId: string,
  expectedSizes: number[],
  onProgress: (info: DownloadProgressInfo) => void,
): Promise<Blob[]> {
  const sizes = expectedSizes.length > 0 ? expectedSizes : [0];
  const totalBytesAll = sizes.reduce((acc, s) => acc + Math.max(0, s), 0);
  const blobs: Blob[] = [];
  let completedBytes = 0;

  for (let idx = 0; idx < sizes.length; idx++) {
    const expected = sizes[idx] || 0;
    const blob = await fetchSingleResultWithStallTimeout(
      jobId,
      idx,
      expected,
      (received, total, speedBps) => {
        const denom = totalBytesAll > 0 ? totalBytesAll : Math.max(1, total * sizes.length);
        const curTotal = completedBytes + received;
        const pct = Math.min(99, Math.round((curTotal / denom) * 100));
        onProgress({
          pct,
          receivedBytes: curTotal,
          totalBytes: denom,
          speedBps,
          currentIndex: idx,
          totalCount: sizes.length,
        });
      },
    );
    completedBytes += blob.size;
    blobs.push(blob);
  }

  onProgress({
    pct: 100,
    receivedBytes: completedBytes,
    totalBytes: totalBytesAll || completedBytes,
    speedBps: 0,
    currentIndex: sizes.length - 1,
    totalCount: sizes.length,
  });
  await sendAckBestEffort(jobId);
  return blobs;
}

export async function getAdminGpu(): Promise<GpuStatus> {
  return parseJsonOrThrow(await apiFetch("/api/admin/gpu"));
}

export async function getAdminQueue(): Promise<{ jobs: AdminQueueJob[] }> {
  return parseJsonOrThrow(await apiFetch("/api/admin/queue"));
}

export async function adminCancelJob(jobId: string): Promise<{ status: string }> {
  return parseJsonOrThrow(await apiFetch(`/api/admin/jobs/${jobId}/cancel`, { method: "POST" }));
}

export async function getAdminInvites(): Promise<{ invites: InviteItem[] }> {
  return parseJsonOrThrow(await apiFetch("/api/admin/invites"));
}

export async function createAdminInvite(body: {
  max_uses: number;
  default_daily_limit: number;
  default_window_limit?: number;
  default_total_limit: number;
}): Promise<InviteItem> {
  return parseJsonOrThrow(
    await apiFetch("/api/admin/invites", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

export async function revokeAdminInvite(code: string): Promise<{ status: string }> {
  return parseJsonOrThrow(
    await apiFetch(`/api/admin/invites/${encodeURIComponent(code)}`, { method: "DELETE" }),
  );
}

export async function getAdminUsers(): Promise<{ users: AdminUserItem[] }> {
  return parseJsonOrThrow(await apiFetch("/api/admin/users"));
}

export async function updateAdminUser(
  userId: number,
  body: {
    daily_limit?: number;
    window_limit?: number;
    total_limit?: number;
    max_concurrent?: number;
    is_active?: boolean;
  },
): Promise<AdminUserItem> {
  return parseJsonOrThrow(
    await apiFetch(`/api/admin/users/${userId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

export async function resetAdminUserQuota(
  userId: number,
): Promise<{ status: string; user_id: number; quota: UserProfile["quota"] }> {
  return parseJsonOrThrow(
    await apiFetch(`/api/admin/users/${userId}/reset-quota`, { method: "POST" }),
  );
}
