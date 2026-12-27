import { describe, expect, it } from "vitest";
import { resolveAudioOutputDeviceId } from "../audio-device-config";

const devices = [
  { id: 3, maxOutputChannels: 2 },
  { id: 4, maxOutputChannels: 0 },
];

describe("resolveAudioOutputDeviceId", () => {
  it("uses the system default when no device is configured", () => {
    expect(resolveAudioOutputDeviceId(undefined, devices)).toBeUndefined();
    expect(resolveAudioOutputDeviceId("-1", devices)).toBe(-1);
  });

  it("accepts a listed output device and rejects invalid selections", () => {
    expect(resolveAudioOutputDeviceId("3", devices)).toBe(3);
    expect(() => resolveAudioOutputDeviceId("", devices)).toThrow(/integer device ID/);
    expect(() => resolveAudioOutputDeviceId("2.5", devices)).toThrow(/integer device ID/);
    expect(() => resolveAudioOutputDeviceId("-2", devices)).toThrow(/-1 or a listed output/);
    expect(() => resolveAudioOutputDeviceId("4", devices)).toThrow(/-1 or a listed output/);
    expect(() => resolveAudioOutputDeviceId("99", devices)).toThrow(/-1 or a listed output/);
  });
});
