import {
  deviceStatusResultSchema,
  roomLightLevelResultSchema,
  toolInputSchemas,
} from '@switchbot-ai/contracts';
import { z } from 'zod';
import {
  AppError,
  type CommandOutcome,
  type HubClimateReading,
  type HubDeviceType,
  type DeviceStatus,
  type HubStatus,
  type Inventory,
  type PlugPowerReading,
  type SwitchBotPort,
} from '@switchbot-ai/core';

export type SwitchBotFetch = typeof fetch;
export const SWITCHBOT_API_ORIGIN = 'https://api.switch-bot.com';
const credentialValue = z.string().regex(/^[\x21-\x7e]{1,4096}$/);
export const switchBotCredentialsSchema = z
  .object({ token: credentialValue, secret: credentialValue })
  .strict();
export type SwitchBotCredentials = z.infer<typeof switchBotCredentialsSchema>;

export function parseSwitchBotCredentials(
  input: unknown,
): SwitchBotCredentials {
  const parsed = switchBotCredentialsSchema.safeParse(input);
  if (!parsed.success) throw new AppError('configuration_error');
  return parsed.data;
}

/** Base64 is case sensitive. Uses standard Web Crypto in both Node and Workers. */
export async function signSwitchBotRequest(
  credentials: SwitchBotCredentials,
  timestamp: string,
  nonce: string,
): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(credentials.secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(credentials.token + timestamp + nonce),
  );
  return btoa(String.fromCharCode(...new Uint8Array(signature)));
}

const inventorySchema = z.object({
  deviceList: z.array(
    z.object({
      deviceId: z.string().min(1),
      deviceName: z.string().optional(),
      deviceType: z.string().min(1),
      hubDeviceId: z.string().optional(),
      group: z.unknown().optional(),
      master: z.unknown().optional(),
      curtainDevicesIds: z.unknown().optional(),
    }),
  ),
  infraredRemoteList: z.array(
    z.object({
      deviceId: z.string().min(1),
      deviceName: z.string().optional(),
      remoteType: z.string().min(1),
      hubDeviceId: z.string().min(1),
    }),
  ),
});
const hubDeviceTypeSchema = z.enum(['Hub 2', 'Hub 3']);
const deviceStatusSchema = z.object({
  deviceId: z.string().min(1),
  onlineStatus: z.enum(['online', 'offline']).optional(),
});
const hubStatusSchema = deviceStatusSchema.extend({
  deviceType: hubDeviceTypeSchema,
  hubDeviceId: z.string().min(1),
});
const curtainStatusSchema = deviceStatusSchema.extend({
  deviceType: z.literal('Curtain3'),
  slidePosition: z.union([
    deviceStatusResultSchema.shape.openPercent,
    z
      .string()
      .regex(/^(?:0|[1-9][0-9]?|100)(?![\s\S])/)
      .transform(Number),
  ]),
  battery: deviceStatusResultSchema.shape.battery,
  calibrate: z.unknown().optional(),
  group: z.unknown().optional(),
});
const plugStatusSchema = deviceStatusSchema.extend({
  deviceType: z.literal('Plug Mini (JP)'),
  power: z
    .enum(['on', 'off', 'ON', 'OFF'])
    .transform((power): PlugPowerReading['power'] =>
      power === 'on' || power === 'ON' ? 'on' : 'off',
    ),
});
const climateStatusSchema = hubStatusSchema.extend({
  temperature: z.number().finite(),
  humidity: z.number().int().min(0).max(100),
});
const lightStatusSchema = hubStatusSchema.extend({
  lightLevel: roomLightLevelResultSchema.shape.lightLevel,
});
const responseSchema = z.object({
  statusCode: z.number().int(),
  body: z.unknown().optional(),
  message: z.string().optional(),
});
// The Bot and IR command examples document an empty body.
// Unrecognized response shapes leave acceptance unconfirmed.
const emptyAcknowledgementSchema = z.object({}).strict();
const rejectionEnvelopeSchema = z.object({
  statusCode: z.number().int().optional(),
  body: emptyAcknowledgementSchema.optional(),
  message: z.string().optional(),
});
const privateDeviceIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const rejectionStatuses = new Set([400, 401, 403, 404, 405, 422, 429]);
const apiRejections = new Set([151, 152, 160, 161, 171]);

