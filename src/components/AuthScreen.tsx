import { useState, type FormEvent } from "react";
import { ApiError, login, register, setAuthToken } from "../api/client";
import type { UserProfile } from "../types";

interface Props {
  onAuthenticated: (user: UserProfile) => void;
}

export function AuthScreen({ onAuthenticated }: Props) {
  const [tab, setTab] = useState<"login" | "register">("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [passwordConfirm, setPasswordConfirm] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (tab === "register" && password !== passwordConfirm) {
      setError("Пароли не совпадают");
      return;
    }
    setBusy(true);
    try {
      const res =
        tab === "login"
          ? await login(username.trim(), password)
          : await register({
              username: username.trim(),
              password,
              password_confirm: passwordConfirm,
              invite_code: inviteCode.trim().toUpperCase(),
            });
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось подключиться к серверу");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-[100dvh] bg-black text-[#f2f2f3] flex flex-col justify-center px-4 sm:px-5 pt-[max(2rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))]">
      <div className="w-full max-w-[380px] mx-auto">
        <div className="mb-8">
          <h1 className="text-[36px] font-bold tracking-[-0.04em] leading-none text-white">
            unCens
          </h1>
          <p className="mt-3 text-[14px] leading-[1.45] text-[#8e8e98]">
            Онлайн генератор изображений без цензуры и ограничений, помимо системных.
          </p>
        </div>

        <div className="bg-[#0b0b0d] border border-[#222227] rounded-2xl p-5">
          <div className="grid grid-cols-2 gap-1 p-1 bg-black border border-[#1d1d22] rounded-xl mb-5">
            <button
              type="button"
              onClick={() => {
                setTab("login");
                setError(null);
              }}
              className={`h-9 rounded-lg text-[13px] font-medium transition-colors ${
                tab === "login"
                  ? "bg-[#1c1c21] text-white"
                  : "text-[#7c7c87] hover:text-[#c7c7d1]"
              }`}
            >
              Вход
            </button>
            <button
              type="button"
              onClick={() => {
                setTab("register");
                setError(null);
              }}
              className={`h-9 rounded-lg text-[13px] font-medium transition-colors ${
                tab === "register"
                  ? "bg-[#1c1c21] text-white"
                  : "text-[#7c7c87] hover:text-[#c7c7d1]"
              }`}
            >
              Регистрация
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-3.5">
            <div>
              <label className="block text-[12px] text-[#9b9ba6] mb-1.5" htmlFor="auth-user">
                Логин
              </label>
              <input
                id="auth-user"
                type="text"
                autoComplete="username"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="придумайте или введите логин"
                className="w-full h-11 px-3.5 rounded-xl bg-black border border-[#26262c] text-[16px] sm:text-[15px] text-white placeholder:text-[#4c4c55] focus:outline-none focus:border-[#52525e]"
              />
            </div>

            <div>
              <label className="block text-[12px] text-[#9b9ba6] mb-1.5" htmlFor="auth-pass">
                Пароль
              </label>
              <input
                id="auth-pass"
                type="password"
                autoComplete={tab === "login" ? "current-password" : "new-password"}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="минимум 6 символов"
                className="w-full h-11 px-3.5 rounded-xl bg-black border border-[#26262c] text-[16px] sm:text-[15px] text-white placeholder:text-[#4c4c55] focus:outline-none focus:border-[#52525e]"
              />
            </div>

            {tab === "register" && (
              <>
                <div>
                  <label className="block text-[12px] text-[#9b9ba6] mb-1.5" htmlFor="auth-pass2">
                    Повторите пароль
                  </label>
                  <input
                    id="auth-pass2"
                    type="password"
                    autoComplete="new-password"
                    required
                    value={passwordConfirm}
                    onChange={(e) => setPasswordConfirm(e.target.value)}
                    placeholder="повторите пароль"
                    className="w-full h-11 px-3.5 rounded-xl bg-black border border-[#26262c] text-[16px] sm:text-[15px] text-white placeholder:text-[#4c4c55] focus:outline-none focus:border-[#52525e]"
                  />
                </div>

                <div>
                  <label className="block text-[12px] text-[#9b9ba6] mb-1.5" htmlFor="auth-invite">
                    Инвайт-код
                  </label>
                  <input
                    id="auth-invite"
                    type="text"
                    required
                    value={inviteCode}
                    onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                    placeholder="XXXX-XXXX"
                    className="w-full h-11 px-3.5 rounded-xl bg-black border border-[#26262c] font-mono-tech text-[16px] sm:text-[15px] tracking-wider uppercase text-white placeholder:text-[#4c4c55] focus:outline-none focus:border-[#52525e]"
                  />
                </div>
              </>
            )}

            {error && (
              <div className="text-[13px] text-[#fb7185] bg-[#2a0d14] border border-[#5f1727] rounded-xl px-3 py-2.5">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full h-11 rounded-xl bg-white text-black font-semibold text-[14px] hover:bg-[#e4e4e7] active:scale-[0.99] transition disabled:opacity-50"
            >
              {busy ? "Подключаемся..." : tab === "login" ? "Войти" : "Создать аккаунт"}
            </button>
          </form>
        </div>

        <p className="mt-5 text-[12px] text-[#585862] leading-relaxed">
          История не сохраняется. После загрузки картинки на устройство копия на сервере удаляется.
        </p>
      </div>
    </div>
  );
}
