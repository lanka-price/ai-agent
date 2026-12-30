import { describe, expect, it } from "vitest";
import { isExpoPushToken } from "../../src/push/expo.js";

describe("push tokens", () => {
  it("accepts Expo tokens and rejects a raw FCM token", () => {
    expect(isExpoPushToken("ExponentPushToken[abc123]")).toBe(true);
    expect(isExpoPushToken("ExpoPushToken[abc123]")).toBe(true);
    expect(isExpoPushToken("fcm-raw-token")).toBe(false);
  });
});