function apiCode(data: unknown): number | undefined {
  if (
    typeof data !== 'object' ||
    data === null ||
    !('statusCode' in data) ||
    typeof data.statusCode !== 'number'
  )
    return undefined;
  return data.statusCode;
}
function reasonFor(
  httpStatus: number,
  code: number | undefined,
): AppError['code'] {
  if (httpStatus === 401 || httpStatus === 403) return 'access_denied_or_quota';
  if (httpStatus === 429) return 'rate_limited';
  switch (code) {
    case 151:
      return 'kind_mismatch';
    case 152:
      return 'missing_device';
    case 160:
      return 'unsupported_operation';
    case 161:
      return 'device_offline';
    case 171:
      return 'hub_offline';
    case 190:
      return 'upstream_error';
    default:
      return httpStatus >= 500 ? 'upstream_error' : 'invalid_response';
  }
}

async function boundedJson(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<unknown> {
  const length = response.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes)) {
    void response.body?.cancel().catch(() => undefined);
    throw new AppError('invalid_response');
  }
  if (!response.body) throw new AppError('invalid_response');
  const reader = response.body.getReader();
  const abort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (signal.aborted) throw new AppError('timeout');
      if (next.done) break;
      size += next.value.byteLength;
      if (size > maxBytes) throw new AppError('invalid_response');
      chunks.push(next.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    try {
      return JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(bytes),
      ) as unknown;
    } catch {
      throw new AppError('invalid_response');
    }
  } finally {
    signal.removeEventListener('abort', abort);
    // Never wait for a broken upstream's cancellation before settling the request.
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export interface SwitchBotClientOptions {
  fetch?: SwitchBotFetch;
  now?: () => number;
  nonce?: () => string;
  timeoutMs?: number;
  maxResponseBytes?: number;
}
type CommandBody =
  | {
      command:
        | 'turnOn'
        | 'turnOff'
        | 'setPosition'
        | 'brightnessUp'
        | 'brightnessDown'
        | 'volumeAdd'
        | 'volumeSub'
        | 'channelAdd'
        | 'channelSub'
        | 'SetChannel';
      parameter: string;
      commandType?: 'command';
    }
  | { command: string; parameter: 'default'; commandType: 'customize' };

export function createSwitchBotClient(
  input: unknown,
  options: SwitchBotClientOptions = {},
): SwitchBotPort {
  const credentials = parseSwitchBotCredentials(input);
  const fetcher = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const nonce = options.nonce ?? (() => crypto.randomUUID());
  const timeoutMs = options.timeoutMs ?? 10_000;
  const maxBytes = options.maxResponseBytes ?? 1_048_576;
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 30_000 ||
    !Number.isInteger(maxBytes) ||
    maxBytes < 1 ||
    maxBytes > 1_048_576
  )
    throw new AppError('configuration_error');

  async function request(
    path: string,
    command?: CommandBody,
    onInvoke: () => void = () => undefined,
  ): Promise<{ status: number; data: unknown }> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new AppError('timeout'));
      }, timeoutMs);
    });
    const operation = async () => {
      const timestamp = String(now());
      const requestNonce = nonce();
      const sign = await signSwitchBotRequest(
        credentials,
        timestamp,
        requestNonce,
      );
      if (controller.signal.aborted) throw new AppError('timeout');
      onInvoke();
      const response = await fetcher(`${SWITCHBOT_API_ORIGIN}/v1.1${path}`, {
        method: command ? 'POST' : 'GET',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          Authorization: credentials.token,
          sign,
          t: timestamp,
          nonce: requestNonce,
          'Content-Type': 'application/json',
        },
        ...(command
          ? {
              body: JSON.stringify({
                commandType: 'command',
                ...command,
              }),
            }
          : {}),
      });
      return {
        status: response.status,
        data: await boundedJson(response, maxBytes, controller.signal),
      };
    };
    try {
      return await Promise.race([operation(), deadline]);
    } catch (error) {
      throw error instanceof AppError ? error : new AppError('network_error');
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      // Also release responses rejected before a reader was acquired. Never await it.
      controller.abort();
    }
  }
  async function read(path: string): Promise<unknown> {
    const { status, data } = await request(path);
    const parsed = responseSchema.safeParse(data);
    if (
      status < 200 ||
      status >= 300 ||
      !parsed.success ||
      parsed.data.statusCode !== 100
    )
      throw new AppError(reasonFor(status, apiCode(data)));
    return parsed.data.body;
  }
  async function readDeviceStatus<T extends DeviceStatus>(
    deviceId: string,
    expectedDeviceType: DeviceStatus['deviceType'],
    schema: z.ZodType<T>,
  ): Promise<T> {
    if (!privateDeviceIdSchema.safeParse(deviceId).success)
      throw new AppError('configuration_error');
    const result = schema.safeParse(
      await read(`/devices/${encodeURIComponent(deviceId)}/status`),
    );
    if (
      !result.success ||
      result.data.deviceId !== deviceId ||
      result.data.deviceType !== expectedDeviceType ||
      ('hubDeviceId' in result.data && result.data.hubDeviceId !== deviceId)
    )
      throw new AppError('invalid_response');
    if (result.data.onlineStatus === 'offline')
      throw new AppError('device_offline');
    return result.data;
  }
  function readHubStatus<T extends HubStatus>(
    deviceId: string,
    expectedDeviceType: HubDeviceType,
    schema: z.ZodType<T>,
  ): Promise<T> {
    if (!hubDeviceTypeSchema.safeParse(expectedDeviceType).success)
      throw new AppError('configuration_error');
    return readDeviceStatus(deviceId, expectedDeviceType, schema);
  }
  let referenceKey: Promise<CryptoKey> | undefined;
  const client: SwitchBotPort = {
    async deviceReference(deviceId, context) {
      const encoder = new TextEncoder();
      referenceKey ??= crypto.subtle.importKey(
        'raw',
        encoder.encode(credentials.secret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
      );
      const payload =
        context && 'remoteType' in context
          ? [
              'switchbot-ai/infrared-reference/v1',
              context.hubDeviceId,
              context.remoteType,
              deviceId,
            ]
          : ['switchbot-ai/device-reference/v1', deviceId, context];
      const digest = await crypto.subtle.sign(
        'HMAC',
        await referenceKey,
        encoder.encode(JSON.stringify(payload)),
      );
      return (
        'dev:' +
        Array.from(new Uint8Array(digest, 0, 20), (byte) =>
          byte.toString(16).padStart(2, '0'),
        ).join('')
      );
    },
    getPlugPower(deviceId) {
      return readDeviceStatus(deviceId, 'Plug Mini (JP)', plugStatusSchema);
    },
    setPlugPower(deviceId, power) {
      return sendCommand(deviceId, {
        command: power === 'on' ? 'turnOn' : 'turnOff',
        parameter: 'default',
      });
    },
    async listInventory(): Promise<Inventory> {
      const result = inventorySchema.safeParse(await read('/devices'));
      if (!result.success) throw new AppError('invalid_response');
      return {
        physical: result.data.deviceList,
        infrared: result.data.infraredRemoteList,
      };
    },
    async getHubClimate(
      deviceId: string,
      expectedDeviceType: HubDeviceType,
    ): Promise<HubClimateReading> {
      const reading = await readHubStatus(
        deviceId,
        expectedDeviceType,
        climateStatusSchema,
      );
      return { ...reading, retrievedAt: new Date(now()).toISOString() };
    },
    getHubLightLevel(deviceId: string) {
      return readHubStatus(deviceId, 'Hub 2', lightStatusSchema);
    },
    getCurtainStatus(deviceId: string) {
      return readDeviceStatus(deviceId, 'Curtain3', curtainStatusSchema);
    },
    setLightPower(deviceId, power) {
      return sendCommand(deviceId, {
        command: power === 'on' ? 'turnOn' : 'turnOff',
        parameter: 'default',
      });
    },
    adjustLightBrightness(deviceId, direction) {
      return sendCommand(deviceId, {
        command: direction === 'up' ? 'brightnessUp' : 'brightnessDown',
        parameter: 'default',
      });
    },
    setTvPower(deviceId, power) {
      return sendCommand(deviceId, {
        command: power === 'on' ? 'turnOn' : 'turnOff',
        parameter: 'default',
      });
    },
    adjustTvVolume(deviceId, direction) {
      return sendCommand(deviceId, {
        command: direction === 'up' ? 'volumeAdd' : 'volumeSub',
        parameter: 'default',
      });
    },
    adjustTvChannel(deviceId, direction) {
      return sendCommand(deviceId, {
        command: direction === 'up' ? 'channelAdd' : 'channelSub',
        parameter: 'default',
      });
    },
    setTvChannel(deviceId, channel) {
      return sendCommand(deviceId, {
        command: 'SetChannel',
        parameter: String(channel),
      });
    },
    pressDiyButton(deviceId, command) {
      return sendCommand(deviceId, {
        command,
        commandType: 'customize',
        parameter: 'default',
      });
    },
    turnLightOff(deviceId) {
      return sendCommand(deviceId, {
        command: 'turnOff',
        parameter: 'default',
      });
    },
    async setCurtainPosition(deviceId, openPercent) {
      if (
        !toolInputSchemas.set_curtain_position.shape.openPercent.safeParse(
          openPercent,
        ).success
      )
        return {
          status: 'not_attempted',
          commandAccepted: false,
          reason: 'invalid_input',
        };
      return sendCommand(deviceId, {
        command: 'setPosition',
        parameter: `0,ff,${100 - openPercent}`,
      });
    },
  };

  async function sendCommand(
    deviceId: string,
    command: CommandBody,
  ): Promise<CommandOutcome> {
    if (!privateDeviceIdSchema.safeParse(deviceId).success)
      return {
        status: 'not_attempted',
        commandAccepted: false,
        reason: 'configuration_error',
      };
    let invoked = false;
    try {
      const { status, data } = await request(
        `/devices/${encodeURIComponent(deviceId)}/commands`,
        command,
        () => {
          invoked = true;
        },
      );
      const code = apiCode(data);
      const parsed = responseSchema.safeParse(data);
      if (
        status >= 200 &&
        status < 300 &&
        parsed.success &&
        parsed.data.statusCode === 100 &&
        emptyAcknowledgementSchema.safeParse(parsed.data.body).success
      )
        return { status: 'accepted', commandAccepted: true };
      if (
        status < 500 &&
        status >= 200 &&
        (status < 300 || rejectionStatuses.has(status)) &&
        code !== 100 &&
        rejectionEnvelopeSchema.safeParse(data).success &&
        (rejectionStatuses.has(status) ||
          (code !== undefined && apiRejections.has(code)))
      )
        return {
          status: 'rejected',
          commandAccepted: false,
          reason: reasonFor(status, code),
        };
      return {
        status: 'unknown',
        commandAccepted: null,
        reason: reasonFor(status, code),
      };
    } catch (error) {
      const reason = error instanceof AppError ? error.code : 'network_error';
      return invoked
        ? { status: 'unknown', commandAccepted: null, reason }
        : { status: 'not_attempted', commandAccepted: false, reason };
    }
  }
  return client;
}
