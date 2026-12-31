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

describe.each([
  ['hub2', 'Hub 2', 'Hub 3'],
  ['hub3', 'Hub 3', 'Hub 2'],
] as const)('%s device service', (hubKind, hubType, otherHubType) => {
  const owner: Principal = {
    subject: 'local',
    scopes: ['devices:read', 'devices:control'],
  };
  const config = {
    devices: [
      { kind: hubKind, alias: 'climate', deviceId: 'PRIVATE_HUB' },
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
    physical: [{ deviceId: 'PRIVATE_HUB', deviceType: hubType }],
    infrared: [
      {
        deviceId: 'PRIVATE_IR',
        remoteType: 'Light',
        hubDeviceId: 'PRIVATE_HUB',
      },
    ],
  });
  function setup(configuration: unknown = config) {
    const port = {
      listInventory: vi.fn(async () => inventory()),
      deviceReference: vi.fn<SwitchBotPort['deviceReference']>(),
      getPlugPower: vi.fn<SwitchBotPort['getPlugPower']>(),
      setPlugPower: vi.fn<SwitchBotPort['setPlugPower']>(),
      getHubClimate: vi.fn<SwitchBotPort['getHubClimate']>(async () => ({
        deviceId: 'PRIVATE_HUB',
        hubDeviceId: 'PRIVATE_HUB',
        deviceType: hubType,
        temperature: 21.5,
        humidity: 45,
        retrievedAt: '2026-12-13T00:00:00.000Z',
      })),
      getHubLightLevel: vi.fn<SwitchBotPort['getHubLightLevel']>(async () => ({
        deviceId: 'PRIVATE_HUB',
        hubDeviceId: 'PRIVATE_HUB',
        deviceType: hubType,
        lightLevel: 1,
      })),
      getCurtainStatus: vi.fn<SwitchBotPort['getCurtainStatus']>(async () => ({
        deviceId: 'PRIVATE_CURTAIN',
        deviceType: 'Curtain3',
        slidePosition: 0,
        battery: 80,
      })),
      setCurtainPosition: vi.fn<SwitchBotPort['setCurtainPosition']>(
        async () => ({
          status: 'accepted',
          commandAccepted: true,
        }),
      ),
      setLightPower: vi.fn<SwitchBotPort['setLightPower']>(async () => ({
        status: 'accepted',
        commandAccepted: true,
      })),
      adjustLightBrightness: vi.fn<SwitchBotPort['adjustLightBrightness']>(
        async () => ({ status: 'accepted', commandAccepted: true }),
      ),
      setTvPower: vi.fn<SwitchBotPort['setTvPower']>(),
      adjustTvVolume: vi.fn<SwitchBotPort['adjustTvVolume']>(),
      adjustTvChannel: vi.fn<SwitchBotPort['adjustTvChannel']>(),
      setTvChannel: vi.fn<SwitchBotPort['setTvChannel']>(),
      pressDiyButton: vi.fn<SwitchBotPort['pressDiyButton']>(),
      turnLightOff: vi.fn<SwitchBotPort['turnLightOff']>(async () => ({
        status: 'accepted',
        commandAccepted: true,
      })),
    };
    return { service: createDeviceService(configuration, port), port };
  }
  it('requires control scope and a current unique DIY target before dispatch', async () => {
    const device = 'dev:' + 'a'.repeat(40);
    const { service, port } = setup({
      devices: [],
      diyRemotes: [
        {
          device,
          remoteType: 'DIY Air Conditioner',
          buttons: [{ label: 'evening', command: 'PRIVATE_LEARNED' }],
        },
      ],
    });
    const readOnly: Principal = { ...owner, scopes: ['devices:read'] };
    const args = { device, button: 'dev:' + 'c'.repeat(40) };
    const raw = inventory();
    raw.infrared[0]!.remoteType = 'DIY Air Conditioner';
    port.listInventory.mockResolvedValue(raw);
    port.deviceReference.mockImplementation(async (id) =>
      id === 'PRIVATE_IR'
        ? device
        : id.startsWith('[')
          ? args.button
          : 'dev:' + 'b'.repeat(40),
    );
    for (const result of [
      await service.pressDiyButton(readOnly, args),
      await service.adjustTvVolume(readOnly, { device, direction: 'up' }),
    ]) {
      expect(result).toMatchObject({
        status: 'not_attempted',
        reason: 'access_denied',
      });
    }
    expect(port.listInventory).not.toHaveBeenCalled();
    expect(
      (await service.discoverDevices(readOnly)).discoveredDevices[1],
    ).toMatchObject({
      buttons: [{ label: 'evening', reference: args.button }],
    });
    raw.infrared[0]!.remoteType = 'DIY Light';
    expect(await service.pressDiyButton(owner, args)).toMatchObject({
      status: 'not_attempted',
      reason: 'unsupported_operation',
    });
    raw.infrared[0]!.remoteType = 'DIY Air Conditioner';
    raw.physical.push(raw.physical[0]!);
    expect(await service.pressDiyButton(owner, args)).toMatchObject({
      status: 'not_attempted',
      reason: 'parent_mismatch',
    });
    expect(port.pressDiyButton).not.toHaveBeenCalled();
    raw.physical.pop();
    port.pressDiyButton.mockRejectedValueOnce(new Error('PRIVATE_LEARNED'));
    const outcome = await service.pressDiyButton(owner, args);
    expect(outcome).toMatchObject({
      status: 'unknown',
      commandAccepted: null,
      stateVerified: false,
    });
    expect(JSON.stringify(outcome)).not.toContain('PRIVATE_LEARNED');
    expect(port.pressDiyButton).toHaveBeenCalledExactlyOnceWith(
      'PRIVATE_IR',
      'PRIVATE_LEARNED',
    );
  });

  it('discovers a standard Light and rechecks its type and unique physical hub before every write', async () => {
    const { service, port } = setup({ devices: [] });
    const device = 'dev:' + 'a'.repeat(40);
    port.deviceReference.mockImplementation(async (id) =>
      id === 'PRIVATE_IR' ? device : 'dev:' + 'b'.repeat(40),
    );
    expect(
      (await service.discoverDevices(owner)).discoveredDevices[1],
    ).toMatchObject({
      device,
      capabilities: ['set_light_power', 'adjust_light_brightness'],
      availability: 'supported',
    });
    expect(
      await service.setLightPower(
        { ...owner, scopes: ['devices:read'] },
        { device, power: 'off' },
      ),
    ).toMatchObject({
      status: 'not_attempted',
      reason: 'access_denied',
    });
    expect(port.listInventory).toHaveBeenCalledOnce();
    const missing = inventory();
    missing.physical = [];
    const duplicate = inventory();
    duplicate.physical.push(duplicate.physical[0]!);
    const wrong = inventory();
    wrong.physical[0]!.deviceType = 'Bot';
    const infraredParent = inventory();
    infraredParent.infrared.push({
      deviceId: 'PRIVATE_HUB',
      remoteType: 'TV',
      hubDeviceId: 'OTHER_HUB',
    });
    for (const current of [missing, duplicate, wrong, infraredParent]) {
      port.listInventory
        .mockResolvedValueOnce(current)
        .mockResolvedValueOnce(current);
      expect(
        (await service.discoverDevices(owner)).discoveredDevices.find(
          (entry) => entry.device === device,
        ),
      ).toMatchObject({
        availability: 'unsupported',
        capabilities: [],
      });
      expect(
        await service.adjustLightBrightness(owner, { device, direction: 'up' }),
      ).toMatchObject({
        status: 'not_attempted',
        reason: 'parent_mismatch',
      });
    }
    for (const remoteType of ['TV', 'DIY Light', 'Others']) {
      const current = inventory();
      current.infrared[0]!.remoteType = remoteType;
      port.listInventory.mockResolvedValueOnce(current);
      expect(
        await service.setLightPower(owner, { device, power: 'on' }),
      ).toMatchObject({
        status: 'not_attempted',
        reason: 'unsupported_operation',
      });
    }
    expect(port.adjustLightBrightness).not.toHaveBeenCalled();
    expect(port.setLightPower).not.toHaveBeenCalled();
    expect(
      await service.setLightPower(owner, { device, power: 'on' }),
    ).toMatchObject({
      status: 'accepted',
      requestedPower: 'on',
      actualState: 'unknown',
      stateVerified: false,
    });
    expect(port.setLightPower).toHaveBeenCalledExactlyOnceWith(
      'PRIVATE_IR',
      'on',
    );
  });

  it('preserves the manual dedicated OFF restriction for the same discovered Light', async () => {
    const { service, port } = setup({
      devices: [
        config.devices[0],
        { ...config.devices[1], dedicatedOffConfirmed: false },
      ],
    });
    const device = 'dev:' + 'a'.repeat(40);
    port.deviceReference.mockImplementation(async (id) =>
      id === 'PRIVATE_IR' ? device : 'dev:' + 'b'.repeat(40),
    );
    expect(
      await service.setLightPower(owner, { device, power: 'off' }),
    ).toMatchObject({
      status: 'not_attempted',
      reason: 'unsupported_operation',
    });
    expect(port.setLightPower).not.toHaveBeenCalled();
    expect(
      await service.setLightPower(owner, { device, power: 'on' }),
    ).toMatchObject({ status: 'accepted' });
    expect(
      await service.adjustLightBrightness(owner, { device, direction: 'down' }),
    ).toMatchObject({ status: 'accepted' });
  });

  function noCalls(port: ReturnType<typeof setup>['port']) {
    expect(port.listInventory).not.toHaveBeenCalled();
    expect(port.getHubClimate).not.toHaveBeenCalled();
    expect(port.getHubLightLevel).not.toHaveBeenCalled();
    expect(port.getCurtainStatus).not.toHaveBeenCalled();
    expect(port.turnLightOff).not.toHaveBeenCalled();
    expect(port.setCurtainPosition).not.toHaveBeenCalled();
  }

  it('redacts embedded inventory IDs and rejects duplicate discovery references before sending', async () => {
    const { service, port } = setup({ devices: [] });
    const ref = 'dev:' + 'a'.repeat(40);
    const duplicate = 'dev:' + 'b'.repeat(40);
    const deviceId = 'PRIVATE_PLUG';
    port.deviceReference.mockImplementation(async (id) =>
      id === deviceId ? ref : duplicate,
    );
    const fresh: Inventory = {
      physical: [
        {
          deviceId,
          deviceType: 'Plug Mini (JP)',
          deviceName: 'embedded_private_plug_label',
        },
        {
          deviceId: 'PRIVATE_OTHER',
          deviceType: 'unknown[PRIVATE_MEMBER]model',
          deviceName: 'embedded_PRIVATE_PARENT_label',
          hubDeviceId: 'PRIVATE_PARENT',
          curtainDevicesIds: ['PRIVATE_MEMBER'],
        },
      ],
      infrared: [
        {
          deviceId: 'PRIVATE_REMOTE',
          remoteType: 'TV',
          hubDeviceId: 'PRIVATE_PARENT',
        },
      ],
    };
    port.listInventory.mockResolvedValue(fresh);
    const result = await service.discoverDevices(owner);
    expect(JSON.stringify(result)).not.toMatch(
      /PRIVATE_(PLUG|PARENT|MEMBER|REMOTE|OTHER)/i,
    );
    expect(result.discoveredDevices).toEqual([
      {
        device: ref,
        source: 'physical',
        model: 'Plug Mini (JP)',
        capabilities: ['get_plug_power', 'set_plug_power'],
        availability: 'supported',
      },
      {
        device: null,
        source: 'physical',
        model: '[redacted]',
        capabilities: [],
        availability: 'duplicate_device',
      },
      {
        device: null,
        source: 'infrared',
        model: 'TV',
        capabilities: [],
        availability: 'duplicate_device',
      },
    ]);
    await expect(
      service.setPlugPower(
        { ...owner, scopes: ['devices:read'] },
        { device: ref, power: 'on' },
      ),
    ).resolves.toMatchObject({
      status: 'not_attempted',
      reason: 'access_denied',
    });
    expect(port.listInventory).toHaveBeenCalledTimes(1);
    await expect(
      service.setPlugPower(owner, { device: duplicate, power: 'on' }),
    ).resolves.toMatchObject({
      status: 'not_attempted',
      reason: 'duplicate_device',
    });
    port.listInventory.mockResolvedValue({ ...fresh, physical: [] });
    await expect(
      service.setPlugPower(owner, { device: ref, power: 'on' }),
    ).resolves.toMatchObject({
      status: 'not_attempted',
      reason: 'unknown_device',
    });
    expect(port.setPlugPower).not.toHaveBeenCalled();
  });

  it('controls only a discovered group representative after checking all members and rejects regrouped references', async () => {
    const { service, port } = setup({ devices: [] });
    const references = new Map<string, string>();
    port.deviceReference.mockImplementation(async (id, members) => {
      const key = JSON.stringify([id, members]);
      const existing = references.get(key);
      if (existing) return existing;
      const reference =
        'dev:' + (references.size + 1).toString(16).padStart(40, '0');
      references.set(key, reference);
      return reference;
    });
    function group(follower: string): Inventory {
      const ids = ['LEADER_ID', follower];
      return {
        physical: ids.map((id, index) => ({
          deviceId: id,
          deviceType: 'Curtain3',
          group: true,
          master: index === 0,
          curtainDevicesIds: index === 0 ? ids : [...ids].reverse(),
        })),
        infrared: [],
      };
    }
    const grouped = group('FOLLOWER_ID');
    port.listInventory.mockResolvedValue(grouped);
    const {
      discoveredDevices: [master, follower],
    } = await service.discoverDevices(owner);
    expect(master?.capabilities).toEqual([
      'get_device_status',
      'set_curtain_position',
    ]);
    expect(follower?.capabilities).toEqual(['get_device_status']);
    const input = { device: master?.device, openPercent: 50 };
    port.getCurtainStatus.mockImplementation(async (id) => ({
      deviceId: id,
      deviceType: 'Curtain3',
      group: true,
      calibrate: id === 'LEADER_ID',
      slidePosition: 30,
      battery: 80,
    }));
    await expect(
      service.setCurtainPosition(owner, input),
    ).resolves.toMatchObject({
      status: 'not_attempted',
      reason: 'unsupported_operation',
    });
    await expect(
      service.setCurtainPosition(owner, { ...input, device: follower?.device }),
    ).resolves.toMatchObject({
      status: 'not_attempted',
      reason: 'unsupported_operation',
    });
    expect(port.setCurtainPosition).not.toHaveBeenCalled();
    port.getCurtainStatus.mockImplementation(async (id) => ({
      deviceId: id,
      deviceType: 'Curtain3',
      group: true,
      calibrate: true,
      slidePosition: 30,
      battery: 80,
    }));
    port.listInventory.mockResolvedValue({
      ...grouped,
      physical: [...grouped.physical].reverse(),
    });
    await expect(
      service.setCurtainPosition(owner, input),
    ).resolves.toMatchObject({ status: 'accepted' });
    expect(port.setCurtainPosition).toHaveBeenCalledExactlyOnceWith(
      'LEADER_ID',
      50,
    );
    port.listInventory.mockResolvedValue(group('NEW_FOLLOWER_ID'));
    await expect(
      service.setCurtainPosition(owner, input),
    ).resolves.toMatchObject({
      status: 'not_attempted',
      reason: 'unknown_device',
    });
    expect(port.setCurtainPosition).toHaveBeenCalledTimes(1);
  });

  it('requires explicit position opt-in and control scope before any upstream access', async () => {
    const curtain = {
      kind: 'curtain3',
      alias: 'curtain',
      deviceId: 'PRIVATE_CURTAIN',
    };
    const input = { device: 'curtain', openPercent: 50 };
    const disabled = setup({ devices: [curtain] });
    expect(
      await disabled.service.setCurtainPosition(owner, input),
    ).toMatchObject({
      status: 'not_attempted',
      reason: 'unsupported_operation',
    });
    noCalls(disabled.port);
    const enabled = setup({
      devices: [{ ...curtain, positionControl: { mode: 'standalone' } }],
    });
    expect(
      await enabled.service.setCurtainPosition(
        { ...owner, scopes: ['devices:read'] },
        input,
      ),
    ).toMatchObject({
      status: 'not_attempted',
      reason: 'access_denied',
    });
    noCalls(enabled.port);
  });

  it('revalidates the whole group and its representative before sending exactly one position command', async () => {
    const representative = 'PRIVATE_CURTAIN';
    const follower = 'PRIVATE_FOLLOWER';
    const memberDeviceIds = [representative, follower];
    const { service, port } = setup({
      devices: [
        {
          kind: 'curtain3',
          alias: 'curtain',
          deviceId: representative,
          positionControl: { mode: 'group', memberDeviceIds },
        },
      ],
    });
    const input = { device: 'curtain', openPercent: 50 };
    const row = {
      deviceType: 'Curtain3',
      group: true,
      curtainDevicesIds: [follower, representative],
    };
    const master = { ...row, deviceId: representative, master: true };
    const member = { ...row, deviceId: follower, master: false };
    const current = { physical: [master, member], infrared: [] };
    for (const physical of [
      [master],
      [
        { ...master, master: false },
        { ...member, master: true },
      ],
      [master, { ...member, curtainDevicesIds: [representative, 'OTHER'] }],
      [
        master,
        { ...member, curtainDevicesIds: [representative, representative] },
      ],
      [master, { ...member, group: undefined }],
      [master, member, member],
    ]) {
      port.listInventory.mockResolvedValueOnce({ physical, infrared: [] });
      expect(await service.setCurtainPosition(owner, input)).toMatchObject({
        status: 'not_attempted',
        reason: 'unsupported_operation',
      });
    }
    expect(port.getCurtainStatus).not.toHaveBeenCalled();
    port.listInventory.mockResolvedValue(current);
    const reading = {
      deviceId: representative,
      deviceType: 'Curtain3' as const,
      slidePosition: 0,
      battery: 80,
    };
    for (const [badFollower, reason] of [
      [{ calibrate: false, group: true }, 'unsupported_operation'],
      [{ group: true }, 'unsupported_operation'],
      [{ calibrate: true, group: false }, 'unsupported_operation'],
      [
        { calibrate: true, group: true, onlineStatus: 'offline' },
        'device_offline',
      ],
      [
        { calibrate: true, group: true, deviceId: representative },
        'invalid_response',
      ],
    ] as const) {
      port.getCurtainStatus.mockImplementation(async (id) => ({
        ...reading,
        deviceId: id,
        ...(id === follower ? badFollower : { calibrate: true, group: true }),
      }));
      expect(await service.setCurtainPosition(owner, input)).toMatchObject({
        status: 'not_attempted',
        reason,
      });
      expect(port.getCurtainStatus).toHaveBeenCalledWith(follower);
    }
    expect(port.setCurtainPosition).not.toHaveBeenCalled();
    port.getCurtainStatus.mockImplementation(async (id) => ({
      ...reading,
      deviceId: id,
      calibrate: true,
      group: true,
    }));
    expect(await service.setCurtainPosition(owner, input)).toEqual({
      device: 'curtain',
      action: 'set_curtain_position',
      requestedOpenPercent: 50,
      status: 'accepted',
      commandAccepted: true,
      actualState: 'unknown',
      stateVerified: false,
    });
    expect(port.setCurtainPosition).toHaveBeenCalledExactlyOnceWith(
      representative,
      50,
    );
    port.listInventory.mockResolvedValueOnce({
      physical: [master],
      infrared: [],
    });
    expect(await service.setCurtainPosition(owner, input)).toMatchObject({
      status: 'not_attempted',
    });
    expect(port.setCurtainPosition).toHaveBeenCalledOnce();
  });

  it('rejects missing read scope and non-Curtain3 targets before upstream access', async () => {
    const { service, port } = setup();
    const input = { device: 'climate' };
    await expect(
      service.getDeviceStatus({ ...owner, scopes: ['devices:control'] }, input),
    ).rejects.toMatchObject({ code: 'access_denied' });
    await expect(service.getDeviceStatus(owner, input)).rejects.toMatchObject({
      code: 'unsupported_operation',
    });
    noCalls(port);
  });

  it('checks fresh Curtain3 inventory on every read and validates status identity', async () => {
    const { service, port } = setup({
      devices: [
        { kind: 'curtain3', alias: 'curtain', deviceId: 'PRIVATE_CURTAIN' },
      ],
    });
    const current: Inventory = {
      physical: [{ deviceId: 'PRIVATE_CURTAIN', deviceType: 'Curtain3' }],
      infrared: [],
    };
    port.listInventory.mockResolvedValue(current);
    const input = { device: 'curtain' };
    await expect(service.getDeviceStatus(owner, input)).resolves.toEqual({
      device: 'curtain',
      openPercent: 100,
      battery: 80,
    });
    port.listInventory.mockResolvedValueOnce({
      ...current,
      physical: [{ deviceId: 'PRIVATE_CURTAIN', deviceType: 'Curtain' }],
    });
    await expect(service.getDeviceStatus(owner, input)).rejects.toMatchObject({
      code: 'kind_mismatch',
    });
    expect(port.getCurtainStatus).toHaveBeenCalledExactlyOnceWith(
      'PRIVATE_CURTAIN',
    );
    port.getCurtainStatus.mockResolvedValueOnce({
      deviceId: 'OTHER_CURTAIN',
      deviceType: 'Curtain3',
      slidePosition: 0,
      battery: 80,
    });
    await expect(service.getDeviceStatus(owner, input)).rejects.toMatchObject({
      code: 'invalid_response',
    });
    expect(port.listInventory).toHaveBeenCalledTimes(3);
  });

  it('requires read scope before room light inventory access', async () => {
    const { service, port } = setup();
    await expect(
      service.getRoomLightLevel(
        { ...owner, scopes: ['devices:control'] },
        { device: 'climate' },
      ),
    ).rejects.toThrow(new AppError('access_denied'));
    noCalls(port);
  });

  it('reads room light only from a configured Hub 2', async () => {
    const { service, port } = setup();
    const result = executeTool(service, owner, 'get_room_light_level', {
      device: 'climate',
    });
    if (hubKind === 'hub2') {
      await expect(result).resolves.toEqual({
        device: 'climate',
        lightLevel: 1,
      });
      expect(port.getHubLightLevel).toHaveBeenCalledExactlyOnceWith(
        'PRIVATE_HUB',
      );
      expect(port.getHubClimate).not.toHaveBeenCalled();
    } else {
      await expect(result).rejects.toThrow(
        new AppError('unsupported_operation'),
      );
      noCalls(port);
    }
  });

  describe('strict private configuration and public contracts', () => {
    it('keeps DIY command names distinct from public labels', () => {
      expect(() =>
        parsePrivateDeviceConfig({
          devices: [],
          diyRemotes: [
            {
              device: 'dev:' + 'a'.repeat(40),
              remoteType: 'DIY Light',
              buttons: [{ label: 'power-on', command: 'Power-On' }],
            },
          ],
        }),
      ).toThrow();
    });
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
        devices: [
          { kind: 'hub3', alias: 'PRIVATE_ID', deviceId: 'PRIVATE_ID' },
        ],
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
        service.getClimate(owner, {
          device: 'climate',
          deviceId: 'PRIVATE_HUB',
        }),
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
          {
            alias: 'climate',
            kind: hubKind,
            readable: ['climate'],
            actions: [],
          },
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
            { deviceId: 'PRIVATE_IR', deviceType: hubType },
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
            { deviceId: 'PRIVATE_IR', deviceType: hubType },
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
        physical: [{ deviceId: 'PRIVATE_HUB', deviceType: otherHubType }],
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
      expect(port.getHubClimate).not.toHaveBeenCalled();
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
      expect(port.getHubClimate).toHaveBeenCalledOnce();
      expect(port.getHubClimate).toHaveBeenCalledWith('PRIVATE_HUB', hubType);
      expect(port.turnLightOff).not.toHaveBeenCalled();
    });
    it.each([
      { deviceId: 'OTHER' },
      { hubDeviceId: 'OTHER' },
      { deviceType: otherHubType },
      { temperature: Number.NaN },
      { temperature: Number.POSITIVE_INFINITY },
      { humidity: -1 },
      { humidity: 101 },
      { humidity: 40.5 },
    ])('rejects stale target or invalid climate fields %j', async (patch) => {
      const { service, port } = setup();
      port.getHubClimate.mockResolvedValue({
        ...(await port.getHubClimate('PRIVATE_HUB', hubType)),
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

  it.each([
    'swapped',
    'missing',
    'duplicate',
    'cross-list-duplicate',
    'wrong-parent',
    'wrong-id',
  ] as const)(
    'blocks climate/status and linked IR commands for %s Hub inventory',
    async (fault) => {
      const { service, port } = setup();
      const raw = inventory();
      if (fault === 'swapped') raw.physical[0]!.deviceType = otherHubType;
      if (fault === 'missing') raw.physical = [];
      if (fault === 'duplicate') raw.physical.push({ ...raw.physical[0]! });
      if (fault === 'cross-list-duplicate')
        raw.infrared.push({
          deviceId: 'PRIVATE_HUB',
          remoteType: 'Light',
          hubDeviceId: 'PRIVATE_HUB',
        });
      if (fault === 'wrong-parent') raw.infrared[0]!.hubDeviceId = 'OTHER_HUB';
      if (fault === 'wrong-id') raw.physical[0]!.deviceId = 'OTHER_HUB';
      port.listInventory.mockResolvedValue(raw);
      const listed = await service.listDevices(owner);
      expect(listed.devices.some((device) => device.alias === 'light')).toBe(
        false,
      );
      if (fault !== 'wrong-parent') {
        await expect(
          service.getClimate(owner, { device: 'climate' }),
        ).rejects.toBeInstanceOf(AppError);
        expect(port.getHubClimate).not.toHaveBeenCalled();
      }
      expect(
        await service.turnLightOff(owner, { device: 'light' }),
      ).toMatchObject({
        status: 'not_attempted',
        commandAccepted: false,
        reason: 'parent_mismatch',
      });
      expect(port.turnLightOff).not.toHaveBeenCalled();
    },
  );
  it('requires the configured parent even when a second supported Hub exists', async () => {
    const { service, port } = setup({
      devices: [
        ...config.devices,
        {
          kind: hubKind === 'hub2' ? 'hub3' : 'hub2',
          alias: 'other-hub',
          deviceId: 'OTHER_HUB',
        },
      ],
    });
    const raw = inventory();
    raw.physical.push({ deviceId: 'OTHER_HUB', deviceType: otherHubType });
    raw.infrared[0]!.hubDeviceId = 'OTHER_HUB';
    port.listInventory.mockResolvedValue(raw);
    expect(
      await service.turnLightOff(owner, { device: 'light' }),
    ).toMatchObject({ status: 'not_attempted', reason: 'parent_mismatch' });
    expect(port.turnLightOff).not.toHaveBeenCalled();
  });

  it('rejects explicit offline climate from a faulty port', async () => {
    const { service, port } = setup();
    port.getHubClimate.mockResolvedValue({
      deviceId: 'PRIVATE_HUB',
      hubDeviceId: 'PRIVATE_HUB',
      deviceType: hubType,
      temperature: 20,
      humidity: 50,
      retrievedAt: '2026-12-20T00:00:00.000Z',
      onlineStatus: 'offline',
    });
    await expect(
      service.getClimate(owner, { device: 'climate' }),
    ).rejects.toMatchObject({ code: 'device_offline' });
  });
});
