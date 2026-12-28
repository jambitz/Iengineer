declare module "@kmamal/sdl" {
  export interface JoystickDevice {
    id: number;
    name: string;
    guid?: string;
    vendor?: number;
    product?: number;
    path?: string;
  }

  export interface JoystickButtonEvent {
    button: number;
  }

  export interface JoystickInstance {
    readonly device: JoystickDevice;
    readonly buttons: boolean[];
    readonly closed: boolean;
    on(event: "buttonDown", listener: (event: JoystickButtonEvent) => void): this;
    on(event: "buttonUp", listener: (event: JoystickButtonEvent) => void): this;
    on(event: "close", listener: () => void): this;
    off(event: "buttonDown", listener: (event: JoystickButtonEvent) => void): this;
    off(event: "buttonUp", listener: (event: JoystickButtonEvent) => void): this;
    off(event: "close", listener: () => void): this;
    close(): void;
  }

  export interface JoystickModule {
    readonly devices: JoystickDevice[];
    openDevice(device: JoystickDevice): JoystickInstance;
  }

  export const joystick: JoystickModule;
}
