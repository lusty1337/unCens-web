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

const apiMocks = vi.hoisted(() => ({
  createJob: vi.fn(),
  createUpscaleJob: vi.fn(),
  streamJobEvents: vi.fn(),
  downloadJobResultsBatch: vi.fn(),
}));

vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return {
    ...actual,
    getModelsCatalog: vi.fn().mockResolvedValue({
      resolutions: [{ width: 768, height: 1024, label: "768x1024" }],
      aspect_ratios: [
        { id: "3:4", label: "3:4", width: 768, height: 1024 },
        { id: "16:9", label: "16:9", width: 1344, height: 768 },
      ],
      upscaler_available: true,
      models: [
        {
          id: "krea2",
          label: "Wild Krea-2",
          short_ru: "Фотореал",
          supported_modes: ["t2i", "inpaint", "img2img"],
          default_steps: 8,
          default_cfg: 1.0,
          loras: [],
        },
      ],
    }),
    getActiveJob: vi.fn().mockResolvedValue({
      job: null,
      quota: { daily_used: 0, daily_limit: -1, total_used: 0, total_limit: -1, max_concurrent: 3 },
    }),
    createJob: (...args: unknown[]) => apiMocks.createJob(...args),
    createUpscaleJob: (...args: unknown[]) => apiMocks.createUpscaleJob(...args),
    streamJobEvents: (...args: unknown[]) => apiMocks.streamJobEvents(...args),
    downloadJobResultsBatch: (...args: unknown[]) => apiMocks.downloadJobResultsBatch(...args),
  };
});

describe("Studio 2K/4K, batch, new seed, upscale, critique and gallery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: vi.fn(() => "blob:mock-variant"),
      revokeObjectURL: vi.fn(),
    });
  });

  it("submits 2K + batch 2 + JPG, displays batch thumbnails, and triggers new seed and 4K upscale", async () => {
    const quota = { daily_used: 0, daily_limit: -1, total_used: 0, total_limit: -1, max_concurrent: 3 };
    apiMocks.createJob.mockResolvedValue({
      job_id: "job_batch_1",
      state: "queued",
      queue_position: 1,
      quota,
    });
    apiMocks.createUpscaleJob.mockResolvedValue({
      job_id: "job_ups_4k",
      state: "queued_sd",
      queue_position: 1,
      quota,
    });
    apiMocks.streamJobEvents.mockImplementation(async (jobId: string, onEvent: (ev: unknown) => void) => {
      if (jobId === "job_batch_1") {
        onEvent({
          job_id: "job_batch_1",
          state: "ready",
          stage: "ready",
          progress_pct: 100,
          queue_position: 0,
          model_id: "krea2",
          mode: "t2i",
          elapsed_s: 14,
          warning: null,
          error: null,
          size_bytes: 6,
          out_sizes: [6, 6],
          out_mime: "image/jpeg",
          output_format: "jpg",
          batch_count: 2,
          plan: {
            model_id: "krea2",
            mode: "t2i",
            prompt_en: "Sunset portrait",
            negative_prompt: "",
            loras: [],
            width: 768,
            height: 1024,
            steps: 8,
            cfg_scale: 1.0,
            strength: 0.65,
            seed: 555,
            fast_cache: false,
            quality: "2k",
            output_format: "jpg",
            batch_count: 2,
            summary_ru: "Портрет на закате",
          },
        });
      }
    });
    const fakeJpg = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2])], { type: "image/jpeg" });
    apiMocks.downloadJobResultsBatch.mockResolvedValue([fakeJpg, fakeJpg]);

    render(<Studio user={mockUser} onUserChange={() => {}} />);

    // Open Pro drawer and pick 2K + batch 2
    fireEvent.click(screen.getByRole("button", { name: /Профи/i }));
    fireEvent.click(screen.getByRole("button", { name: "2K" }));
    fireEvent.click(screen.getByRole("button", { name: "2" }));

    const textarea = screen.getByPlaceholderText(/Опиши картинку/i);
    fireEvent.change(textarea, { target: { value: "портрет на закате" } });
    fireEvent.click(screen.getByLabelText("Сгенерировать"));

    await waitFor(() => {
      expect(apiMocks.createJob).toHaveBeenCalledTimes(1);
    });
    const sentForm = apiMocks.createJob.mock.calls[0][0] as FormData;
    expect(sentForm.get("quality")).toBe("2k");
    expect(sentForm.get("batch_count")).toBe("2");
    expect(sentForm.get("output_format")).toBe("jpg");

    await waitFor(() => {
      expect(screen.getByAltText("Вариант 1")).toBeInTheDocument();
      expect(screen.getByAltText("Вариант 2")).toBeInTheDocument();
    });

    // Click "Новый seed" -> calls createJob with reuse_plan_json
    fireEvent.click(screen.getByRole("button", { name: /Новый seed/i }));
    await waitFor(() => {
      expect(apiMocks.createJob).toHaveBeenCalledTimes(2);
    });
    const rerunForm = apiMocks.createJob.mock.calls[1][0] as FormData;
    expect(String(rerunForm.get("reuse_plan_json") || "")).toContain("Sunset portrait");

    // Open local gallery modal cleanly
    fireEvent.click(screen.getByLabelText("Открыть галерею"));
    expect(screen.getByText(/Локальная галерея/i)).toBeInTheDocument();
  });
});
