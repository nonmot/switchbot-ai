import type { FoundationStatus } from '@switchbot-ai/contracts';

export function getFoundationStatus(): FoundationStatus {
  return { service: 'switchbot-ai', stage: 'foundation' };
}
