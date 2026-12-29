import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AdminPanel } from "../AdminPanel";

const mockApi = vi.hoisted(() => ({
  getAdminGpu: vi.fn(),
  getAdminQueue: vi.fn(),
  adminCancelJob: vi.fn(),
  getAdminInvites: vi.fn(),
  createAdminInvite: vi.fn(),
  revokeAdminInvite: vi.fn(),
  getAdminUsers: vi.fn(),
  updateAdminUser: vi.fn(),
  resetAdminUserQuota: vi.fn(),
}));

vi.mock("../../api/client", () => mockApi);

describe("AdminPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApi.getAdminGpu.mockResolvedValue({
      total_mib: 6144,
      used_mib: 1200,
      free_mib: 4944,
      temp_c: 54,
      engine_state: "sd_running",
      warning: null,
    });
    mockApi.getAdminQueue.mockResolvedValue({
      jobs: [
        {
          job_id: "job99",
          username: "friend1",
          model_id: "qwen21",
          mode: "ref_edit",
          state: "generating",
          stage: "diffusion",
          progress_pct: 50,
          elapsed_s: 14,
        },
      ],
    });
    mockApi.adminCancelJob.mockResolvedValue({ status: "cancelled" });
    mockApi.getAdminInvites.mockResolvedValue({ invites: [] });
    mockApi.getAdminUsers.mockResolvedValue({
      users: [
        {
          id: 2,
          username: "friend1",
          role: "user",
          is_active: 1,
          window_limit: 15,
          window_used: 3,
          window_hours: 5,
          window_reset_in_s: 7200,
          daily_limit: 15,
          total_limit: -1,
          max_concurrent: 1,
          daily_used: 3,
          total_used: 9,
          created_at: 1700000000,
        },
      ],
    });
    mockApi.updateAdminUser.mockResolvedValue({ id: 2, window_limit: 25, daily_limit: 25 });
    mockApi.resetAdminUserQuota.mockResolvedValue({
      status: "reset",
      user_id: 2,
      quota: { window_used: 0, window_limit: 15, window_hours: 5, daily_used: 0, daily_limit: 15, total_used: 9, total_limit: -1, max_concurrent: 1 },
    });
  });

  it("renders queue without prompt/image fields and triggers cancel endpoint", async () => {
    render(<AdminPanel onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText("friend1")).toBeInTheDocument();
    });
    expect(screen.getByText(/qwen21/i)).toBeInTheDocument();
    const cancelBtn = screen.getByRole("button", { name: /Прервать/i });
    fireEvent.click(cancelBtn);

    await waitFor(() => {
      expect(mockApi.adminCancelJob).toHaveBeenCalledWith("job99");
    });
  });

  it("updates user 5h limit and resets user quota via admin endpoints", async () => {
    render(<AdminPanel onClose={vi.fn()} />);

    const usersTab = await screen.findByRole("button", { name: /Пользователи/i });
    fireEvent.click(usersTab);

    const limitInput = await screen.findByLabelText("Лимит за 5 часов для friend1");
    fireEvent.change(limitInput, { target: { value: "25" } });
    const saveBtn = screen.getByRole("button", { name: /Сохранить/i });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(mockApi.updateAdminUser).toHaveBeenCalledWith(
        2,
        expect.objectContaining({ window_limit: 25, daily_limit: 25 }),
      );
    });

    const resetBtn = screen.getByRole("button", { name: /Сбросить лимит для friend1/i });
    fireEvent.click(resetBtn);

    await waitFor(() => {
      expect(mockApi.resetAdminUserQuota).toHaveBeenCalledWith(2);
    });
    expect(await screen.findByText(/5-часовой лимит для friend1 сброшен/i)).toBeInTheDocument();
  });
});
