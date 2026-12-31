import {
  climateResultSchema,
  deviceStatusResultSchema,
  deviceReferenceSchema,
  plugPowerResultSchema,
  type DiscoveryResult,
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
  diyRemoteTypeSchema,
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
  PhysicalDevice,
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

type PositionControl = NonNullable<
  Extract<PrivateDevice, { kind: 'curtain3' }>['positionControl']
>;

function discoveredPositionControl(
  row: PhysicalDevice,
  inventory: Inventory,
): PositionControl | undefined {
  let positionControl: PositionControl;
  if (row.group === false) {
    positionControl = { mode: 'standalone' };
  } else {
    const ids: unknown = row.curtainDevicesIds;
    if (
      row.group !== true ||
      row.master !== true ||
      !Array.isArray(ids) ||
      ids.length < 2 ||
      ids.length > 100 ||
      new Set(ids).size !== ids.length ||
      !ids.includes(row.deviceId) ||
      !ids.every(
        (id): id is string =>
          typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id),
      )
    )
      return undefined;
    positionControl = { mode: 'group', memberDeviceIds: ids };
  }
  return positionTargetMatches(
    { deviceId: row.deviceId, positionControl },
    inventory,
  )
    ? positionControl
    : undefined;
}

const infraredHubTypes = new Set([
  'Hub',
  'Hub Plus',
  'Hub Mini',
  'Hub 2',
  'Hub 3',
]);

function hasInfraredParent(
  row: Inventory['infrared'][number],
  inventory: Inventory,
): boolean {
  const parents = inventory.physical.filter(
    (parent) => parent.deviceId === row.hubDeviceId,
  );
  const [parent] = parents;
  return (
    parents.length === 1 &&
    parent !== undefined &&
    infraredHubTypes.has(parent.deviceType) &&
    !inventory.infrared.some((entry) => entry.deviceId === row.hubDeviceId)
  );
}

function capabilitiesFor(
  row: PhysicalDevice,
  positionControl: PositionControl | undefined,
): DiscoveryResult['discoveredDevices'][number]['capabilities'] {
  switch (row.deviceType) {
    case 'Hub 2':
      return ['get_climate', 'get_room_light_level'];
    case 'Hub 3':
      return ['get_climate'];
    case 'Curtain3':
      return positionControl
        ? ['get_device_status', 'set_curtain_position']
        : ['get_device_status'];
    case 'Plug Mini (JP)':
      return ['get_plug_power', 'set_plug_power'];
    default:
      return [];
  }
}

