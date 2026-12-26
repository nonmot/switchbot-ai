import { describe, expect, it, vi } from 'vitest';
import {
  operationResultSchema,
  toolInputSchemas,
  type ToolName,
} from '@switchbot-ai/contracts';
import {
  AppError,
  createDeviceService,
  executeTool,
  parsePrivateDeviceConfig,
  type Inventory,
  type Principal,
  type SwitchBotPort,
} from './index.js';

const owner: Principal = {
  subject: 'local',
  scopes: ['devices:read', 'devices:control'],
};
const config = {
  devices: [
    { kind: 'hub3', alias: 'climate', deviceId: 'PRIVATE_HUB' },
    {
      kind: 'ir-light',
      alias: 'light',
      deviceId: 'PRIVATE_IR',
      hubAlias: 'climate',
      dedicatedOffConfirmed: true,
    },
  ],
};
const inventory = (): Inventory => ({
  physical: [{ deviceId: 'PRIVATE_HUB', deviceType: 'Hub 3' }],
  infrared: [
    { deviceId: 'PRIVATE_IR', remoteType: 'Light', hubDeviceId: 'PRIVATE_HUB' },
  ],
});
function setup(configuration: unknown = config) {
  const port = {
    listInventory: vi.fn(async () => inventory()),
    getHub3Climate: vi.fn(async () => ({
      deviceId: 'PRIVATE_HUB',
      hubDeviceId: 'PRIVATE_HUB',
      deviceType: 'Hub 3',
      temperature: 21.5,
      humidity: 45,
      retrievedAt: '2026-12-13T00:00:00.000Z',
    })),
    turnLightOff: vi.fn<SwitchBotPort['turnLightOff']>(async () => ({
      status: 'accepted',
      commandAccepted: true,
    })),
  };
  return { service: createDeviceService(configuration, port), port };
}
function noCalls(port: ReturnType<typeof setup>['port']) {
  expect(port.listInventory).not.toHaveBeenCalled();
  expect(port.getHub3Climate).not.toHaveBeenCalled();
  expect(port.turnLightOff).not.toHaveBeenCalled();
}

describe('strict private configuration and public contracts', () => {
  it('defaults off confirmation to false and never publishes private IDs', async () => {
    const unconfirmed = {
      devices: [
        config.devices[0],
        {
          kind: 'ir-light',
          alias: 'light',
          deviceId: 'PRIVATE_IR',
          hubAlias: 'climate',
        },
      ],
    };
    const { service, port } = setup(unconfirmed);
    const result = await service.turnLightOff(owner, { device: 'light' });
    expect(result).toMatchObject({
      status: 'not_attempted',
      commandAccepted: false,
      reason: 'unsupported_operation',
    });
    noCalls(port);
    const list = await service.listDevices(owner);
    expect(
      list.devices.find((device) => device.alias === 'light')?.actions,
    ).toEqual([]);
    expect(JSON.stringify(list)).not.toMatch(/PRIVATE_/);
  });
  it.each([
    { devices: [config.devices[0], config.devices[0]] },
    {
      devices: [
        config.devices[0],
        { ...config.devices[1], alias: 'other', deviceId: 'PRIVATE_HUB' },
      ],
    },
    { devices: [{ ...config.devices[1], hubAlias: 'missing' }] },
    { devices: [{ ...config.devices[1], hubAlias: 'light' }] },
    {
      devices: [{ kind: 'hub3', alias: 'PRIVATE_ID', deviceId: 'PRIVATE_ID' }],
    },
    { devices: [{ kind: 'hub3', alias: 'same-id', deviceId: 'same-id' }] },
    { devices: [{ ...config.devices[0], alias: 'NAME' }] },
    { devices: [{ ...config.devices[0], deviceId: '../path' }] },
    { devices: [{ ...config.devices[0], arbitraryCommand: 'turnOn' }] },
  ])('rejects invalid allowlists without echoing their contents', (input) => {
    expect(() => parsePrivateDeviceConfig(input)).toThrow(
      new AppError('configuration_error'),
    );
  });
  it.each([
    ['list_devices', { device: 'climate' }],
    ['get_climate', { deviceId: 'PRIVATE_HUB' }],
    ['get_climate', { device: 'climate', command: 'turnOff' }],
    ['turn_light_off', { device: 'light', parameter: 'default' }],
    ['get_climate', { device: 'ambiguous name' }],
    ['get_climate', { device: '日本語' }],
  ] as const)(
    'rejects extra keys and non-alias input for %s',
    (tool, input) => {
      expect(toolInputSchemas[tool].safeParse(input).success).toBe(false);
    },
  );
  it('rejects false certainty in an operation result', () => {
    expect(
      operationResultSchema.safeParse({
        device: 'light',
        action: 'turn_light_off',
        status: 'unknown',
        commandAccepted: false,
        actualState: 'unknown',
        stateVerified: false,
        reason: 'timeout',
      }).success,
    ).toBe(false);
    expect(
      operationResultSchema.safeParse({
        device: 'light',
        action: 'turn_light_off',
        status: 'accepted',
        commandAccepted: true,
        actualState: 'off',
        stateVerified: true,
      }).success,
    ).toBe(false);
  });
});

