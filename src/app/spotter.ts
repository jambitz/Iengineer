import { resolve } from "node:path";
import type { SessionInfo } from "../contracts";
import { createEngine } from "../engine";
import { LiveSource, ReplaySource } from "../telemetry";
import {
  AudifyAudioOutput,
  createRtAudio,
  type RtAudioPort,
} from "../voice/audify-output";
import {
  getAudioOutputFormat,
  resolveAudioOutputDeviceId,
} from "../voice/audio-device-config";
import { RadioQueue } from "../voice/radio-queue";
import { resolveRadioBeepPreset } from "../voice/radio-filter";
import { SharedRadioArbiter } from "../voice/shared-radio-arbiter";
import {
  formatSpotterCall,
  SpotterRules,
  type SpotterValidationState,
} from "../voice/spotter-rules";
import { loadVoiceAssets } from "../voice/voice-assets";
import {
  startLiveEngineerBridge,
  type LiveEngineerBridge,
} from "./live-engineer-bridge";
import { parseSpotterOptions } from "./spotter-options";
import type { EngineState } from "../engine";

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function selectAudioDevice(audio: RtAudioPort): {
  deviceId: number;
  name: string;
} {
  const outputDevices = audio.getDevices().filter((device) => device.outputChannels > 0);
  if (outputDevices.length === 0) {
    throw new Error("No audio output devices are available");
  }
  const configuredId = resolveAudioOutputDeviceId(
    process.env.IENGINEER_AUDIO_DEVICE_ID,
    outputDevices,
  );
  const deviceId =
    configuredId === undefined || configuredId === -1
      ? audio.getDefaultOutputDevice()
      : configuredId;
  const device = outputDevices.find((candidate) => candidate.id === deviceId);
  if (device === undefined) {
    throw new Error(`Audio output device ${deviceId} is not available`);
  }
  return { deviceId: device.id, name: device.name };
}

