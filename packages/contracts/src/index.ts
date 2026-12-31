import { z } from 'zod';

/** Harmless compatibility fixture; no device information or operations. */
export const foundationStatusSchema = z.object({
  service: z.literal('switchbot-ai'),
  stage: z.literal('foundation'),
});

export type FoundationStatus = z.infer<typeof foundationStatusSchema>;

export const deviceAliasSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/);
export const deviceReferenceSchema = z.string().regex(/^dev:[a-f0-9]{40}$/);
const deviceTargetSchema = z.union([deviceAliasSchema, deviceReferenceSchema]);
const brightnessDirectionSchema = z.enum(['up', 'down']);
const powerSchema = z.enum(['on', 'off']);
export const scopeSchema = z.enum(['devices:read', 'devices:control']);
export type Scope = z.infer<typeof scopeSchema>;
const percentSchema = z.number().int().min(0).max(100);
export const diyButtonLabelSchema = deviceAliasSchema;
const tvChannelSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
export const controlToolNameSchema = z.enum([
  'turn_light_off',
  'set_curtain_position',
  'set_plug_power',
  'set_light_power',
  'set_tv_power',
  'adjust_tv_volume',
  'adjust_tv_channel',
  'set_tv_channel',
  'press_diy_button',
  'adjust_light_brightness',
]);
export const toolNameSchema = z.enum([
  'list_devices',
  'discover_devices',
  'get_plug_power',
  'get_climate',
  'get_room_light_level',
  'get_device_status',
  ...controlToolNameSchema.options,
]);
export type ToolName = z.infer<typeof toolNameSchema>;

export const toolInputSchemas = {
  list_devices: z.object({}).strict(),
  discover_devices: z.object({}).strict(),
  get_plug_power: z.object({ device: deviceReferenceSchema }).strict(),
  set_plug_power: z
    .object({ device: deviceReferenceSchema, power: powerSchema })
    .strict(),
  set_light_power: z
    .object({ device: deviceReferenceSchema, power: powerSchema })
    .strict(),
  adjust_light_brightness: z
    .object({
      device: deviceReferenceSchema,
      direction: brightnessDirectionSchema,
    })
    .strict(),
  set_tv_power: z
    .object({ device: deviceReferenceSchema, power: powerSchema })
    .strict(),
  adjust_tv_volume: z
    .object({
      device: deviceReferenceSchema,
      direction: brightnessDirectionSchema,
    })
    .strict(),
  adjust_tv_channel: z
    .object({
      device: deviceReferenceSchema,
      direction: brightnessDirectionSchema,
    })
    .strict(),
  set_tv_channel: z
    .object({ device: deviceReferenceSchema, channel: tvChannelSchema })
    .strict(),
  press_diy_button: z
    .object({ device: deviceReferenceSchema, button: deviceReferenceSchema })
    .strict(),
  get_climate: z.object({ device: deviceTargetSchema }).strict(),
  get_room_light_level: z.object({ device: deviceTargetSchema }).strict(),
  get_device_status: z.object({ device: deviceTargetSchema }).strict(),
  turn_light_off: z.object({ device: deviceAliasSchema }).strict(),
  set_curtain_position: z
    .object({ device: deviceTargetSchema, openPercent: percentSchema })
    .strict(),
} as const;

export const publicErrorCodeSchema = z.enum([
  'invalid_input',
  'configuration_error',
  'access_denied',
  'unknown_device',
  'unsupported_operation',
  'device_unavailable',
  'kind_mismatch',
  'missing_device',
  'parent_mismatch',
  'duplicate_device',
  'access_denied_or_quota',
  'rate_limited',
  'device_offline',
  'hub_offline',
  'upstream_error',
  'invalid_response',
  'network_error',
  'timeout',
]);
export type PublicErrorCode = z.infer<typeof publicErrorCodeSchema>;
export const publicErrorSchema = z
  .object({ code: publicErrorCodeSchema })
  .strict();

