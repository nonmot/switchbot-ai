import type { PublicErrorCode, Scope } from '@switchbot-ai/contracts';

export interface Principal {
  subject: string;
  scopes: readonly Scope[];
}
export interface Inventory {
  physical: { deviceId: string; deviceType: string }[];
  infrared: { deviceId: string; remoteType: string; hubDeviceId: string }[];
}
export type HubDeviceType = 'Hub 2' | 'Hub 3';
export interface DeviceStatus {
  deviceId: string;
  deviceType: HubDeviceType | 'Curtain3';
  onlineStatus?: 'online' | 'offline' | undefined;
}
export interface CurtainStatusReading extends DeviceStatus {
  deviceType: 'Curtain3';
  slidePosition: number;
  battery: number;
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
  listInventory(): Promise<Inventory>;
  getHubClimate(
    deviceId: string,
    expectedDeviceType: HubDeviceType,
  ): Promise<HubClimateReading>;
  getHubLightLevel(deviceId: string): Promise<HubLightReading>;
  getCurtainStatus(deviceId: string): Promise<CurtainStatusReading>;
  turnLightOff(deviceId: string): Promise<CommandOutcome>;
}
