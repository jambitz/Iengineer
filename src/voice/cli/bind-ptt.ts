import {
  captureButtonBinding,
  DEFAULT_PTT_CONFIG_PATH,
  loadSdlJoystickPort,
  savePttBinding,
} from "../ptt-binding";

async function main(): Promise<void> {
  const port = await loadSdlJoystickPort();
  const devices = port.devices;
  if (devices.length === 0) {
    throw new Error("No wheel or joystick devices detected. Connect your wheel and try again.");
  }

  console.log("Detected devices:");
  for (const device of devices) {
    console.log(`- ${device.name}${device.guid ? ` (guid=${device.guid})` : ""}`);
  }
  console.log("\nPress the button you want to use (hold-to-talk). Ignoring axes and held buttons...");

  const binding = await captureButtonBinding(port);
  await savePttBinding(DEFAULT_PTT_CONFIG_PATH, binding);
  console.log(
    `Bound button ${binding.buttonIndex} on "${binding.deviceName}" -> ${DEFAULT_PTT_CONFIG_PATH}`,
  );
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
