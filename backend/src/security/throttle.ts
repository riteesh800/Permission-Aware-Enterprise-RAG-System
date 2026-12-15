export class LoginThrottle {
  public readonly failures = new Map<string, number[]>();

  registerFailure(key: string): void {
    const now = Date.now() / 1000;
    let bucket = this.failures.get(key);
    if (!bucket) {
      bucket = [];
      this.failures.set(key, bucket);
    }
    bucket.push(now);
    while (bucket.length > 0 && now - bucket[0] > 3600) {
      bucket.shift();
    }
  }

  registerSuccess(key: string): void {
    this.failures.delete(key);
  }

  isLimited(key: string, maxAttempts: number, windowSeconds: number): boolean {
    const now = Date.now() / 1000;
    const bucket = this.failures.get(key);
    if (!bucket) return false;
    while (bucket.length > 0 && now - bucket[0] > windowSeconds) {
      bucket.shift();
    }
    return bucket.length >= maxAttempts;
  }

  clear(): void {
    this.failures.clear();
  }
}

export const loginThrottle = new LoginThrottle();
