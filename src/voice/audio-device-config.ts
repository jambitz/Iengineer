import type { AudioOutputFormat } from "./audio-assets";

interface OutputDevice {
  id: number;
  outputChannels: number;
}

interface AudioOutputDeviceCapabilities {
  preferredSampleRate: number;
  outputChannels: number;
}

export function getAudioOutputFormat(
  device: AudioOutputDeviceCapabilities,
): AudioOutputFormat {
  if (!Number.isInteger(device.preferredSampleRate) || device.preferredSampleRate <= 0) {
    throw new RangeError("device preferred sample rate must be a positive integer");
  }
  if (!Number.isInteger(device.outputChannels) || device.outputChannels < 1) {
    throw new RangeError("device must have at least one output channel");
  }
  return {
    sampleRateHz: device.preferredSampleRate,
    channelCount: device.outputChannels >= 2 ? 2 : 1,
  };
}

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
    !devices.some((device) => device.id === deviceId && device.outputChannels > 0)
  ) {
    throw new RangeError("IENGINEER_AUDIO_DEVICE_ID must be -1 or a listed output device ID");
  }
  return deviceId;
}