export const deviceSummarySchema = z
  .object({
    alias: deviceAliasSchema,
    kind: z.enum(['hub2', 'hub3', 'curtain3', 'ir-light']),
    readable: z.array(z.enum(['climate', 'status'])),
    actions: z.array(z.literal('turn_light_off')),
  })
  .strict();
export type DeviceSummary = z.infer<typeof deviceSummarySchema>;
export const listDevicesResultSchema = z
  .object({
    devices: z.array(deviceSummarySchema),
    unavailable: z.array(
      z
        .object({
          alias: deviceAliasSchema,
          reason: z.enum([
            'missing_device',
            'kind_mismatch',
            'parent_mismatch',
            'duplicate_device',
          ]),
        })
        .strict(),
    ),
  })
  .strict();
export type ListDevicesResult = z.infer<typeof listDevicesResultSchema>;
export const climateResultSchema = z
  .object({
    device: deviceTargetSchema,
    temperature: z
      .object({ value: z.number().finite(), unit: z.literal('celsius') })
      .strict(),
    humidity: z
      .object({
        value: z.number().int().min(0).max(100),
        unit: z.literal('percent'),
      })
      .strict(),
    retrievedAt: z.iso.datetime(),
    observedAt: z.null(),
  })
  .strict();
export type ClimateResult = z.infer<typeof climateResultSchema>;

export const roomLightLevelResultSchema = z
  .object({
    device: deviceTargetSchema,
    lightLevel: z.number().int().min(1).max(20),
  })
  .strict();
export type RoomLightLevelResult = z.infer<typeof roomLightLevelResultSchema>;

export const deviceStatusResultSchema = z
  .object({
    device: deviceTargetSchema,
    openPercent: percentSchema,
    battery: percentSchema,
  })
  .strict();
export type DeviceStatusResult = z.infer<typeof deviceStatusResultSchema>;

export const discoveryResultSchema = z
  .object({
    discoveredDevices: z.array(
      z
        .object({
          device: deviceReferenceSchema.nullable(),
          name: z.string().optional(),
          source: z.enum(['physical', 'infrared']),
          model: z.string(),
          capabilities: z.array(
            z.enum([
              'get_climate',
              'get_room_light_level',
              'get_device_status',
              'set_curtain_position',
              'get_plug_power',
              'set_plug_power',
              'set_light_power',
              'adjust_light_brightness',
              'press_diy_button',
              'set_tv_channel',
              'adjust_tv_channel',
              'adjust_tv_volume',
              'set_tv_power',
            ]),
          ),
          buttons: z
            .array(
              z
                .object({
                  label: diyButtonLabelSchema,
                  reference: deviceReferenceSchema,
                })
                .strict(),
            )
            .min(1)
            .optional(),
          availability: z.enum([
            'supported',
            'unsupported',
            'duplicate_device',
          ]),
        })
        .strict(),
    ),
  })
  .strict();
export type DiscoveryResult = z.infer<typeof discoveryResultSchema>;
export const plugPowerResultSchema = z
  .object({
    device: deviceReferenceSchema,
    power: powerSchema,
  })
  .strict();

