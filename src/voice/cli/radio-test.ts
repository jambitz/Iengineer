import { setTimeout as delay } from "node:timers/promises";
import { resolve } from "node:path";
import { loadVoiceAssets } from "../voice-assets";
import {
  AudifyAudioOutput,
  createRtAudio,
  type RtAudioPort,
} from "../audify-output";
import {
  getAudioOutputFormat,
  resolveAudioOutputDeviceId,
} from "../audio-device-config";
import { parseRadioTestOptions } from "../radio-test-options";
import { RadioQueue, type VoiceTimingEvent } from "../radio-queue";
import type { Call } from "../priority-queue";

const GAP_SAMPLE_PHRASES = [
  "gap-ahead",
  "number-1",
  "point",
  "number-2",
  "seconds",
  "gap-behind",
  "number-2",
  "point",
  "number-5",
  "seconds",
];

function printOutputDevices(
  devices: ReturnType<RtAudioPort["getDevices"]>,
  configuredDeviceId: number | undefined,
): void {
  const outputDevices = devices.filter((device) => device.outputChannels > 0);
  console.log("Available audio output devices:");
  if (outputDevices.length === 0) {
    console.log("  none");
  } else {
    for (const device of outputDevices) {
      const configured = configuredDeviceId === device.id ? " [configured]" : "";
      const systemDefault = device.isDefaultOutput !== 0 ? " [system default]" : "";
      const sampleRates =
        device.sampleRates.length === 0 ? "not reported" : device.sampleRates.join(", ");
      console.log(
        `  ${device.id}: ${device.name} (${device.outputChannels} output channels; supported rates: ${sampleRates} Hz; preferred: ${device.preferredSampleRate} Hz)${systemDefault}${configured}`,
      );
    }
  }

  if (configuredDeviceId === undefined || configuredDeviceId === -1) {
    console.log("Using the system default output device.");
  }
}

function createCall(
  id: string,
  priority: Call["priority"],
  phraseIds: readonly string[],
): Call<null> {
  return {
    id,
    priority,
    phraseIds,
    createdAt: performance.now(),
    isStillValid: () => true,
  };
}

function printTimingEvent(event: VoiceTimingEvent): void {
  console.log(
    `${event.timestampMs.toFixed(1)} ms  ${event.callId}  ${event.stage}`,
  );
}

async function main(): Promise<void> {
  const { only, delayMs, listDevices, filterPreset, beepPreset } =
    parseRadioTestOptions(process.argv.slice(2));
  const audio = createRtAudio();
  const devices = audio.getDevices();
  const outputDevices = devices.filter((device) => device.outputChannels > 0);
  const deviceId = resolveAudioOutputDeviceId(
    process.env.IENGINEER_AUDIO_DEVICE_ID,
    outputDevices,
  );
  printOutputDevices(devices, deviceId);
  if (listDevices) {
    return;
  }
  if (outputDevices.length === 0) {
    throw new Error("No audio output devices are available");
  }

  const selectedDeviceId =
    deviceId === undefined || deviceId === -1 ? audio.getDefaultOutputDevice() : deviceId;
  const selectedDevice = outputDevices.find((device) => device.id === selectedDeviceId);
  if (selectedDevice === undefined) {
    throw new Error(`Audio output device ${selectedDeviceId} is not available`);
  }
  const outputFormat = getAudioOutputFormat(selectedDevice);
  const configuredIntensity = process.env.IENGINEER_RADIO_INTENSITY;
  const intensity = configuredIntensity === undefined ? 1 : Number(configuredIntensity);
  if (!Number.isFinite(intensity) || intensity < 0 || intensity > 1) {
    throw new RangeError("IENGINEER_RADIO_INTENSITY must be between 0 and 1");
  }
  const clips = await loadVoiceAssets(
    resolve(process.cwd(), "assets", "voice"),
    {
      outputFormat,
      filterPreset,
      ...(beepPreset === undefined ? {} : { beepPreset }),
      intensity,
    },
  );
  console.log(
    `Radio filter: ${filterPreset}; opening beep: ${beepPreset ?? "click"}`,
  );

  const output = new AudifyAudioOutput(
    { ...outputFormat, deviceId: selectedDevice.id },
    { audio },
  );
  try {
    let onPriorityFourWriteStart: (() => void) | undefined;
    const queue = new RadioQueue(output, clips, {
      onTiming: (event) => {
        printTimingEvent(event);
        if (event.callId === "sample-gap-update" && event.stage === "output-write-start") {
          onPriorityFourWriteStart?.();
          onPriorityFourWriteStart = undefined;
        }
      },
    });
    if (only !== undefined) {
      const phraseIds = only === "car-left" ? ["car-left"] : GAP_SAMPLE_PHRASES;
      const priority = only === "car-left" ? 1 : 4;
      const call = createCall(`sample-${only}`, priority, phraseIds);
      if (!queue.enqueue(call, null)) {
        throw new Error(`Could not enqueue the sample ${only} call`);
      }
      await queue.playNext(null);
      return;
    }

    const priorityFourWriteStarted = new Promise<void>((resolveStarted) => {
      onPriorityFourWriteStart = resolveStarted;
    });
    const gapUpdate = createCall("sample-gap-update", 4, GAP_SAMPLE_PHRASES);
    if (!queue.enqueue(gapUpdate, null)) {
      throw new Error("Could not enqueue the sample gap update");
    }
    const gapPlayback = queue.playNext(null);
    await Promise.race([
      priorityFourWriteStarted,
      gapPlayback.then(() => {
        throw new Error("The sample priority-four message ended before it could be interrupted");
      }),
    ]);
    await delay(delayMs);

    const sideCall = createCall("sample-car-left", 1, ["car-left"]);
    if (!queue.enqueue(sideCall, null)) {
      throw new Error("Could not enqueue the sample priority-one call");
    }

    await gapPlayback;
    await queue.playNext(null);
  } finally {
    await output.close();
  }
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