describe('authorization and target boundaries', () => {
  it.each([
    { subject: '', scopes: ['devices:read'] },
    { subject: 'other', scopes: [] },
  ] as Principal[])(
    'makes zero calls for unauthorized reads',
    async (principal) => {
      const { service, port } = setup();
      await expect(service.listDevices(principal)).rejects.toMatchObject({
        code: 'access_denied',
      });
      await expect(
        service.getClimate(principal, { device: 'climate' }),
      ).rejects.toMatchObject({ code: 'access_denied' });
      noCalls(port);
    },
  );
  it.each(['missing', 'climate'])(
    'does not call the port for disallowed control target %s',
    async (device) => {
      const { service, port } = setup();
      expect((await service.turnLightOff(owner, { device })).status).toBe(
        'not_attempted',
      );
      noCalls(port);
    },
  );
  it('cannot use read scope for control', async () => {
    const { service, port } = setup();
    expect(
      await service.turnLightOff(
        { subject: 'reader', scopes: ['devices:read'] },
        { device: 'light' },
      ),
    ).toMatchObject({ status: 'not_attempted', reason: 'access_denied' });
    noCalls(port);
  });
  it('rejects unknown runtime tools rather than dispatching to control', async () => {
    const { service, port } = setup();
    await expect(
      executeTool(service, owner, 'arbitrary_command' as ToolName, {
        device: 'light',
      }),
    ).rejects.toMatchObject({ code: 'invalid_input' });
    noCalls(port);
  });
  it('rejects raw IDs, names and extra properties before inventory', async () => {
    const { service, port } = setup();
    await expect(
      service.getClimate(owner, { device: 'climate', deviceId: 'PRIVATE_HUB' }),
    ).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(
      service.getClimate(owner, { device: 'light' }),
    ).rejects.toMatchObject({ code: 'unsupported_operation' });
    noCalls(port);
  });
});