const operationBase = {
  actualState: z.literal('unknown'),
  stateVerified: z.literal(false),
};
function operationResultFor<T extends z.ZodRawShape>(action: T) {
  return z.discriminatedUnion('status', [
    z
      .object({
        ...operationBase,
        ...action,
        status: z.literal('accepted'),
        commandAccepted: z.literal(true),
      })
      .strict(),
    z
      .object({
        ...operationBase,
        ...action,
        status: z.literal('rejected'),
        commandAccepted: z.literal(false),
        reason: publicErrorCodeSchema,
      })
      .strict(),
    z
      .object({
        ...operationBase,
        ...action,
        status: z.literal('unknown'),
        commandAccepted: z.null(),
        reason: publicErrorCodeSchema,
      })
      .strict(),
    z
      .object({
        ...operationBase,
        ...action,
        status: z.literal('not_attempted'),
        commandAccepted: z.literal(false),
        reason: publicErrorCodeSchema,
      })
      .strict(),
  ]);
}
const lightOperationResultSchema = operationResultFor({
  device: deviceAliasSchema,
  action: z.literal('turn_light_off'),
});
const curtainOperationResultSchema = operationResultFor({
  device: deviceTargetSchema,
  action: z.literal('set_curtain_position'),
  requestedOpenPercent: percentSchema,
});
const plugOperationResultSchema = operationResultFor({
  device: deviceReferenceSchema,
  action: z.literal('set_plug_power'),
  requestedPower: powerSchema,
});
const lightPowerOperationResultSchema = operationResultFor({
  device: deviceReferenceSchema,
  action: z.literal('set_light_power'),
  requestedPower: powerSchema,
});
const lightBrightnessOperationResultSchema = operationResultFor({
  device: deviceReferenceSchema,
  action: z.literal('adjust_light_brightness'),
  requestedDirection: brightnessDirectionSchema,
});
const setTvPowerResultSchema = operationResultFor({
  device: deviceReferenceSchema,
  action: z.literal('set_tv_power'),
  requestedPower: powerSchema,
});
const adjustTvVolumeResultSchema = operationResultFor({
  device: deviceReferenceSchema,
  action: z.literal('adjust_tv_volume'),
  requestedDirection: brightnessDirectionSchema,
});
const adjustTvChannelResultSchema = operationResultFor({
  device: deviceReferenceSchema,
  action: z.literal('adjust_tv_channel'),
  requestedDirection: brightnessDirectionSchema,
});
const setTvChannelResultSchema = operationResultFor({
  device: deviceReferenceSchema,
  action: z.literal('set_tv_channel'),
  requestedChannel: tvChannelSchema,
});
const pressDiyButtonResultSchema = operationResultFor({
  device: deviceReferenceSchema,
  action: z.literal('press_diy_button'),
});
export const operationResultSchema = z.union([
  lightOperationResultSchema,
  curtainOperationResultSchema,
  plugOperationResultSchema,
  lightPowerOperationResultSchema,
  lightBrightnessOperationResultSchema,
  pressDiyButtonResultSchema,
  setTvChannelResultSchema,
  adjustTvChannelResultSchema,
  adjustTvVolumeResultSchema,
  setTvPowerResultSchema,
]);
export type OperationResult = z.infer<typeof operationResultSchema>;
export const toolResultSchemas = {
  list_devices: listDevicesResultSchema,
  discover_devices: discoveryResultSchema,
  get_plug_power: plugPowerResultSchema,
  set_plug_power: plugOperationResultSchema,
  set_light_power: lightPowerOperationResultSchema,
  adjust_light_brightness: lightBrightnessOperationResultSchema,
  set_tv_power: setTvPowerResultSchema,
  adjust_tv_volume: adjustTvVolumeResultSchema,
  adjust_tv_channel: adjustTvChannelResultSchema,
  set_tv_channel: setTvChannelResultSchema,
  press_diy_button: pressDiyButtonResultSchema,
  get_climate: climateResultSchema,
  get_room_light_level: roomLightLevelResultSchema,
  get_device_status: deviceStatusResultSchema,
  turn_light_off: lightOperationResultSchema,
  set_curtain_position: curtainOperationResultSchema,
} as const;
export type ToolInputMap = {
  [K in ToolName]: z.infer<(typeof toolInputSchemas)[K]>;
};
export type ToolResultMap = {
  [K in ToolName]: z.infer<(typeof toolResultSchemas)[K]>;
};
export type PublicResult = ToolResultMap[ToolName];
export const publicEnvelopeSchema = z.discriminatedUnion('ok', [
  z
    .object({
      ok: z.literal(true),
      result: z.union([
        listDevicesResultSchema,
        discoveryResultSchema,
        plugPowerResultSchema,
        climateResultSchema,
        roomLightLevelResultSchema,
        deviceStatusResultSchema,
        operationResultSchema,
      ]),
    })
    .strict(),
  z.object({ ok: z.literal(false), error: publicErrorSchema }).strict(),
]);
export type PublicEnvelope = z.infer<typeof publicEnvelopeSchema>;
