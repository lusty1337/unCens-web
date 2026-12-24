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
          daily_limit: 15,
          total_limit: -1,
          max_concurrent: 1,
          daily_used: 3,
          total_used: 9,
          created_at: 1700000000,
        },
      ],
    });
    mockApi.updateAdminUser.mockResolvedValue({ id: 2, daily_limit: 25 });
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

  it("updates user daily_limit via PATCH /api/admin/users/:id", async () => {
    render(<AdminPanel onClose={vi.fn()} />);

    const usersTab = await screen.findByRole("button", { name: /Пользователи/i });
    fireEvent.click(usersTab);

    const dailyInput = await screen.findByLabelText("Лимит в день для friend1");
    fireEvent.change(dailyInput, { target: { value: "25" } });
    const saveBtn = screen.getByRole("button", { name: /Сохранить/i });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(mockApi.updateAdminUser).toHaveBeenCalledWith(
        2,
        expect.objectContaining({ daily_limit: 25 }),
      );
    });
  });
});