async function main(): Promise<void> {
  const { replay, engineer } = parseSpotterOptions(process.argv.slice(2));
  const replaying = replay !== undefined;
  const playAudio = replay === undefined || replay.audio;
  const source =
    replay === undefined
      ? new LiveSource()
      : new ReplaySource({ path: resolve(replay.path), speed: replay.speed });
  const rules = new SpotterRules();
  const engine = createEngine();
  let output: AudifyAudioOutput | undefined;
  let queue: RadioQueue<SpotterValidationState> | undefined;
  let arbiter: SharedRadioArbiter<SpotterValidationState> | undefined;
  let engineerBridge: LiveEngineerBridge | undefined;
  let latestValidationState: SpotterValidationState | undefined;
  let latestEngineState: EngineState | undefined;
  let latestFrameAtMs: number | undefined;
  let sessionInfo: SessionInfo | undefined;
  let stopRequested = false;
  let resolveStopRequest: (() => void) | undefined;
  let pumpRequested = false;
  let pumpPromise: Promise<void> | undefined;
  const stopRequest = new Promise<void>((resolveStop) => {
    resolveStopRequest = resolveStop;
  });
  const requestStop = (): void => {
    stopRequested = true;
    resolveStopRequest?.();
  };

  if (playAudio) {
    const audio = createRtAudio();
    const selectedDevice = selectAudioDevice(audio);
    const device = audio
      .getDevices()
      .find((candidate) => candidate.id === selectedDevice.deviceId);
    if (device === undefined) {
      throw new Error(`Audio output device ${selectedDevice.deviceId} is not available`);
    }
    const outputFormat = getAudioOutputFormat(device);
    const configuredIntensity = process.env.IENGINEER_RADIO_INTENSITY;
    const intensity = configuredIntensity === undefined ? 1 : Number(configuredIntensity);
    if (!Number.isFinite(intensity) || intensity < 0 || intensity > 1) {
      throw new RangeError("IENGINEER_RADIO_INTENSITY must be between 0 and 1");
    }
    const beepPreset = resolveRadioBeepPreset(process.env.IENGINEER_RADIO_BEEP);
    const clips = await loadVoiceAssets(resolve("assets", "voice"), {
      outputFormat,
      filterPreset: "medium",
      beepPreset,
      intensity,
    });
    output = new AudifyAudioOutput(
      { ...outputFormat, deviceId: selectedDevice.deviceId },
      { audio },
    );
    queue = new RadioQueue(output, clips);
    arbiter = new SharedRadioArbiter({ interruptThreshold: 2 });
    if (engineer) {
      engineerBridge = startLiveEngineerBridge({
        output,
        outputFormat,
        beepPreset,
        intensity,
        arbiter,
        getSnapshot: () =>
          latestEngineState === undefined || latestFrameAtMs === undefined
            ? undefined
            : {
                state: latestEngineState,
                dataAgeMs: Math.max(0, Math.round(performance.now() - latestFrameAtMs)),
                ...(sessionInfo?.trackInfo === undefined ? {} : { trackInfo: sessionInfo.trackInfo }),
              },
      });
    }
    console.error(
      `[spotter] ${replaying ? "replay" : "live"} audio output: ${selectedDevice.name}`,
    );
  }
  if (replay !== undefined) {
    console.error(
      `[spotter] replaying ${resolve(replay.path)} ${
        replay.audio ? "with audio at 1x" : "without audio"
      }`,
    );
  }

  source.onStatus((status) => {
    const reason = status.state === "disconnected" ? ` reason=${status.reason}` : "";
    console.error(`[spotter] source=${status.state}${reason}`);
  });
  source.onSession((session) => {
    sessionInfo = session;
  });
  source.onFrame((frame) => {
    const sessionType = sessionInfo?.sessions?.find(
      (session) => session.sessionNum === frame.sessionNum,
    )?.sessionType;
    const engineState =
      sessionInfo === undefined ? engine.update(frame) : engine.update(frame, sessionInfo);
    latestEngineState = engineState;
    latestFrameAtMs = performance.now();
    const events = rules.update(
      frame,
      playAudio ? latestFrameAtMs : undefined,
      sessionType,
      engineState,
    );
    latestValidationState = rules.validationState;
    engineerBridge?.update(frame, engineState);
    for (const event of events) {
      console.log(formatSpotterCall(event));
      if (queue !== undefined && !queue.enqueue(event.call, latestValidationState)) {
        console.error(`[spotter] call ${event.call.id} rejected by the priority queue`);
        continue;
      }
      if (queue !== undefined) {
        arbiter?.notifySpotterCall(event.call);
        pumpRequested = true;
        requestPump();
      }
    }
  });

  function requestPump(): void {
    if (queue === undefined || pumpPromise !== undefined || stopRequested) {
      return;
    }
    pumpPromise = (async () => {
      while (pumpRequested && !stopRequested) {
        pumpRequested = false;
        const drain = async (): Promise<void> => {
          while (
            latestValidationState !== undefined &&
            (await queue?.playNext(latestValidationState))
          ) {
            // Continue draining calls in priority order.
          }
        };
        if (arbiter !== undefined) {
          await arbiter.runWhenIdle(drain);
        } else {
          await drain();
        }
      }
    })()
      .catch((error: unknown) => {
        process.exitCode = 1;
        console.error(`[spotter] audio playback failed: ${describe(error)}`);
        requestStop();
      })
      .finally(() => {
        pumpPromise = undefined;
        if (pumpRequested && !stopRequested) {
          requestPump();
        }
      });
  }

  process.on("SIGINT", requestStop);
  process.on("SIGTERM", requestStop);
  let replayCompleted = false;
  let sourceStartFinished = false;
  let starting: Promise<void> | undefined;
  try {
    starting = source.start().finally(() => {
      sourceStartFinished = true;
    });
    if (replaying) {
      await Promise.race([starting, stopRequest]);
      replayCompleted = !stopRequested;
    } else {
      await Promise.race([starting, stopRequest]);
      if (!stopRequested) {
        await stopRequest;
      }
    }
  } finally {
    const drainAudio =
      replay !== undefined && replay.audio && replayCompleted && !stopRequested;
    if (!drainAudio) {
      stopRequested = true;
    }
    await source.stop();
    if (starting !== undefined && !sourceStartFinished) {
      await starting;
    }
    while (pumpPromise !== undefined) {
      const activePump = pumpPromise;
      await activePump;
    }
    stopRequested = true;
    process.off("SIGINT", requestStop);
    process.off("SIGTERM", requestStop);
    engineerBridge?.close();
    await output?.close();
  }
}

void main().catch((error: unknown) => {
  console.error(`[spotter] ${describe(error)}`);
  process.exitCode = 1;
});
