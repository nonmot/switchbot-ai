import type {
  PublicErrorCode,
  Scope,
  ToolInputMap,
} from '@switchbot-ai/contracts';

export interface Principal {
  subject: string;
  scopes: readonly Scope[];
}
export interface PhysicalDevice {
  deviceId: string;
  deviceType: string;
  deviceName?: string | undefined;
  hubDeviceId?: string | undefined;
  group?: unknown;
  master?: unknown;
  curtainDevicesIds?: unknown;
}
export interface Inventory {
  physical: PhysicalDevice[];
  infrared: {
    deviceId: string;
    remoteType: string;
    hubDeviceId: string;
    deviceName?: string | undefined;
  }[];
}
export type HubDeviceType = 'Hub 2' | 'Hub 3';
export interface DeviceStatus {
  deviceId: string;
  deviceType: HubDeviceType | 'Curtain3' | 'Plug Mini (JP)';
  onlineStatus?: 'online' | 'offline' | undefined;
}
export interface CurtainStatusReading extends DeviceStatus {
  deviceType: 'Curtain3';
  slidePosition: number;
  battery: number;
  calibrate?: unknown;
  group?: unknown;
}
export interface PlugPowerReading extends DeviceStatus {
  deviceType: 'Plug Mini (JP)';
  power: 'on' | 'off';
}
export interface HubStatus extends DeviceStatus {
  deviceType: HubDeviceType;
  hubDeviceId: string;
}
export interface HubClimateReading extends HubStatus {
  temperature: number;
  humidity: number;
  retrievedAt: string;
}
export interface HubLightReading extends HubStatus {
  lightLevel: number;
}
export type CommandOutcome =
  | { status: 'not_attempted'; commandAccepted: false; reason: PublicErrorCode }
  | { status: 'accepted'; commandAccepted: true }
  | { status: 'rejected'; commandAccepted: false; reason: PublicErrorCode }
  | { status: 'unknown'; commandAccepted: null; reason: PublicErrorCode };
export interface SwitchBotPort {
  deviceReference(
    deviceId: string,
    context?:
      | readonly string[]
      | Pick<Inventory['infrared'][number], 'hubDeviceId' | 'remoteType'>,
  ): Promise<string>;
  getPlugPower(deviceId: string): Promise<PlugPowerReading>;
  setPlugPower(
    deviceId: string,
    power: PlugPowerReading['power'],
  ): Promise<CommandOutcome>;
  listInventory(): Promise<Inventory>;
  getHubClimate(
    deviceId: string,
    expectedDeviceType: HubDeviceType,
  ): Promise<HubClimateReading>;
  getHubLightLevel(deviceId: string): Promise<HubLightReading>;
  getCurtainStatus(deviceId: string): Promise<CurtainStatusReading>;
  setLightPower(
    deviceId: string,
    power: ToolInputMap['set_light_power']['power'],
  ): Promise<CommandOutcome>;
  adjustLightBrightness(
    deviceId: string,
    direction: ToolInputMap['adjust_light_brightness']['direction'],
  ): Promise<CommandOutcome>;
  setTvPower(
    deviceId: string,
    power: ToolInputMap['set_tv_power']['power'],
  ): Promise<CommandOutcome>;
  adjustTvVolume(
    deviceId: string,
    direction: ToolInputMap['adjust_tv_volume']['direction'],
  ): Promise<CommandOutcome>;
  adjustTvChannel(
    deviceId: string,
    direction: ToolInputMap['adjust_tv_channel']['direction'],
  ): Promise<CommandOutcome>;
  setTvChannel(
    deviceId: string,
    channel: ToolInputMap['set_tv_channel']['channel'],
  ): Promise<CommandOutcome>;
  pressDiyButton(deviceId: string, command: string): Promise<CommandOutcome>;
  turnLightOff(deviceId: string): Promise<CommandOutcome>;
  setCurtainPosition(
    deviceId: string,
    openPercent: number,
  ): Promise<CommandOutcome>;
}
