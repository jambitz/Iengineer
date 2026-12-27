import { describe, expect, it } from "vitest";
import {
  getAudioOutputFormat,
  resolveAudioOutputDeviceId,
} from "../audio-device-config";

const devices = [
  { id: 3, outputChannels: 2 },
  { id: 4, outputChannels: 0 },
];

describe("resolveAudioOutputDeviceId", () => {
  it("uses the system default when no device is configured", () => {
    expect(resolveAudioOutputDeviceId(undefined, devices)).toBeUndefined();
    expect(resolveAudioOutputDeviceId("-1", devices)).toBe(-1);
  });

  describe("getAudioOutputFormat", () => {
    it("uses the preferred rate and chooses stereo when available", () => {
      expect(
        getAudioOutputFormat({ preferredSampleRate: 48000, outputChannels: 2 }),
      ).toEqual({ sampleRateHz: 48000, channelCount: 2 });
      expect(
        getAudioOutputFormat({ preferredSampleRate: 44100, outputChannels: 1 }),
      ).toEqual({ sampleRateHz: 44100, channelCount: 1 });
    });

    it("rejects devices without a usable preferred rate or output channel", () => {
      expect(() =>
        getAudioOutputFormat({ preferredSampleRate: 0, outputChannels: 2 }),
      ).toThrow(/preferred sample rate/);
      expect(() =>
        getAudioOutputFormat({ preferredSampleRate: 48000, outputChannels: 0 }),
      ).toThrow(/output channel/);
    });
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
