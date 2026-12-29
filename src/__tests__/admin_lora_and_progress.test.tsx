import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Composer } from "../components/Composer";
import { Studio } from "../components/Studio";
import type { ModelsCatalog } from "../types";

const studioApi = vi.hoisted(() => ({
  getModelsCatalog: vi.fn(),
  getActiveJob: vi.fn(),
  createJob: vi.fn(),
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

const SAMPLE_CATALOG: ModelsCatalog = {
  resolutions: [{ width: 768, height: 1024, label: "768x1024" }],
  models: [
    {
      id: "qwen21",
      label: "Qwen 2.1 Omni",
      short_ru: "Универсал",
      supported_modes: ["t2i", "ref_edit", "inpaint", "img2img"],
      default_steps: 8,
      default_cfg: 1.0,
      loras: [
        {
          id: "chatrlabs-omni-turbo-8step",
          label_ru: "Turbo 8 шагов",
          min_weight: 0.8,
          max_weight: 1.0,
          default_weight: 1.0,
          max_weight_on_turbo: null,
          is_accelerator: true,
          allowed_modes: ["t2i", "ref_edit", "inpaint", "img2img"],
        },
        {
          id: "qwen21-nsfw-anatomy-v1.3",
          label_ru: "18+ анатомия",
          min_weight: 0.4,
          max_weight: 0.8,
          default_weight: 0.6,
          max_weight_on_turbo: 0.7,
          is_accelerator: false,
          allowed_modes: ["t2i", "ref_edit", "inpaint", "img2img"],
        },
      ],
    },
  ],
};

describe("Admin LoRA weights & Dynamic generation progress", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    studioApi.getModelsCatalog.mockResolvedValue(SAMPLE_CATALOG);
    studioApi.getActiveJob.mockResolvedValue({
      job: null,
      quota: { daily_used: 0, daily_limit: -1, total_used: 0, total_limit: -1, max_concurrent: 3 },
    });
    studioApi.createJob.mockResolvedValue({
      job_id: "j9",
      state: "queued",
      queue_position: 1,
      quota: { daily_used: 1, daily_limit: -1, total_used: 1, total_limit: -1, max_concurrent: 3 },
    });
  });

  it("allows admin to pick LoRAs and adjust weights, while hiding LoRA selector from regular users", async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    const { rerender } = render(
      <Composer
        userRole="user"
        catalog={SAMPLE_CATALOG}
        disabled={false}
        attachments={{ attachMode: "refs", refs: [], initImage: null, maskImage: null }}
        onAttachmentsChange={vi.fn()}
        onOpenMaskEditor={vi.fn()}
        onSubmit={onSubmit}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Qwen 2.1" }));
    fireEvent.click(screen.getByRole("button", { name: /Профи/i }));
    expect(screen.queryByText("18+ анатомия")).not.toBeInTheDocument();

    rerender(
      <Composer
        userRole="admin"
        catalog={SAMPLE_CATALOG}
        disabled={false}
        attachments={{ attachMode: "refs", refs: [], initImage: null, maskImage: null }}
        onAttachmentsChange={vi.fn()}
        onOpenMaskEditor={vi.fn()}
        onSubmit={onSubmit}
      />,
    );

    const loraBtn = screen.getByRole("button", { name: /18\+ анатомия/i });
    fireEvent.click(loraBtn);

    const weightSlider = screen.getByLabelText("Вес LoRA 18+ анатомия");
    fireEvent.change(weightSlider, { target: { value: "0.7" } });

    const input = screen.getByPlaceholderText(/Опиши картинку/i);
    fireEvent.change(input, { target: { value: "тестовый портрет" } });
    fireEvent.click(screen.getByRole("button", { name: "Сгенерировать" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0].overrides).toEqual(
      expect.objectContaining({
        loras: [{ id: "qwen21-nsfw-anatomy-v1.3", weight: 0.7 }],
      }),
    );
  });

  it("renders dynamic 4-phase stepper with live step detail, speed, and ETA", async () => {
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

    fireEvent.change(screen.getByPlaceholderText(/Опиши картинку/i), { target: { value: "sunset" } });
    fireEvent.click(screen.getByRole("button", { name: "Сгенерировать" }));

    await waitFor(() => expect(emitEvent).not.toBeNull());
    await act(async () => {
      emitEvent!({
        job_id: "j9",
        state: "generating",
        stage: "diffusion",
        progress_pct: 50,
        step_current: 4,
        step_total: 8,
        stage_detail: "Шаг 4 из 8",
        speed_text: "4.7 с/шаг",
        eta_s: 19,
        queue_position: 0,
        model_id: "krea2",
        mode: "t2i",
        elapsed_s: 28,
        warning: null,
        error: null,
        size_bytes: 0,
        plan: null,
      });
    });

    expect(screen.getByText("Шаг 4 из 8")).toBeInTheDocument();
    expect(screen.getByText(/4\.7 с\/шаг/)).toBeInTheDocument();
    expect(screen.getByText(/~19с/)).toBeInTheDocument();
    expect(screen.getByText("Анализ")).toBeInTheDocument();
    expect(screen.getByText("Генерация")).toBeInTheDocument();
  });

  it("hides internal generation stages from regular users and shows clean progress badge with percentage", async () => {
    let emitEvent: ((ev: unknown) => void) | null = null;
    studioApi.streamJobEvents.mockImplementation(async (_id: string, onEvent: (ev: unknown) => void) => {
      emitEvent = onEvent;
    });

    render(
      <Studio
        user={{
          id: 2,
          username: "guest",
          role: "user",
          quota: {
            window_used: 2,
            window_limit: 10,
            window_hours: 5,
            daily_used: 2,
            daily_limit: 10,
            total_used: 2,
            total_limit: -1,
            max_concurrent: 1,
          },
        }}
        onUserChange={vi.fn()}
      />,
    );

    expect(screen.getByText("8 / 10 · 5ч")).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText(/Опиши картинку/i), { target: { value: "sunset" } });
    fireEvent.click(screen.getByRole("button", { name: "Сгенерировать" }));

    await waitFor(() => expect(emitEvent).not.toBeNull());
    await act(async () => {
      emitEvent!({
        job_id: "j9",
        state: "generating",
        stage: "diffusion",
        progress_pct: 50,
        step_current: 4,
        step_total: 8,
        stage_detail: "Шаг 4 из 8",
        speed_text: "4.7 с/шаг",
        eta_s: 19,
        queue_position: 0,
        model_id: "krea2",
        mode: "t2i",
        elapsed_s: 28,
        warning: null,
        error: null,
        size_bytes: 0,
        plan: null,
      });
    });

    expect(screen.getByText("Генерируем изображение")).toBeInTheDocument();
    expect(screen.getByText("53%")).toBeInTheDocument();
    expect(screen.queryByText("Шаг 4 из 8")).not.toBeInTheDocument();
    expect(screen.queryByText(/4\.7 с\/шаг/)).not.toBeInTheDocument();
    expect(screen.queryByText("Анализ")).not.toBeInTheDocument();
    expect(screen.queryByText("GPU")).not.toBeInTheDocument();
  });
});
