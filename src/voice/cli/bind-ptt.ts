import {
  captureButtonBinding,
  DEFAULT_PTT_CONFIG_PATH,
  loadHidPort,
  savePttBinding,
} from "../ptt-binding";

async function main(): Promise<void> {
  const port = await loadHidPort();
  const devices = port.devices();
  if (devices.length === 0) {
    throw new Error("No wheel or joystick devices detected. Connect your wheel and try again.");
  }
  console.log("Detected devices:");
  for (const device of devices) console.log(`- ${device.name}`);
  console.log("\nFirst move the wheel and pedals a bit. Do not press any button yet...");

  const binding = await captureButtonBinding(port, {
    onReady: () => console.log("Now press and release your radio button TWICE."),
  });
  await savePttBinding(DEFAULT_PTT_CONFIG_PATH, binding);
  console.log(`Saved button on "${binding.deviceName}" -> ${DEFAULT_PTT_CONFIG_PATH}`);
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
