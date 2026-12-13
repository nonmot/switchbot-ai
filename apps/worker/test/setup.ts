import { afterEach, beforeEach, vi } from 'vitest';

// SELF and tests share an isolate. External requests must be explicitly mocked;
// Miniflare also denies network egress if code captures the native fetch early.
beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('Unmocked external fetch is forbidden in Workers tests');
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());
