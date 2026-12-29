import { useCallback, useEffect, useState } from "react";
import { ApiError, getAuthToken, getMe, setAuthToken } from "./api/client";
import { AdminPanel } from "./components/AdminPanel";
import { AuthScreen } from "./components/AuthScreen";
import { MaskEditor } from "./components/MaskEditor";
import { Studio } from "./components/Studio";
import type { UserProfile } from "./types";

export function App() {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [booting, setBooting] = useState(true);
  const [offlineError, setOfflineError] = useState<string | null>(null);

  const loadSession = useCallback(async () => {
    const tok = getAuthToken();
    if (!tok) {
      setBooting(false);
      return;
    }
    setBooting(true);
    setOfflineError(null);
    try {
      const profile = await getMe();
      setUser(profile);
    } catch (err) {
      // сбрасываем токен только при реальном 401; при оффлайне ПК даём переподключиться без повторного входа
      if (err instanceof ApiError && err.status === 401) {
        setAuthToken(null);
        setUser(null);
      } else {
        setOfflineError("Сервер сейчас недоступен или переподключается");
      }
    } finally {
      setBooting(false);
    }
  }, []);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  useEffect(() => {
    if (!offlineError || user) return;
    // пока туннель переподключается, тихо пробуем поднять сессию сами без ручного нажатия
    const timer = window.setInterval(() => {
      void loadSession();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [offlineError, user, loadSession]);

  if (booting) {
    return (
      <div className="h-full bg-black text-[#7c7c88] flex items-center justify-center text-[13px]">
        Загрузка unCens...
      </div>
    );
  }

  if (offlineError && !user) {
    return (
      <div className="h-full bg-black text-[#f2f2f3] flex flex-col items-center justify-center px-5 text-center gap-4">
        <div className="text-[18px] font-semibold">unCens</div>
        <p className="text-[13px] text-[#9b9ba6] max-w-xs">{offlineError}</p>
        <p className="text-[11px] text-[#6d6d78]">Пробуем подключиться автоматически каждые 5 сек...</p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadSession()}
            className="h-10 px-4 rounded-xl bg-white text-black font-semibold text-[13px]"
          >
            Повторить
          </button>
          <button
            type="button"
            onClick={() => {
              setAuthToken(null);
              setOfflineError(null);
            }}
            className="h-10 px-4 rounded-xl bg-[#141418] border border-[#26262f] text-[#b4b4be] text-[13px]"
          >
            Сменить аккаунт
          </button>
        </div>
      </div>
    );
  }

  if (!user) {
    return <AuthScreen onAuthenticated={setUser} />;
  }

  return (
    <Studio
      user={user}
      onUserChange={setUser}
      renderAdminPanel={(onClose) => <AdminPanel onClose={onClose} />}
      renderMaskEditor={({ imageFile, initialMask, onApply, onClose }) => (
        <MaskEditor imageFile={imageFile} initialMask={initialMask} onApply={onApply} onClose={onClose} />
      )}
    />
  );
}

export default App;