function positionTargetMatches(
  device: { deviceId: string; positionControl?: PositionControl | undefined },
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
  Target,
>(
  base: T,
  preflight: () => Promise<Target>,
  dispatch: (target: Target) => Promise<CommandOutcome>,
): Promise<T & CommandOutcome> {
  let target: Target;
  try {
    target = await preflight();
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
    return { ...base, ...(await dispatch(target)) };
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
  async function inventoryReferences(inventory: Inventory) {
    const rows = [
      ...inventory.physical.map((row) => ({
        row,
        source: 'physical' as const,
        model: row.deviceType,
      })),
      ...inventory.infrared.map((row) => ({
        row,
        source: 'infrared' as const,
        model: row.remoteType,
      })),
    ];
    const idCounts = new Map<string, number>();
    for (const { row } of rows)
      idCounts.set(row.deviceId, (idCounts.get(row.deviceId) ?? 0) + 1);

    const privateIds = new Set(
      [
        ...idCounts.keys(),
        ...rows.flatMap(({ row, source }) => [
          ...(row.hubDeviceId ? [row.hubDeviceId] : []),
          ...(source === 'physical' && Array.isArray(row.curtainDevicesIds)
            ? row.curtainDevicesIds.filter(
                (id): id is string => typeof id === 'string' && id.length > 0,
              )
            : []),
        ]),
        ...config.devices.flatMap((device) => [
          device.deviceId,
          ...(device.kind === 'curtain3' &&
          device.positionControl?.mode === 'group'
            ? device.positionControl.memberDeviceIds
            : []),
        ]),
      ].map((id) => id.toLowerCase()),
    );
    const referenced = [];
    const referenceCounts = new Map<string, number>();
    // Bound Web Crypto concurrency even for large inventories.
    for (let offset = 0; offset < rows.length; offset += 64) {
      const batch = await Promise.all(
        rows.slice(offset, offset + 64).map(async (entry) => {
          const { row, source } = entry;
          const positionControl =
            source === 'physical' && row.deviceType === 'Curtain3'
              ? discoveredPositionControl(row, inventory)
              : undefined;
          // Regrouping invalidates a reference that could previously send a command.
          const members =
            positionControl?.mode === 'group'
              ? [...positionControl.memberDeviceIds].sort()
              : positionControl?.mode === 'standalone'
                ? [row.deviceId]
                : undefined;
          const reference = deviceReferenceSchema.parse(
            await port.deviceReference(
              row.deviceId,
              source === 'infrared' ? row : members,
            ),
          );
          return { ...entry, reference, positionControl };
        }),
      );
      for (const entry of batch)
        referenceCounts.set(
          entry.reference,
          (referenceCounts.get(entry.reference) ?? 0) + 1,
        );
      referenced.push(...batch);
    }
    return {
      redact(value: string) {
        const lower = value.toLowerCase();
        return [...privateIds].some((fragment) => lower.includes(fragment))
          ? undefined
          : value;
      },
      entries: referenced.map((entry) => ({
        ...entry,
        collision:
          idCounts.get(entry.row.deviceId) !== 1 ||
          referenceCounts.get(entry.reference) !== 1 ||
          privateIds.has(entry.reference),
      })),
    };
  }

  async function resolveDiscovered(reference: string) {
    const inventory = await port.listInventory();
    const { entries, redact } = await inventoryReferences(inventory);
    const match = entries.find((entry) => entry.reference === reference);
    if (!match) throw new AppError('unknown_device');
    if (match.collision) throw new AppError('duplicate_device');
    return { inventory, match, redact };
  }

  async function resolveDiscoveredPhysical(reference: string) {
    const { inventory, match } = await resolveDiscovered(reference);
    if (match.source !== 'physical')
      throw new AppError('unsupported_operation');
    return {
      inventory,
      row: match.row,
      positionControl: match.positionControl,
    };
  }

  async function resolvePhysical(
    alias: string,
    types: readonly string[],
    position = false,
  ) {
    if (deviceReferenceSchema.safeParse(alias).success) {
      const { row, inventory, positionControl } =
        await resolveDiscoveredPhysical(alias);
      return {
        deviceId: row.deviceId,
        deviceType: row.deviceType,
        inventory,
        positionControl,
      };
    }
    const device = target(alias);
    if (
      device.kind === 'ir-light' ||
      !types.includes(physicalDeviceTypes[device.kind]) ||
      (position && (device.kind !== 'curtain3' || !device.positionControl))
    )
      throw new AppError('unsupported_operation');
    return {
      deviceId: device.deviceId,
      deviceType: physicalDeviceTypes[device.kind],
      inventory: await validateInventory(device),
      positionControl:
        device.kind === 'curtain3' ? device.positionControl : undefined,
    };
  }

  async function infraredTarget(
    principal: Principal,
    reference: string,
    matchesType: (type: string) => boolean,
  ) {
    authorize(principal, 'devices:control');
    const { inventory, match, redact } = await resolveDiscovered(reference);
    if (match.source !== 'infrared' || !matchesType(match.row.remoteType))
      throw new AppError('unsupported_operation');
    if (!hasInfraredParent(match.row, inventory))
      throw new AppError('parent_mismatch');
    return { row: match.row, redact };
  }

  function configuredButtons(reference: string, remoteType: string) {
    return (
      config.diyRemotes?.find(
        (remote) =>
          remote.device === reference && remote.remoteType === remoteType,
      )?.buttons ?? []
    );
  }

  async function publicDiyButtons(
    device: string,
    remoteType: string,
    redact: (value: string) => string | undefined,
  ) {
    const buttons = [];
    for (const entry of configuredButtons(device, remoteType)) {
      if (redact(entry.label) === undefined) continue;
      const reference = deviceReferenceSchema.parse(
        await port.deviceReference(
          JSON.stringify([
            'switchbot-ai/diy-button/v1',
            device,
            entry.label,
            entry.command,
          ]),
        ),
      );
      buttons.push({ ...entry, reference });
    }
    return buttons;
  }

  async function lightTarget(
    principal: Principal,
    reference: string,
    power?: 'on' | 'off',
  ): Promise<string> {
    const { row } = await infraredTarget(
      principal,
      reference,
      (type) => type === 'Light',
    );
    if (
      power === 'off' &&
      config.devices.some(
        (device) =>
          device.kind === 'ir-light' &&
          device.deviceId === row.deviceId &&
          !device.dedicatedOffConfirmed,
      )
    )
      throw new AppError('unsupported_operation');
    return row.deviceId;
  }

  async function tvTarget(
    principal: Principal,
    reference: string,
  ): Promise<string> {
    const { row } = await infraredTarget(
      principal,
      reference,
      (type) => type === 'TV',
    );
    return row.deviceId;
  }

  async function plugTarget(reference: string): Promise<string> {
    const { row } = await resolveDiscoveredPhysical(reference);
    if (row.deviceType !== 'Plug Mini (JP)')
      throw new AppError('unsupported_operation');
    return row.deviceId;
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
    async discoverDevices(
      principal: Principal,
      input: unknown = {},
    ): Promise<DiscoveryResult> {
      if (!toolInputSchemas.discover_devices.safeParse(input).success)
        throw new AppError('invalid_input');
      authorize(principal, 'devices:read');
      const inventory = await port.listInventory();
      const { redact, entries } = await inventoryReferences(inventory);
      return {
        discoveredDevices: await Promise.all(
          entries.map(
            async ({
              row,
              source,
              model,
              reference,
              collision,
              positionControl,
            }) => {
              const displayName =
                row.deviceName === undefined
                  ? undefined
                  : redact(row.deviceName);
              const name =
                source === 'infrared' &&
                displayName !== undefined &&
                configuredButtons(reference, row.remoteType).some(
                  ({ command }) =>
                    displayName
                      .toLowerCase()
                      .includes(command.trim().toLowerCase()),
                )
                  ? undefined
                  : displayName;
              const hasParent =
                !collision &&
                source === 'infrared' &&
                hasInfraredParent(row, inventory);
              const buttons = hasParent
                ? (
                    await publicDiyButtons(reference, row.remoteType, redact)
                  ).map(({ label, reference }) => ({ label, reference }))
                : [];
              let capabilities: DiscoveryResult['discoveredDevices'][number]['capabilities'] =
                [];
              if (!collision && source === 'physical')
                capabilities = capabilitiesFor(row, positionControl);
              if (hasParent && row.remoteType === 'Light')
                capabilities = ['set_light_power', 'adjust_light_brightness'];
              if (hasParent && row.remoteType === 'TV')
                capabilities = [
                  'set_tv_power',
                  'adjust_tv_volume',
                  'adjust_tv_channel',
                  'set_tv_channel',
                ];
              if (buttons.length) capabilities = ['press_diy_button'];
              return {
                device: collision ? null : reference,
                source,
                model: redact(model) ?? '[redacted]',
                ...(name === undefined ? {} : { name }),
                capabilities,
                ...(buttons.length ? { buttons } : {}),
                availability: collision
                  ? 'duplicate_device'
                  : capabilities.length
                    ? 'supported'
                    : 'unsupported',
              };
            },
          ),
        ),
      };
    },
    async getPlugPower(
      principal: Principal,
      input: unknown,
    ): Promise<ToolResultMap['get_plug_power']> {
      const parsed = toolInputSchemas.get_plug_power.safeParse(input);
      if (!parsed.success) throw new AppError('invalid_input');
      authorize(principal, 'devices:read');
      const device = parsed.data.device;
      const id = await plugTarget(device);
      const reading = await port.getPlugPower(id);
      validateDeviceStatus(reading, id, 'Plug Mini (JP)');
      const result = plugPowerResultSchema.safeParse({
        device,
        power: reading.power,
      });
      if (!result.success) throw new AppError('invalid_response');
      return result.data;
    },
    async setPlugPower(
      principal: Principal,
      input: unknown,
    ): Promise<ToolResultMap['set_plug_power']> {
      const parsed = toolInputSchemas.set_plug_power.safeParse(input);
      if (!parsed.success) throw new AppError('invalid_input');
      const { device, power } = parsed.data;
      return runOperation(
        {
          device,
          action: 'set_plug_power',
          requestedPower: power,
          actualState: 'unknown',
          stateVerified: false,
        },
        async () => {
          authorize(principal, 'devices:control');
          return plugTarget(device);
        },
        (id) => port.setPlugPower(id, power),
      );
    },
    async getClimate(
      principal: Principal,
      input: unknown,
    ): Promise<ClimateResult> {
      const parsed = toolInputSchemas.get_climate.safeParse(input);
      if (!parsed.success) throw new AppError('invalid_input');
      authorize(principal, 'devices:read');
      const { deviceId, deviceType } = await resolvePhysical(
        parsed.data.device,
        ['Hub 2', 'Hub 3'],
      );
      if (deviceType !== 'Hub 2' && deviceType !== 'Hub 3')
        throw new AppError('unsupported_operation');
      const reading = await port.getHubClimate(deviceId, deviceType);
      validateHubStatus(reading, deviceId, deviceType);
      const result = climateResultSchema.safeParse({
        device: parsed.data.device,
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
      const { deviceId, deviceType } = await resolvePhysical(
        parsed.data.device,
        ['Hub 2'],
      );
      if (deviceType !== 'Hub 2') throw new AppError('unsupported_operation');
      const reading = await port.getHubLightLevel(deviceId);
      validateHubStatus(reading, deviceId, 'Hub 2');
      const result = roomLightLevelResultSchema.safeParse({
        device: parsed.data.device,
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
      const { deviceId, deviceType } = await resolvePhysical(
        parsed.data.device,
        ['Curtain3'],
      );
      if (deviceType !== 'Curtain3')
        throw new AppError('unsupported_operation');
      const reading = await port.getCurtainStatus(deviceId);
      validateDeviceStatus(reading, deviceId, 'Curtain3');
      const result = deviceStatusResultSchema.safeParse({
        device: parsed.data.device,
        openPercent: 100 - reading.slidePosition,
        battery: reading.battery,
      });
      if (!result.success) throw new AppError('invalid_response');
      return result.data;
    },
    async setLightPower(
      principal: Principal,
      input: unknown,
    ): Promise<ToolResultMap['set_light_power']> {
      const parsed = toolInputSchemas.set_light_power.safeParse(input);
      if (!parsed.success) throw new AppError('invalid_input');
      const { device, power } = parsed.data;
      return runOperation(
        {
          device,
          action: 'set_light_power',
          requestedPower: power,
          actualState: 'unknown',
          stateVerified: false,
        },
        () => lightTarget(principal, device, power),
        (id) => port.setLightPower(id, power),
      );
    },
    async adjustLightBrightness(
      principal: Principal,
      input: unknown,
    ): Promise<ToolResultMap['adjust_light_brightness']> {
      const parsed = toolInputSchemas.adjust_light_brightness.safeParse(input);
      if (!parsed.success) throw new AppError('invalid_input');
      const { device, direction } = parsed.data;
      return runOperation(
        {
          device,
          action: 'adjust_light_brightness',
          requestedDirection: direction,
          actualState: 'unknown',
          stateVerified: false,
        },
        () => lightTarget(principal, device),
        (id) => port.adjustLightBrightness(id, direction),
      );
    },
    async setTvPower(
      principal: Principal,
      input: unknown,
    ): Promise<ToolResultMap['set_tv_power']> {
      const parsed = toolInputSchemas.set_tv_power.safeParse(input);
      if (!parsed.success) throw new AppError('invalid_input');
      const { device, power } = parsed.data;
      return runOperation(
        {
          device,
          action: 'set_tv_power',
          requestedPower: power,
          actualState: 'unknown',
          stateVerified: false,
        },
        () => tvTarget(principal, device),
        (id) => port.setTvPower(id, power),
      );
    },
    async adjustTvVolume(
      principal: Principal,
      input: unknown,
    ): Promise<ToolResultMap['adjust_tv_volume']> {
      const parsed = toolInputSchemas.adjust_tv_volume.safeParse(input);
      if (!parsed.success) throw new AppError('invalid_input');
      const { device, direction } = parsed.data;
      return runOperation(
        {
          device,
          action: 'adjust_tv_volume',
          requestedDirection: direction,
          actualState: 'unknown',
          stateVerified: false,
        },
        () => tvTarget(principal, device),
        (id) => port.adjustTvVolume(id, direction),
      );
    },
    async adjustTvChannel(
      principal: Principal,
      input: unknown,
    ): Promise<ToolResultMap['adjust_tv_channel']> {
      const parsed = toolInputSchemas.adjust_tv_channel.safeParse(input);
      if (!parsed.success) throw new AppError('invalid_input');
      const { device, direction } = parsed.data;
      return runOperation(
        {
          device,
          action: 'adjust_tv_channel',
          requestedDirection: direction,
          actualState: 'unknown',
          stateVerified: false,
        },
        () => tvTarget(principal, device),
        (id) => port.adjustTvChannel(id, direction),
      );
    },
    async setTvChannel(
      principal: Principal,
      input: unknown,
    ): Promise<ToolResultMap['set_tv_channel']> {
      const parsed = toolInputSchemas.set_tv_channel.safeParse(input);
      if (!parsed.success) throw new AppError('invalid_input');
      const { device, channel } = parsed.data;
      return runOperation(
        {
          device,
          action: 'set_tv_channel',
          requestedChannel: channel,
          actualState: 'unknown',
          stateVerified: false,
        },
        () => tvTarget(principal, device),
        (id) => port.setTvChannel(id, channel),
      );
    },
    async pressDiyButton(
      principal: Principal,
      input: unknown,
    ): Promise<ToolResultMap['press_diy_button']> {
      const parsed = toolInputSchemas.press_diy_button.safeParse(input);
      if (!parsed.success) throw new AppError('invalid_input');
      const { device, button: buttonReference } = parsed.data;
      return runOperation(
        {
          device,
          action: 'press_diy_button',
          actualState: 'unknown',
          stateVerified: false,
        },
        async () => {
          const { row, redact } = await infraredTarget(
            principal,
            device,
            (type) => diyRemoteTypeSchema.safeParse(type).success,
          );
          const matches = (
            await publicDiyButtons(device, row.remoteType, redact)
          ).filter(({ reference }) => reference === buttonReference);
          const button = matches.length === 1 ? matches[0] : undefined;
          if (!button) throw new AppError('unsupported_operation');
          return { id: row.deviceId, command: button.command };
        },
        ({ id, command }) => port.pressDiyButton(id, command),
      );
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
          const device = await resolvePhysical(alias, ['Curtain3'], true);
          const control = device.positionControl;
          if (
            device.deviceType !== 'Curtain3' ||
            !control ||
            !positionTargetMatches(device, device.inventory)
          )
            throw new AppError('unsupported_operation');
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
    discover_devices: service.discoverDevices,
    get_plug_power: service.getPlugPower,
    set_plug_power: service.setPlugPower,
    get_climate: service.getClimate,
    get_room_light_level: service.getRoomLightLevel,
    get_device_status: service.getDeviceStatus,
    set_light_power: service.setLightPower,
    adjust_light_brightness: service.adjustLightBrightness,
    set_tv_power: service.setTvPower,
    adjust_tv_volume: service.adjustTvVolume,
    adjust_tv_channel: service.adjustTvChannel,
    set_tv_channel: service.setTvChannel,
    press_diy_button: service.pressDiyButton,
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
