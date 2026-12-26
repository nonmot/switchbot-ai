import { describe, expect, it } from 'vitest';
import { foundationStatusSchema } from '@switchbot-ai/contracts';
import { getFoundationStatus } from './index.js';

describe('foundation result boundary', () => {
  it('produces a shared-schema result without device data', () => {
    expect(foundationStatusSchema.parse(getFoundationStatus())).toEqual({
      service: 'switchbot-ai',
      stage: 'foundation',
    });
    expect(foundationStatusSchema.safeParse({ service: 'other' }).success).toBe(
      false,
    );
  });
});
