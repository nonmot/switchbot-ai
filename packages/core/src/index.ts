import type { FoundationStatus } from '@switchbot-ai/contracts';

export function getFoundationStatus(): FoundationStatus {
  return { service: 'switchbot-ai', stage: 'foundation' };
}

export * from './config.js';
export * from './errors.js';
export * from './ports.js';
export * from './devices.js';
