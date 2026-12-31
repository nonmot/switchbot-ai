import {
  climateResultSchema,
  deviceStatusResultSchema,
  type DeviceStatusResult,
  roomLightLevelResultSchema,
  type RoomLightLevelResult,
  toolInputSchemas,
  toolNameSchema,
  type ClimateResult,
  type DeviceSummary,
  type ListDevicesResult,
  type OperationResult,
  type Scope,
  type ToolName,
  type ToolResultMap,
} from '@switchbot-ai/contracts';
import {
  parsePrivateDeviceConfig,
  type PrivateDevice,
  type PrivateDeviceConfig,
} from './config.js';
import { AppError, publicErrorCode } from './errors.js';
import type {
  DeviceStatus,
  HubDeviceType,
  HubStatus,
  Inventory,
  Principal,
  SwitchBotPort,
} from './ports.js';

const physicalDeviceTypes = {
  hub2: 'Hub 2',
  hub3: 'Hub 3',
  curtain3: 'Curtain3',
} as const;

type UnavailableReason = ListDevicesResult['unavailable'][number]['reason'];
function authorize(principal: Principal, scope: Scope): void {
  if (
    !principal.subject?.trim() ||
    !Array.isArray(principal.scopes) ||
    !principal.scopes.includes(scope)
  )
    throw new AppError('access_denied');
}

function inventoryReason(
  device: PrivateDevice,
  config: PrivateDeviceConfig,
  inventory: Inventory,
): UnavailableReason | undefined {
  const count = (id: string) =>
    inventory.physical.filter((row) => row.deviceId === id).length +
    inventory.infrared.filter((row) => row.deviceId === id).length;
  if (count(device.deviceId) > 1) return 'duplicate_device';
  if (device.kind !== 'ir-light') {
    const row = inventory.physical.find(
      (row) => row.deviceId === device.deviceId,
    );
    if (!row)
      return count(device.deviceId) === 0 ? 'missing_device' : 'kind_mismatch';
    return row.deviceType === physicalDeviceTypes[device.kind]
      ? undefined
      : 'kind_mismatch';
  }
  const row = inventory.infrared.find(
    (row) => row.deviceId === device.deviceId,
  );
  if (!row)
    return count(device.deviceId) === 0 ? 'missing_device' : 'kind_mismatch';
  if (row.remoteType !== 'Light') return 'kind_mismatch';
  const parent = config.devices.find(
    (parent) => parent.alias === device.hubAlias,
  );
  if (
    !parent ||
    (parent.kind !== 'hub2' && parent.kind !== 'hub3') ||
    row.hubDeviceId !== parent.deviceId ||
    inventoryReason(parent, config, inventory)
  )
    return 'parent_mismatch';
  return undefined;
}

function validateDeviceStatus(
  reading: DeviceStatus,
  deviceId: string,
  deviceType: DeviceStatus['deviceType'],
): void {
  if (
    reading.deviceId !== deviceId ||
    reading.deviceType !== deviceType ||
    (reading.onlineStatus !== undefined &&
      reading.onlineStatus !== 'online' &&
      reading.onlineStatus !== 'offline')
  )
    throw new AppError('invalid_response');
  if (reading.onlineStatus === 'offline') throw new AppError('device_offline');
}

function validateHubStatus(
  reading: HubStatus,
  deviceId: string,
  deviceType: HubDeviceType,
): void {
  if (reading.hubDeviceId !== deviceId) throw new AppError('invalid_response');
  validateDeviceStatus(reading, deviceId, deviceType);
}

