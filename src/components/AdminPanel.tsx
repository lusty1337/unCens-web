import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Copy, Cpu, KeyRound, Plus, RefreshCw, RotateCcw, StopCircle, Users, X } from "lucide-react";
import {
  adminCancelJob,
  createAdminInvite,
  getAdminGpu,
  getAdminInvites,
  getAdminQueue,
  getAdminUsers,
  resetAdminUserQuota,
  revokeAdminInvite,
  updateAdminUser,
} from "../api/client";
import type { AdminQueueJob, AdminUserItem, GpuStatus, InviteItem } from "../types";

function formatWindowReset(sec: number): string {
  const mins = Math.max(1, Math.ceil(sec / 60));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h > 0 && m > 0) return `${h}ч ${m}м`;
  if (h > 0) return `${h}ч`;
  return `${m}м`;
}

interface Props {
  onClose: () => void;
}

type AdminTab = "queue" | "invites" | "users";

export function AdminPanel({ onClose }: Props) {
  const [tab, setTab] = useState<AdminTab>("queue");
  const [gpu, setGpu] = useState<GpuStatus | null>(null);
  const [queue, setQueue] = useState<AdminQueueJob[]>([]);
  const [invites, setInvites] = useState<InviteItem[]>([]);
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [edits, setEdits] = useState<Record<number, { daily: string; total: string; conc: string; active: boolean }>>(
    {},
  );
  const [newMaxUses, setNewMaxUses] = useState(1);
  const [newDaily, setNewDaily] = useState(15);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  async function copyText(text: string): Promise<boolean> {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // в незащищённом http по wi-fi navigator.clipboard недоступен, откатываемся на execCommand
    }
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }

  const loadQueueAndGpu = useCallback(async () => {
    const [g, q] = await Promise.all([getAdminGpu(), getAdminQueue()]);
    setGpu(g);
    setQueue(q.jobs);
  }, []);

  const loadInvites = useCallback(async () => {
    const res = await getAdminInvites();
    setInvites(res.invites);
  }, []);

  const loadUsers = useCallback(async () => {
    const res = await getAdminUsers();
    setUsers(res.users);
    const map: Record<number, { daily: string; total: string; conc: string; active: boolean }> = {};
    for (const u of res.users) {
      map[u.id] = {
        daily: String(u.window_limit ?? u.daily_limit),
        total: String(u.total_limit),
        conc: String(u.max_concurrent),
        active: Boolean(u.is_active),
      };
    }
    setEdits(map);
  }, []);

  useEffect(() => {
    void loadQueueAndGpu().catch(() => {});
    const timer = setInterval(() => {
      if (tab === "queue") {
        void loadQueueAndGpu().catch(() => {});
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [loadQueueAndGpu, tab]);

  useEffect(() => {
    if (tab === "invites") void loadInvites().catch(() => {});
    if (tab === "users") void loadUsers().catch(() => {});
  }, [tab, loadInvites, loadUsers]);

  async function handleKillJob(jobId: string) {
    setErrorMsg(null);
    try {
      const res = await adminCancelJob(jobId);
      setNotice(
        res.status === "cancelled"
          ? "Генерация остановлена, квота возвращена пользователю"
          : "Задача уже завершилась",
      );
      await loadQueueAndGpu();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Не удалось остановить генерацию");
    }
  }

  async function handleCreateInvite() {
    setErrorMsg(null);
    try {
      const inv = await createAdminInvite({
        max_uses: newMaxUses,
        default_daily_limit: newDaily,
        default_window_limit: newDaily,
        default_total_limit: -1,
      });
      setNotice(`Создан инвайт-код: ${inv.code}`);
      await loadInvites();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Не удалось создать инвайт-код");
    }
  }

  async function handleSaveUser(userId: number) {
    setErrorMsg(null);
    const row = edits[userId];
    if (!row) return;
    if (row.daily.trim() === "" || row.total.trim() === "" || row.conc.trim() === "") {
      setErrorMsg("Заполните числовые значения лимитов (-1 для безлимита)");
      return;
    }
    const daily = Number(row.daily);
    const total = Number(row.total);
    const conc = Number(row.conc);
    if (!Number.isInteger(daily) || !Number.isInteger(total) || !Number.isInteger(conc)) {
      setErrorMsg("Лимиты должны быть целыми числами");
      return;
    }
    try {
      await updateAdminUser(userId, {
        daily_limit: daily,
        window_limit: daily,
        total_limit: total,
        max_concurrent: conc,
        is_active: row.active,
      });
      setNotice("Настройки аккаунта сохранены");
      await loadUsers();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Не удалось сохранить настройки аккаунта");
    }
  }

  async function handleResetUserQuota(u: AdminUserItem) {
    setErrorMsg(null);
    try {
      await resetAdminUserQuota(u.id);
      setNotice(`5-часовой лимит для ${u.username} сброшен`);
      await loadUsers();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Не удалось сбросить лимит пользователя");
    }
  }

  const vramPct = gpu && gpu.total_mib > 0 ? Math.min(100, Math.round((gpu.used_mib / gpu.total_mib) * 100)) : 0;

  return (
    <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4">
      <div className="w-full max-w-xl h-[92dvh] sm:h-auto sm:max-h-[88dvh] bg-[#0a0a0d] border border-[#24242d] rounded-t-2xl sm:rounded-2xl flex flex-col overflow-hidden pb-[env(safe-area-inset-bottom)]">
        <header className="shrink-0 px-4 h-13 border-b border-[#1e1e25] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="text-[15px] font-semibold text-white">Админка unCens</span>
            <span className="text-[11px] text-[#7c7c88]">без доступа к чужим картинкам</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть админку"
            className="w-8 h-8 rounded-lg bg-[#141418] text-[#b4b4be] flex items-center justify-center hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        <div className="shrink-0 grid grid-cols-3 gap-1 p-2 border-b border-[#1c1c23] bg-[#070709]">
          <button
            type="button"
            onClick={() => setTab("queue")}
            className={`h-9 rounded-lg text-[12px] font-medium inline-flex items-center justify-center gap-1.5 ${
              tab === "queue" ? "bg-[#1c1c22] text-white" : "text-[#8a8a96]"
            }`}
          >
            <Cpu className="w-3.5 h-3.5" />
            Очередь и GPU
          </button>
          <button
            type="button"
            onClick={() => setTab("invites")}
            className={`h-9 rounded-lg text-[12px] font-medium inline-flex items-center justify-center gap-1.5 ${
              tab === "invites" ? "bg-[#1c1c22] text-white" : "text-[#8a8a96]"
            }`}
          >
            <KeyRound className="w-3.5 h-3.5" />
            Инвайты
          </button>
          <button
            type="button"
            onClick={() => setTab("users")}
            className={`h-9 rounded-lg text-[12px] font-medium inline-flex items-center justify-center gap-1.5 ${
              tab === "users" ? "bg-[#1c1c22] text-white" : "text-[#8a8a96]"
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            Пользователи
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {errorMsg && (
            <div className="flex items-center justify-between text-[12px] bg-[#240b12] border border-[#5c1628] text-[#fda4af] rounded-xl px-3 py-2">
              <span>{errorMsg}</span>
              <button type="button" onClick={() => setErrorMsg(null)}>
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {notice && (
            <div className="flex items-center justify-between text-[12px] bg-[#141a16] border border-[#243d2c] text-[#86efac] rounded-xl px-3 py-2">
              <span>{notice}</span>
              <button type="button" onClick={() => setNotice(null)}>
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {tab === "queue" && (
            <>
              <div className="bg-black border border-[#22222a] rounded-xl p-3.5 space-y-2.5">
                <div className="flex items-center justify-between text-[12px]">
                  <span className="text-[#a1a1ad]">RTX 2060 VRAM</span>
                  <div className="flex items-center gap-2">
                    <span className="font-mono-tech text-white">
                      {gpu ? `${gpu.used_mib} / ${gpu.total_mib} MiB` : "..."}
                      {gpu?.temp_c ? ` · ${gpu.temp_c}°C` : ""}
                    </span>
                    <button
                      type="button"
                      onClick={() => void loadQueueAndGpu()}
                      className="text-[#8a8a96] hover:text-white"
                      title="Обновить"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <div className="h-2 rounded-full bg-[#18181f] overflow-hidden">
                  <div
                    className={`h-full transition-all ${vramPct > 85 ? "bg-[#f43f5e]" : "bg-white"}`}
                    style={{ width: `${vramPct}%` }}
                  />
                </div>
                <div className="text-[11px] text-[#7c7c88] font-mono-tech">
                  состояние: {gpu?.engine_state || "idle"} · свободно {gpu?.free_mib ?? 0} MiB
                </div>
                {gpu?.warning && (
                  <div className="flex items-center gap-2 text-[12px] text-[#fcd34d] bg-[#241b08] border border-[#523c0e] rounded-lg px-2.5 py-2">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>{gpu.warning}</span>
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <div className="text-[12px] text-[#8a8a96]">Активная очередь ({queue.length})</div>
                {queue.length === 0 ? (
                  <div className="text-[13px] text-[#5c5c66] bg-black border border-[#1d1d24] rounded-xl p-4 text-center">
                    Сейчас никто не генерирует
                  </div>
                ) : (
                  queue.map((job) => (
                    <div
                      key={job.job_id}
                      className="bg-black border border-[#24242d] rounded-xl p-3 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-[13px] font-semibold text-white">{job.username}</span>
                          <span className="font-mono-tech text-[11px] px-1.5 py-0.5 rounded bg-[#16161c] text-[#b4b4be]">
                            {job.model_id} · {job.mode}
                          </span>
                        </div>
                        <div className="text-[11px] text-[#8a8a96] font-mono-tech mt-1">
                          {job.stage} · {job.progress_pct}% · {job.elapsed_s}с
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleKillJob(job.job_id)}
                        className="shrink-0 h-9 px-3 rounded-lg bg-[#2c0d16] border border-[#6e1a32] text-[#fda4af] text-[12px] font-medium inline-flex items-center gap-1.5 hover:bg-[#431220]"
                      >
                        <StopCircle className="w-3.5 h-3.5" />
                        Прервать
                      </button>
                    </div>
                  ))
                )}
              </div>
            </>
          )}

          {tab === "invites" && (
            <>
              <div className="bg-black border border-[#22222a] rounded-xl p-3.5 space-y-3">
                <div className="grid grid-cols-2 gap-2.5 text-[12px]">
                  <div>
                    <label className="block text-[#8a8a96] mb-1">Использований</label>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={newMaxUses}
                      onChange={(e) => setNewMaxUses(Number(e.target.value))}
                      className="w-full h-10 sm:h-9 px-2.5 rounded-lg bg-[#0d0d11] border border-[#282830] text-white font-mono-tech text-[16px] sm:text-[13px]"
                    />
                  </div>
                  <div>
                    <label className="block text-[#8a8a96] mb-1">Лимит / 5 ч (-1 = безлим)</label>
                    <input
                      type="number"
                      min={-1}
                      value={newDaily}
                      onChange={(e) => setNewDaily(Number(e.target.value))}
                      className="w-full h-10 sm:h-9 px-2.5 rounded-lg bg-[#0d0d11] border border-[#282830] text-white font-mono-tech text-[16px] sm:text-[13px]"
                    />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCreateInvite()}
                  className="w-full h-10 rounded-xl bg-white text-black font-semibold text-[13px] inline-flex items-center justify-center gap-1.5 hover:bg-[#e4e4e7]"
                >
                  <Plus className="w-4 h-4" />
                  Сгенерировать инвайт-код
                </button>
              </div>

              <div className="space-y-2">
                {invites.map((inv) => {
                  const exhausted = inv.is_revoked || inv.uses_count >= inv.max_uses;
                  return (
                    <div
                      key={inv.code}
                      className="bg-black border border-[#22222a] rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2"
                    >
                      <div>
                        <div className={`font-mono-tech text-[14px] ${exhausted ? "line-through text-[#5c5c66]" : "text-white"}`}>
                          {inv.code}
                        </div>
                        <div className="text-[11px] text-[#7c7c88]">
                          исп. {inv.uses_count}/{inv.max_uses} · лимит/5ч:{" "}
                          {(inv.default_window_limit ?? inv.default_daily_limit) < 0
                            ? "∞"
                            : (inv.default_window_limit ?? inv.default_daily_limit)}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={async () => {
                            const ok = await copyText(inv.code);
                            if (ok) {
                              setCopiedCode(inv.code);
                              setTimeout(() => setCopiedCode(null), 1500);
                            } else {
                              setErrorMsg(`Скопируйте вручную: ${inv.code}`);
                            }
                          }}
                          className="h-8 px-2.5 rounded-lg bg-[#141419] border border-[#272731] text-[11px] text-[#d4d4dc] inline-flex items-center gap-1"
                        >
                          <Copy className="w-3 h-3" />
                          {copiedCode === inv.code ? "Скопировано" : "Копия"}
                        </button>
                        {!exhausted && (
                          <button
                            type="button"
                            onClick={async () => {
                              setErrorMsg(null);
                              try {
                                await revokeAdminInvite(inv.code);
                                await loadInvites();
                              } catch (err) {
                                setErrorMsg(err instanceof Error ? err.message : "Не удалось отозвать код");
                              }
                            }}
                            className="h-8 px-2.5 rounded-lg bg-[#260d15] border border-[#5e182d] text-[11px] text-[#fda4af]"
                          >
                            Отозвать
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {tab === "users" && (
            <div className="space-y-2.5">
              {users.map((u) => {
                const winLimit = u.window_limit ?? u.daily_limit;
                const winUsed = u.window_used ?? u.daily_used;
                const resetIn = u.window_reset_in_s ?? 0;
                const ed = edits[u.id] || {
                  daily: String(winLimit),
                  total: String(u.total_limit),
                  conc: String(u.max_concurrent),
                  active: Boolean(u.is_active),
                };
                return (
                  <div key={u.id} className="bg-black border border-[#22222a] rounded-xl p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2">
                        <span className="text-[14px] font-semibold text-white">{u.username}</span>
                        <span className="text-[11px] font-mono-tech text-[#8a8a96]">{u.role}</span>
                      </div>
                      <span className="text-[11px] font-mono-tech text-[#9b9ba6]">
                        за 5ч: {winUsed}
                        {resetIn > 0 ? ` (сброс ~${formatWindowReset(resetIn)})` : ""} · всего: {u.total_used}
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-2 text-[11px]">
                      <div>
                        <label className="block text-[#7c7c88] mb-1" htmlFor={`daily-${u.id}`}>
                          За 5 ч (-1=∞)
                        </label>
                        <input
                          id={`daily-${u.id}`}
                          aria-label={`Лимит за 5 часов для ${u.username}`}
                          type="number"
                          min={-1}
                          value={ed.daily}
                          onChange={(e) =>
                            setEdits((p) => ({ ...p, [u.id]: { ...ed, daily: e.target.value } }))
                          }
                          className="w-full h-10 sm:h-8 px-2 rounded-lg bg-[#0d0d11] border border-[#282830] text-white font-mono-tech text-[16px] sm:text-[12px]"
                        />
                      </div>
                      <div>
                        <label className="block text-[#7c7c88] mb-1" htmlFor={`total-${u.id}`}>
                          Всего (-1=∞)
                        </label>
                        <input
                          id={`total-${u.id}`}
                          type="number"
                          min={-1}
                          value={ed.total}
                          onChange={(e) =>
                            setEdits((p) => ({ ...p, [u.id]: { ...ed, total: e.target.value } }))
                          }
                          className="w-full h-10 sm:h-8 px-2 rounded-lg bg-[#0d0d11] border border-[#282830] text-white font-mono-tech text-[16px] sm:text-[12px]"
                        />
                      </div>
                      <div>
                        <label className="block text-[#7c7c88] mb-1" htmlFor={`conc-${u.id}`}>
                          В очереди
                        </label>
                        <input
                          id={`conc-${u.id}`}
                          type="number"
                          min={1}
                          max={10}
                          value={ed.conc}
                          onChange={(e) =>
                            setEdits((p) => ({ ...p, [u.id]: { ...ed, conc: e.target.value } }))
                          }
                          className="w-full h-10 sm:h-8 px-2 rounded-lg bg-[#0d0d11] border border-[#282830] text-white font-mono-tech text-[16px] sm:text-[12px]"
                        />
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
                      <label className="inline-flex items-center gap-2 text-[12px] text-[#c7c7d1] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={ed.active}
                          disabled={u.role === "admin"}
                          onChange={(e) =>
                            setEdits((p) => ({ ...p, [u.id]: { ...ed, active: e.target.checked } }))
                          }
                          className="accent-white"
                        />
                        Аккаунт активен
                      </label>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleResetUserQuota(u)}
                          aria-label={`Сбросить лимит для ${u.username}`}
                          className="h-8 px-2.5 rounded-lg bg-[#15151c] border border-[#2d2d39] text-[#d4d4dc] text-[12px] font-medium inline-flex items-center gap-1.5 hover:text-white hover:border-[#4c4c5d]"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          Сбросить лимит
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleSaveUser(u.id)}
                          className="h-8 px-3.5 rounded-lg bg-white text-black font-semibold text-[12px]"
                        >
                          Сохранить
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