describe('fresh inventory and public result semantics', () => {
  it('publishes only allowlisted aliases and capabilities', async () => {
    const { service, port } = setup();
    port.listInventory.mockResolvedValue({
      ...inventory(),
      physical: [
        ...inventory().physical,
        { deviceId: 'UNCONFIGURED', deviceType: '<malicious name>' },
      ],
    });
    expect(await service.listDevices(owner)).toEqual({
      devices: [
        { alias: 'climate', kind: 'hub3', readable: ['climate'], actions: [] },
        {
          alias: 'light',
          kind: 'ir-light',
          readable: [],
          actions: ['turn_light_off'],
        },
      ],
      unavailable: [],
    });
  });
  it.each([
    ['missing_device', { physical: inventory().physical, infrared: [] }],
    [
      'kind_mismatch',
      {
        physical: inventory().physical,
        infrared: [
          {
            ...inventory().infrared[0],
            deviceId: 'PRIVATE_IR',
            remoteType: 'TV',
            hubDeviceId: 'PRIVATE_HUB',
          },
        ],
      },
    ],
    [
      'parent_mismatch',
      {
        physical: inventory().physical,
        infrared: [
          {
            deviceId: 'PRIVATE_IR',
            remoteType: 'Light',
            hubDeviceId: 'WRONG_PARENT',
          },
        ],
      },
    ],
    ['parent_mismatch', { physical: [], infrared: inventory().infrared }],
    [
      'duplicate_device',
      {
        physical: [
          ...inventory().physical,
          { deviceId: 'PRIVATE_IR', deviceType: 'Hub 3' },
        ],
        infrared: inventory().infrared,
      },
    ],
    [
      'duplicate_device',
      {
        physical: inventory().physical,
        infrared: [...inventory().infrared, ...inventory().infrared],
      },
    ],
    [
      'kind_mismatch',
      {
        physical: [
          ...inventory().physical,
          { deviceId: 'PRIVATE_IR', deviceType: 'Hub 3' },
        ],
        infrared: [],
      },
    ],
  ] as const)(
    'omits IR target and prevents POST for %s',
    async (reason, raw) => {
      const { service, port } = setup();
      port.listInventory.mockResolvedValue(raw as unknown as Inventory);
      const listed = await service.listDevices(owner);
      expect(listed.devices.some((device) => device.alias === 'light')).toBe(
        false,
      );
      expect(listed.unavailable).toContainEqual({ alias: 'light', reason });
      expect(JSON.stringify(listed)).not.toMatch(/PRIVATE_|WRONG_PARENT/);
      expect(
        await service.turnLightOff(owner, { device: 'light' }),
      ).toMatchObject({
        status: 'not_attempted',
        commandAccepted: false,
        reason,
      });
      expect(port.turnLightOff).not.toHaveBeenCalled();
    },
  );
  it('rejects wrong or duplicated Hub types in the physical array', async () => {
    const { service, port } = setup();
    port.listInventory.mockResolvedValue({
      physical: [{ deviceId: 'PRIVATE_HUB', deviceType: 'Hub 2' }],
      infrared: [],
    });
    await expect(
      service.getClimate(owner, { device: 'climate' }),
    ).rejects.toMatchObject({ code: 'kind_mismatch' });
    port.listInventory.mockResolvedValue({
      physical: [...inventory().physical, ...inventory().physical],
      infrared: [],
    });
    await expect(
      service.getClimate(owner, { device: 'climate' }),
    ).rejects.toMatchObject({ code: 'duplicate_device' });
    expect(port.getHub3Climate).not.toHaveBeenCalled();
  });
  it('rechecks inventory for every read and control, with no discovery cache', async () => {
    const { service, port } = setup();
    expect(await service.getClimate(owner, { device: 'climate' })).toEqual({
      device: 'climate',
      temperature: { value: 21.5, unit: 'celsius' },
      humidity: { value: 45, unit: 'percent' },
      retrievedAt: '2026-12-13T00:00:00.000Z',
      observedAt: null,
    });
    port.listInventory.mockResolvedValue({ physical: [], infrared: [] });
    await expect(
      service.getClimate(owner, { device: 'climate' }),
    ).rejects.toMatchObject({ code: 'missing_device' });
    expect(
      (await service.turnLightOff(owner, { device: 'light' })).status,
    ).toBe('not_attempted');
    expect(port.listInventory).toHaveBeenCalledTimes(3);
    expect(port.getHub3Climate).toHaveBeenCalledOnce();
    expect(port.turnLightOff).not.toHaveBeenCalled();
  });
  it.each([
    { deviceId: 'OTHER' },
    { hubDeviceId: 'OTHER' },
    { deviceType: 'Hub 2' },
    { temperature: Number.NaN },
    { temperature: Number.POSITIVE_INFINITY },
    { humidity: -1 },
    { humidity: 101 },
    { humidity: 40.5 },
  ])('rejects stale target or invalid climate fields %j', async (patch) => {
    const { service, port } = setup();
    port.getHub3Climate.mockResolvedValue({
      ...(await port.getHub3Climate()),
      ...patch,
    });
    await expect(
      service.getClimate(owner, { device: 'climate' }),
    ).rejects.toMatchObject({ code: 'invalid_response' });
  });
  it.each([
    { status: 'accepted', commandAccepted: true },
    { status: 'rejected', commandAccepted: false, reason: 'device_offline' },
    { status: 'unknown', commandAccepted: null, reason: 'timeout' },
    {
      status: 'not_attempted',
      commandAccepted: false,
      reason: 'network_error',
    },
  ] as const)(
    'preserves $status without claiming physical state',
    async (outcome) => {
      const { service, port } = setup();
      port.turnLightOff.mockResolvedValue(outcome);
      expect(await service.turnLightOff(owner, { device: 'light' })).toEqual({
        device: 'light',
        action: 'turn_light_off',
        actualState: 'unknown',
        stateVerified: false,
        ...outcome,
      });
      expect(port.turnLightOff).toHaveBeenCalledOnce();
    },
  );
});
