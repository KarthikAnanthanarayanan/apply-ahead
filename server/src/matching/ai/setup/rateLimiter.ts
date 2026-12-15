const WINDOW_MS = 60_000;

// Limits how many Gemini requests run at once and how many start per minute, starting them first come, first served.
export class RateLimiter {
  private readonly waiting: { size: number; start: () => void }[] = [];
  private readonly started: { at: number; size: number }[] = []; // in the last minute, oldest first
  private inFlight = 0;
  private timer: NodeJS.Timeout | undefined;

  // perMinute counts each request's size: 1, or the texts in an embedding request.
  constructor(private readonly limits: () => { maxInFlight: number; perMinute: number }) {}

  async run<T>(request: () => Promise<T>, size = 1): Promise<T> {
    await new Promise<void>((start) => {
      this.waiting.push({ size, start });
      this.startWaiting();
    });
    try {
      return await request();
    } finally {
      this.inFlight--;
      this.startWaiting();
    }
  }

  private startWaiting(): void {
    const { maxInFlight, perMinute } = this.limits();
    while (this.started.length > 0 && this.started[0]!.at <= Date.now() - WINDOW_MS) this.started.shift();
    let used = this.started.reduce((sum, request) => sum + request.size, 0);
    while (this.waiting.length > 0 && this.inFlight < maxInFlight && used + this.waiting[0]!.size <= perMinute) {
      const { size, start } = this.waiting.shift()!;
      this.inFlight++;
      used += size;
      this.started.push({ at: Date.now(), size });
      start();
    }
    if (this.waiting.length === 0 || this.inFlight >= maxInFlight || this.timer) return;
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        this.startWaiting();
      },
      this.started[0]!.at + WINDOW_MS - Date.now(),
    );
  }
}
