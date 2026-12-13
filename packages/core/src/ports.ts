import type { PublicErrorCode, Scope } from '@switchbot-ai/contracts';

export interface Principal {
  subject: string;
  scopes: readonly Scope[];
}
export interface Inventory {
  physical: { deviceId: string; deviceType: string }[];
  infrared: { deviceId: string; remoteType: string; hubDeviceId: string }[];
}
export interface Hub3Reading {
  deviceId: string;
  deviceType: string;
  hubDeviceId: string;
  temperature: number;
  humidity: number;
  retrievedAt: string;
}
export type CommandOutcome =
  | { status: 'not_attempted'; commandAccepted: false; reason: PublicErrorCode }
  | { status: 'accepted'; commandAccepted: true }
  | { status: 'rejected'; commandAccepted: false; reason: PublicErrorCode }
  | { status: 'unknown'; commandAccepted: null; reason: PublicErrorCode };
export interface SwitchBotPort {
  listInventory(): Promise<Inventory>;
  getHub3Climate(deviceId: string): Promise<Hub3Reading>;
  turnLightOff(deviceId: string): Promise<CommandOutcome>;
}
