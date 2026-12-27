import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Studio } from "../components/Studio";
import type { UserProfile } from "../types";

const mockUser: UserProfile = {
  id: 1,
  username: "egor",
  role: "admin",
  quota: { daily_used: 0, daily_limit: -1, total_used: 0, total_limit: -1, max_concurrent: 3 },
};

vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return {
    ...actual,
    getModelsCatalog: vi.fn().mockResolvedValue({
      resolutions: [{ width: 768, height: 1024, label: "768x1024" }],
      models: [
        {
          id: "qwen21",
          label: "Qwen 2.1 Omni",
          short_ru: "Универсал",
          supported_modes: ["t2i", "ref_edit", "inpaint", "img2img"],
          default_steps: 8,
          default_cfg: 1.0,
          loras: [],
        },
      ],
    }),
    getActiveJob: vi.fn().mockResolvedValue({
      job: null,
      quota: { daily_used: 0, daily_limit: -1, total_used: 0, total_limit: -1 },
    }),
    createJob: vi.fn().mockResolvedValue({
      job_id: "job_prompt_copy_1",
      state: "queued",
      queue_position: 1,
      quota: { daily_used: 0, daily_limit: -1, total_used: 0, total_limit: -1 },
    }),
    streamJobEvents: vi.fn().mockImplementation(async (_jobId, onEvent) => {
      onEvent({
        job_id: "job_prompt_copy_1",
        state: "ready",
        stage: "ready",
        progress_pct: 100,
        queue_position: 0,
        model_id: "qwen21",
        mode: "t2i",
        elapsed_s: 12,
        warning: null,
        error: null,
        size_bytes: 12,
        plan: {
          model_id: "qwen21",
          mode: "t2i",
          prompt_en: "Anime cyberpunk street in heavy neon rain",
          negative_prompt: "",
          loras: [],
          width: 768,
          height: 1024,
          steps: 8,
          cfg_scale: 1.0,
          strength: 0.65,
          seed: 777,
          fast_cache: false,
          summary_ru: "Аниме-стиль -> выбрана qwen21",
        },
      });
    }),
    downloadJobResultWithProgress: vi
      .fn()
      .mockResolvedValue(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], { type: "image/png" })),
  };
});

describe("Studio original prompt viewing and copying", () => {
  beforeEach(() => {
    sessionStorage.clear();
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: vi.fn(() => "blob:mock-result"),
      revokeObjectURL: vi.fn(),
    });
  });

  it("shows user original prompt after result arrives and copies it to clipboard", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    render(<Studio user={mockUser} onUserChange={() => {}} />);

    const textarea = await screen.findByPlaceholderText(/Опиши картинку/i);
    const originalText = "Аниме-девушка на ночной улице киберпанка под дождём, неоновые вывески";
    fireEvent.change(textarea, { target: { value: originalText } });
    fireEvent.click(screen.getByLabelText("Сгенерировать"));

    await waitFor(() => {
      expect(screen.getByText(originalText)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /Копировать исходный промпт/i }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(originalText);
    });
    expect(screen.getByText(/Скопировано/i)).toBeInTheDocument();
  });
});
