import { describe, expect, it } from "vitest";
import { notificationSettingsSchema } from "./schemas.js";
import { pushGroupOf, pushSubscriptionSchema } from "./push.js";

describe("push web", () => {
  it("kelompok push per jenis notifikasi", () => {
    expect(pushGroupOf("approval.pending")).toBe("approval");
    expect(pushGroupOf("mention")).toBe("mention");
    expect(pushGroupOf("celebration")).toBe("reminder");
    expect(pushGroupOf("comment")).toBe("mention");
    expect(pushGroupOf("handoff_reminder")).toBe("reminder");
    expect(pushGroupOf("alert")).toBe("alert");
    expect(pushGroupOf("feedback.request")).toBe("other");
  });

  it("validasi langganan & preferensi", () => {
    const ok = {
      endpoint: "https://fcm.googleapis.com/fcm/send/abc123",
      keys: { p256dh: "B".repeat(87), auth: "a".repeat(22) },
    };
    expect(pushSubscriptionSchema.safeParse(ok).success).toBe(true);
    expect(pushSubscriptionSchema.safeParse({ ...ok, endpoint: "http://x.test/a" }).success).toBe(false);
    expect(notificationSettingsSchema.safeParse({ email: true, pushKinds: ["approval"] }).success).toBe(true);
    expect(notificationSettingsSchema.safeParse({ email: true, pushKinds: ["spam"] }).success).toBe(false);
  });
});
