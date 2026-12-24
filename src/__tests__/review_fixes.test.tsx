import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import { Studio } from "../components/Studio";

const studioApi = vi.hoisted(() => ({
  getModelsCatalog: vi.fn(),
  getActiveJob: vi.fn(),
  createJob: vi.fn(),
  confirmJobDraft: vi.fn(),
  cancelOwnJob: vi.fn(),
  logout: vi.fn(),
  streamJobEvents: vi.fn(),
  downloadJobResultWithProgress: vi.fn(),
}));

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return {
    ...actual,
    getModelsCatalog: (...args: unknown[]) => studioApi.getModelsCatalog(...args),
    getActiveJob: (...args: unknown[]) => studioApi.getActiveJob(...args),
    createJob: (...args: unknown[]) => studioApi.createJob(...args),
    streamJobEvents: (...args: unknown[]) => studioApi.streamJobEvents(...args),
    downloadJobResultWithProgress: (...args: unknown[]) => studioApi.downloadJobResultWithProgress(...args),
  };
});

describe("Studio review fixes (C2 + I9)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    URL.createObjectURL = vi.fn(() => "blob:mock-image");
    URL.revokeObjectURL = vi.fn();
    studioApi.getModelsCatalog.mockResolvedValue({ resolutions: [], models: [] });
    studioApi.getActiveJob.mockResolvedValue({
      job: null,
      quota: { daily_used: 0, daily_limit: 10, total_used: 0, total_limit: -1, max_concurrent: 1 },
    });
    studioApi.createJob.mockResolvedValue({
      job_id: "j1",
      state: "queued",
      queue_position: 1,
      quota: { daily_used: 1, daily_limit: 10, total_used: 1, total_limit: -1, max_concurrent: 1 },
    });
    studioApi.downloadJobResultWithProgress.mockResolvedValue(
      new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }),
    );
  });

  it("C2: keeps rendered image visible and unlocks composer when SSE emits delivered_wiped after ACK", async () => {
    let emitEvent: ((ev: unknown) => void) | null = null;
    studioApi.streamJobEvents.mockImplementation(async (_id: string, onEvent: (ev: unknown) => void) => {
      emitEvent = onEvent;
    });

    render(
      <Studio
        user={{
          id: 1,
          username: "egor",
          role: "admin",
          quota: { daily_used: 0, daily_limit: -1, total_used: 0, total_limit: -1, max_concurrent: 3 },
        }}
        onUserChange={vi.fn()}
      />,
    );

    const textarea = screen.getByPlaceholderText(/Опиши картинку/i);
    fireEvent.change(textarea, { target: { value: "sunset" } });
    fireEvent.click(screen.getByRole("button", { name: "Сгенерировать" }));

    await waitFor(() => expect(emitEvent).not.toBeNull());
    await act(async () => {
      emitEvent!({
        job_id: "j1",
        state: "ready",
        stage: "ready",
        progress_pct: 100,
        queue_position: 0,
        model_id: "krea2",
        mode: "t2i",
        elapsed_s: 12,
        warning: null,
        error: null,
        size_bytes: 3,
        plan: null,
      });
    });

    await waitFor(() => expect(screen.getByAltText("Результат генерации")).toBeInTheDocument());

    await act(async () => {
      emitEvent!({
        job_id: "j1",
        state: "delivered_wiped",
        stage: "delivered_wiped",
        progress_pct: 100,
        queue_position: 0,
        model_id: "krea2",
        mode: "t2i",
        elapsed_s: 12,
        warning: null,
        error: null,
        size_bytes: 0,
        plan: null,
      });
    });

    expect(screen.getByAltText("Результат генерации")).toBeInTheDocument();
    expect(screen.queryByText(/Обработка/i)).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Опиши картинку/i)).not.toBeDisabled();
  });

  it("I9: preserves user prompt text when submit fails with 429", async () => {
    studioApi.createJob.mockRejectedValueOnce(new ApiError(429, "Исчерпан дневной лимит"));

    render(
      <Studio
        user={{
          id: 2,
          username: "u1",
          role: "user",
          quota: { daily_used: 15, daily_limit: 15, total_used: 15, total_limit: -1, max_concurrent: 1 },
        }}
        onUserChange={vi.fn()}
      />,
    );

    const textarea = screen.getByPlaceholderText(/Опиши картинку/i) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "мой важный длинный промпт" } });
    fireEvent.click(screen.getByRole("button", { name: "Сгенерировать" }));

    await waitFor(() => expect(screen.getByText(/Исчерпан дневной лимит/i)).toBeInTheDocument());
    expect(textarea.value).toBe("мой важный длинный промпт");
  });
});
