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
export interface HubClimateReading {
  deviceId: string;
  deviceType: HubDeviceType;
  hubDeviceId: string;
  temperature: number;
  humidity: number;
  retrievedAt: string;
  onlineStatus?: 'online' | 'offline' | undefined;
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
  turnLightOff(deviceId: string): Promise<CommandOutcome>;
}
