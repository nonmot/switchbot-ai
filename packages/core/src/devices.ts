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
  CommandOutcome,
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

function positionTargetMatches(
  device: Extract<PrivateDevice, { kind: 'curtain3' }>,
  inventory: Inventory,
): boolean {
  const control = device.positionControl;
  if (!control) return false;
  const row = inventory.physical.find(
    (row) => row.deviceId === device.deviceId,
  );
  if (!row) return false;
  if (control.mode === 'standalone')
    return (
      row.group === false &&
      (row.master === undefined || row.master === false) &&
      (row.curtainDevicesIds === undefined ||
        (Array.isArray(row.curtainDevicesIds) &&
          row.curtainDevicesIds.length === 0))
    );

  const members = control.memberDeviceIds;
  return members.every((id) => {
    const matches = inventory.physical.filter(
      (candidate) => candidate.deviceId === id,
    );
    const [member] = matches;
    const reportedMembers = member?.curtainDevicesIds;
    return (
      matches.length === 1 &&
      !inventory.infrared.some((candidate) => candidate.deviceId === id) &&
      member?.deviceType === 'Curtain3' &&
      member.group === true &&
      member.master === (id === device.deviceId) &&
      Array.isArray(reportedMembers) &&
      reportedMembers.length === members.length &&
      members.every((expected) => reportedMembers.includes(expected))
    );
  });
}

async function runOperation<
  T extends Pick<
    OperationResult,
    'device' | 'action' | 'actualState' | 'stateVerified'
  >,
>(
  base: T,
  preflight: () => Promise<string>,
  dispatch: (id: string) => Promise<CommandOutcome>,
): Promise<T & CommandOutcome> {
  let deviceId: string;
  try {
    deviceId = await preflight();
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
    return { ...base, ...(await dispatch(deviceId)) };
  } catch {
    return {
      ...base,
      status: 'unknown',
      commandAccepted: null,
      reason: 'upstream_error',
    };
  }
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
  async function validateInventory(device: PrivateDevice): Promise<Inventory> {
    const inventory = await port.listInventory();
    const reason = inventoryReason(device, config, inventory);
    if (reason) throw new AppError(reason);
    return inventory;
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
    ): Promise<ToolResultMap['turn_light_off']> {
      const parsed = toolInputSchemas.turn_light_off.safeParse(input);
      if (!parsed.success) throw new AppError('invalid_input');
      return runOperation(
        {
          device: parsed.data.device,
          action: 'turn_light_off',
          actualState: 'unknown',
          stateVerified: false,
        },
        async () => {
          authorize(principal, 'devices:control');
          const device = target(parsed.data.device);
          if (device.kind !== 'ir-light' || !device.dedicatedOffConfirmed)
            throw new AppError('unsupported_operation');
          await validateInventory(device);
          return device.deviceId;
        },
        (id) => port.turnLightOff(id),
      );
    },
    async setCurtainPosition(
      principal: Principal,
      input: unknown,
    ): Promise<ToolResultMap['set_curtain_position']> {
      const parsed = toolInputSchemas.set_curtain_position.safeParse(input);
      if (!parsed.success) throw new AppError('invalid_input');
      const { device: alias, openPercent } = parsed.data;
      return runOperation(
        {
          device: alias,
          action: 'set_curtain_position',
          requestedOpenPercent: openPercent,
          actualState: 'unknown',
          stateVerified: false,
        },
        async () => {
          authorize(principal, 'devices:control');
          const device = target(alias);
          if (device.kind !== 'curtain3' || !device.positionControl)
            throw new AppError('unsupported_operation');
          const inventory = await validateInventory(device);
          if (!positionTargetMatches(device, inventory))
            throw new AppError('unsupported_operation');
          const control = device.positionControl;
          const grouped = control.mode === 'group';
          const ids = grouped ? control.memberDeviceIds : [device.deviceId];
          await Promise.all(
            ids.map(async (id) => {
              const reading = await port.getCurtainStatus(id);
              validateDeviceStatus(reading, id, 'Curtain3');
              if (reading.calibrate !== true || reading.group !== grouped)
                throw new AppError('unsupported_operation');
            }),
          );
          return device.deviceId;
        },
        (id) => port.setCurtainPosition(id, openPercent),
      );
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
  const handlers = {
    list_devices: service.listDevices,
    get_climate: service.getClimate,
    get_room_light_level: service.getRoomLightLevel,
    get_device_status: service.getDeviceStatus,
    turn_light_off: service.turnLightOff,
    set_curtain_position: service.setCurtainPosition,
  } satisfies {
    [Name in ToolName]: (
      principal: Principal,
      input: unknown,
    ) => Promise<ToolResultMap[Name]>;
  };
  return handlers[tool](principal, input) as Promise<ToolResultMap[K]>;
}
