import type { DeviceInfo } from "naudiodon2";

type OutputDevice = Pick<DeviceInfo, "id" | "maxOutputChannels">;

export function resolveAudioOutputDeviceId(
  configuredDeviceId: string | undefined,
  devices: readonly OutputDevice[],
): number | undefined {
  if (configuredDeviceId === undefined) {
    return undefined;
  }

  const normalized = configuredDeviceId.trim();
  if (!/^-?\d+$/.test(normalized)) {
    throw new RangeError("IENGINEER_AUDIO_DEVICE_ID must be an integer device ID");
  }

  const deviceId = Number(normalized);
  if (!Number.isSafeInteger(deviceId)) {
    throw new RangeError("IENGINEER_AUDIO_DEVICE_ID must be an integer device ID");
  }
  if (deviceId === -1) {
    return deviceId;
  }
  if (
    deviceId < 0 ||
    !devices.some((device) => device.id === deviceId && device.maxOutputChannels > 0)
  ) {
    throw new RangeError("IENGINEER_AUDIO_DEVICE_ID must be -1 or a listed output device ID");
  }
  return deviceId;
}
