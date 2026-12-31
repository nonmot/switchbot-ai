import { z } from 'zod';
import {
  deviceAliasSchema,
  deviceReferenceSchema,
  diyButtonLabelSchema,
} from '@switchbot-ai/contracts';
import { AppError } from './errors.js';

const deviceIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const privateDeviceSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.enum(['hub2', 'hub3']),
      alias: deviceAliasSchema,
      deviceId: deviceIdSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal('curtain3'),
      alias: deviceAliasSchema,
      deviceId: deviceIdSchema,
      positionControl: z
        .discriminatedUnion('mode', [
          z.object({ mode: z.literal('standalone') }).strict(),
          z
            .object({
              mode: z.literal('group'),
              memberDeviceIds: z.array(deviceIdSchema).min(2).max(100),
            })
            .strict(),
        ])
        .optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('ir-light'),
      alias: deviceAliasSchema,
      deviceId: deviceIdSchema,
      hubAlias: deviceAliasSchema,
      dedicatedOffConfirmed: z.boolean().default(false),
    })
    .strict(),
]);
export const diyRemoteTypeSchema = z.enum(['DIY Light', 'DIY Air Conditioner']);

const diyRemoteSchema = z
  .object({
    device: deviceReferenceSchema,
    remoteType: diyRemoteTypeSchema,
    buttons: z
      .array(
        z
          .object({
            label: diyButtonLabelSchema,
            command: z
              .string()
              .min(1)
              .max(128)
              .refine((name) => name.trim().length > 0),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();

export const privateDeviceConfigSchema = z
  .object({
    devices: z.array(privateDeviceSchema).max(100),
    diyRemotes: z.array(diyRemoteSchema).max(100).optional(),
  })
  .strict()
  .superRefine((config, ctx) => {
    const remotes = config.diyRemotes ?? [];
    const diyReferences = new Set<string>();
    for (const remote of remotes) {
      const privateCommands = new Set(
        remote.buttons.map(({ command }) => command.trim().toLowerCase()),
      );
      if (
        diyReferences.has(remote.device) ||
        remote.buttons.some(({ label }) => privateCommands.has(label)) ||
        new Set(remote.buttons.map(({ label }) => label)).size !==
          remote.buttons.length
      ) {
        ctx.addIssue({
          code: 'custom',
          message: 'Invalid configured DIY remote',
        });
      }
      diyReferences.add(remote.device);
    }
    const aliases = new Set<string>();
    const ids = new Set<string>();
    for (const device of config.devices) {
      if (aliases.has(device.alias) || ids.has(device.deviceId)) {
        ctx.addIssue({
          code: 'custom',
          message: 'Duplicate configured target',
        });
      }
      if (
        config.devices.some((candidate) => candidate.deviceId === device.alias)
      ) {
        ctx.addIssue({
          code: 'custom',
          message: 'Aliases must differ from all private IDs',
        });
      }
      if (
        device.kind === 'curtain3' &&
        device.positionControl?.mode === 'group'
      ) {
        const members = device.positionControl.memberDeviceIds;
        if (
          !members.includes(device.deviceId) ||
          new Set(members).size !== members.length
        )
          ctx.addIssue({
            code: 'custom',
            message: 'Invalid configured curtain group',
          });
      }
      aliases.add(device.alias);
      ids.add(device.deviceId);
      if (
        device.kind === 'ir-light' &&
        !config.devices.some(
          (parent) =>
            (parent.kind === 'hub2' || parent.kind === 'hub3') &&
            parent.alias === device.hubAlias,
        )
      ) {
        ctx.addIssue({ code: 'custom', message: 'Invalid configured parent' });
      }
    }
  });
export type PrivateDeviceConfig = z.infer<typeof privateDeviceConfigSchema>;
export type PrivateDevice = PrivateDeviceConfig['devices'][number];

export function parsePrivateDeviceConfig(input: unknown): PrivateDeviceConfig {
  const parsed = privateDeviceConfigSchema.safeParse(input);
  if (!parsed.success) throw new AppError('configuration_error');
  return parsed.data;
}
