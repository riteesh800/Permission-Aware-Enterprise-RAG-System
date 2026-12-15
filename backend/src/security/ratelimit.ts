import { HttpError } from "../errors.js";

export class SlidingWindowLimiter {
  public readonly events = new Map<string, number[]>();

  check(key: string, limit: number, windowSeconds: number): void {
    const now = Date.now() / 1000;
    let bucket = this.events.get(key);
    if (!bucket) {
      bucket = [];
      this.events.set(key, bucket);
    }
    while (bucket.length > 0 && now - bucket[0] > windowSeconds) {
      bucket.shift();
    }
    if (bucket.length >= limit) {
      throw new HttpError(429, "Too many attempts");
    }
    bucket.push(now);
  }

  clear(): void {
    this.events.clear();
  }
}

export const limiter = new SlidingWindowLimiter();

export function rateLimitLogin(host: string): void {
  limiter.check(`login:${host || "unknown"}`, 20, 60);
}

export function rateLimitChat(userId: string): void {
  limiter.check(`chat:${userId}`, 40, 60);
}
