import { z } from 'zod';

/** Harmless compatibility fixture; no device information or operations. */
export const foundationStatusSchema = z.object({
  service: z.literal('switchbot-ai'),
  stage: z.literal('foundation'),
});

export type FoundationStatus = z.infer<typeof foundationStatusSchema>;
