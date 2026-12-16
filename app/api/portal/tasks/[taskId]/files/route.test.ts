import { describe, it, expect, beforeEach, vi } from "vitest";

// Portal upload as a plain function. The portal token is scoped to one
// onboarding; the task id comes from the URL, so the route must refuse a task
// from another onboarding before it touches storage.
vi.mock("next/server", () => ({
  NextResponse: {
    json: (body: unknown, init?: ResponseInit) =>
      new Response(JSON.stringify(body), { status: init?.status ?? 200, headers: { "content-type": "application/json" } }),
  },
}));
const upload = vi.fn(async () => ({ error: null }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ storage: { from: () => ({ upload }) } }),
}));
vi.mock("@/lib/portal-auth", () => ({
  validatePortalAccess: vi.fn(async () => ({
    magicLink: { onboardingId: 1 },
    contact: { id: 9, name: "Customer" },
  })),
}));
vi.mock("@/lib/db", () => ({
  taskBelongsToOnboarding: vi.fn(),
  createFile: vi.fn(async () => ({ id: 77 })),
}));

import { taskBelongsToOnboarding, createFile } from "@/lib/db";
import { POST } from "./route";

function uploadReq(name = "brief.pdf") {
  const fd = new FormData();
  fd.append("file", new File(["hello"], name, { type: "application/pdf" }));
  return new Request("http://localhost/api/portal/tasks/5/files", { method: "POST", body: fd });
}

describe("POST /api/portal/tasks/[taskId]/files", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://supabase.test");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-only");
  });

  it("refuses a task outside the token's onboarding without uploading", async () => {
    vi.mocked(taskBelongsToOnboarding).mockResolvedValue(false);
    const res = await POST(uploadReq(), { params: Promise.resolve({ taskId: "5" }) });
    expect(res.status).toBe(404);
    expect(upload).not.toHaveBeenCalled();
    expect(createFile).not.toHaveBeenCalled();
  });

  it("uploads to a sanitised path inside the onboarding's folder", async () => {
    vi.mocked(taskBelongsToOnboarding).mockResolvedValue(true);
    const res = await POST(uploadReq("../../2/9/x.pdf"), { params: Promise.resolve({ taskId: "5" }) });
    expect(res.status).toBe(201);
    const path = (upload.mock.calls[0] as unknown as [string])[0];
    expect(path.startsWith("1/5/")).toBe(true);
    expect(path.slice("1/5/".length)).not.toContain("/");
    expect(path).not.toContain("..");
  });
});