export function createDeviceService(input: unknown, port: SwitchBotPort) {
  const config = parsePrivateDeviceConfig(input);
  function target(alias: string): PrivateDevice {
    const device = config.devices.find((device) => device.alias === alias);
    if (!device) throw new AppError('unknown_device');
    return device;
  }
  async function validateInventory(device: PrivateDevice): Promise<void> {
    const reason = inventoryReason(device, config, await port.listInventory());
    if (reason) throw new AppError(reason);
  }
  return {
    async listDevices(
      principal: Principal,
      input: unknown = {},
    ): Promise<ListDevicesResult> {
      if (!toolInputSchemas.list_devices.safeParse(input).success)
        throw new AppError('invalid_input');
      authorize(principal, 'devices:read');
      const inventory = await port.listInventory();
      const devices: DeviceSummary[] = [];
      const unavailable: ListDevicesResult['unavailable'] = [];
      for (const device of config.devices) {
        const reason = inventoryReason(device, config, inventory);
        if (reason) unavailable.push({ alias: device.alias, reason });
        else
          devices.push({
            alias: device.alias,
            kind: device.kind,
            readable:
              device.kind === 'curtain3'
                ? ['status']
                : device.kind === 'ir-light'
                  ? []
                  : ['climate'],
            actions:
              device.kind === 'ir-light' && device.dedicatedOffConfirmed
                ? ['turn_light_off']
                : [],
          });
      }
      return { devices, unavailable };
    },
    async getClimate(
      principal: Principal,
      input: unknown,
    ): Promise<ClimateResult> {
      const parsed = toolInputSchemas.get_climate.safeParse(input);
      if (!parsed.success) throw new AppError('invalid_input');
      authorize(principal, 'devices:read');
      const device = target(parsed.data.device);
      if (device.kind !== 'hub2' && device.kind !== 'hub3')
        throw new AppError('unsupported_operation');
      await validateInventory(device);
      const reading = await port.getHubClimate(
        device.deviceId,
        physicalDeviceTypes[device.kind],
      );
      validateHubStatus(
        reading,
        device.deviceId,
        physicalDeviceTypes[device.kind],
      );
      const result = climateResultSchema.safeParse({
        device: device.alias,
        temperature: { value: reading.temperature, unit: 'celsius' },
        humidity: { value: reading.humidity, unit: 'percent' },
        retrievedAt: reading.retrievedAt,
        observedAt: null,
      });
      if (!result.success) throw new AppError('invalid_response');
      return result.data;
    },
    async getRoomLightLevel(
      principal: Principal,
      input: unknown,
    ): Promise<RoomLightLevelResult> {
      const parsed = toolInputSchemas.get_room_light_level.safeParse(input);
      if (!parsed.success) throw new AppError('invalid_input');
      authorize(principal, 'devices:read');
      const device = target(parsed.data.device);
      if (device.kind !== 'hub2') throw new AppError('unsupported_operation');
      await validateInventory(device);
      const reading = await port.getHubLightLevel(device.deviceId);
      validateHubStatus(reading, device.deviceId, physicalDeviceTypes.hub2);
      const result = roomLightLevelResultSchema.safeParse({
        device: device.alias,
        lightLevel: reading.lightLevel,
      });
      if (!result.success) throw new AppError('invalid_response');
      return result.data;
    },
    async getDeviceStatus(
      principal: Principal,
      input: unknown,
    ): Promise<DeviceStatusResult> {
      const parsed = toolInputSchemas.get_device_status.safeParse(input);
      if (!parsed.success) throw new AppError('invalid_input');
      authorize(principal, 'devices:read');
      const device = target(parsed.data.device);
      if (device.kind !== 'curtain3')
        throw new AppError('unsupported_operation');
      await validateInventory(device);
      const reading = await port.getCurtainStatus(device.deviceId);
      validateDeviceStatus(
        reading,
        device.deviceId,
        physicalDeviceTypes.curtain3,
      );
      const result = deviceStatusResultSchema.safeParse({
        device: device.alias,
        openPercent: 100 - reading.slidePosition,
        battery: reading.battery,
      });
      if (!result.success) throw new AppError('invalid_response');
      return result.data;
    },
    async turnLightOff(
      principal: Principal,
      input: unknown,
    ): Promise<OperationResult> {
      const parsed = toolInputSchemas.turn_light_off.safeParse(input);
      if (!parsed.success) throw new AppError('invalid_input');
      const base = {
        device: parsed.data.device,
        action: 'turn_light_off',
        actualState: 'unknown',
        stateVerified: false,
      } as const;
      let device: PrivateDevice;
      try {
        authorize(principal, 'devices:control');
        device = target(parsed.data.device);
        if (device.kind !== 'ir-light' || !device.dedicatedOffConfirmed)
          throw new AppError('unsupported_operation');
        await validateInventory(device);
      } catch (error) {
        return {
          ...base,
          status: 'not_attempted',
          commandAccepted: false,
          reason: publicErrorCode(error),
        };
      }
      // The adapter owns uncertainty after invoking fetch. Do not retry or fall back.
      try {
        const outcome = await port.turnLightOff(device.deviceId);
        return { ...base, ...outcome };
      } catch {
        // A broken adapter may have already invoked the upstream operation.
        return {
          ...base,
          status: 'unknown',
          commandAccepted: null,
          reason: 'upstream_error',
        };
      }
    },
  };
}
export type DeviceService = ReturnType<typeof createDeviceService>;

export async function executeTool<K extends ToolName>(
  service: DeviceService,
  principal: Principal,
  tool: K,
  input: unknown,
): Promise<ToolResultMap[K]> {
  if (!toolNameSchema.safeParse(tool).success)
    throw new AppError('invalid_input');
  const result =
    tool === 'list_devices'
      ? await service.listDevices(principal, input)
      : tool === 'get_climate'
        ? await service.getClimate(principal, input)
        : tool === 'get_room_light_level'
          ? await service.getRoomLightLevel(principal, input)
          : tool === 'get_device_status'
            ? await service.getDeviceStatus(principal, input)
            : await service.turnLightOff(principal, input);
  return result as ToolResultMap[K];
}
