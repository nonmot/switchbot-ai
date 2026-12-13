import { RequestError } from './security.js';

/** Expired waiters are skipped; running jobs retain their slot until settlement. */
export class SerialQueue {
  private tail: Promise<void> = Promise.resolve();
  private depth = 0;
  constructor(
    private readonly maxDepth = 32,
    private readonly admissionMs = 5_000,
    private readonly now = Date.now,
  ) {}
  run<T>(job: () => Promise<T>): Promise<T> {
    if (this.depth >= this.maxDepth)
      return Promise.reject(new RequestError(503, 'authority_busy'));
    this.depth++;
    const enqueued = this.now();
    return new Promise<T>((resolve, reject) => {
      let state: 'waiting' | 'running' | 'expired' = 'waiting';
      const expire = () => {
        if (state !== 'waiting') return;
        state = 'expired';
        reject(new RequestError(503, 'authority_busy'));
      };
      const timer = setTimeout(expire, this.admissionMs);
      const entry = this.tail.then(async () => {
        if (state === 'waiting' && this.now() - enqueued >= this.admissionMs)
          expire();
        clearTimeout(timer);
        try {
          if (state === 'expired') return;
          state = 'running';
          try {
            resolve(await job());
          } catch (error) {
            reject(error);
          }
        } finally {
          this.depth--;
        }
      });
      // Expired entries retain their depth slot until skipped, bounding the physical queue.
      this.tail = entry.then(
        () => undefined,
        () => undefined,
      );
    });
  }
}
