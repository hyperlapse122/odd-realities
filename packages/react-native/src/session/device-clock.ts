export interface DeviceTimer {
  readonly callback: () => void;
  /** On the clock's own time. */
  dueMs: number;
  host: ReturnType<typeof setTimeout> | null;
}

/**
 * The time the connected devices run on. Real devices share the phone's. An emulator runs its
 * firmware slower than that on a busy computer, so a wait for a device that counted phone time would
 * end before the firmware had its turn. Everything that waits for a device or paces writes to one
 * uses this clock; what waits for the network, a file or the screen does not.
 */
export class DeviceClock {
  private readonly timers = new Set<DeviceTimer>();
  /** The followed emulator's reading, or null while the phone's clock counts. */
  private followedMs: number | null = null;
  /** Keeps `now` continuous when the source changes. */
  private offsetMs = 0;

  now(): number {
    return this.offsetMs + (this.followedMs ?? Date.now());
  }

  setTimeout(callback: () => void, ms: number): DeviceTimer {
    const timer: DeviceTimer = { callback, dueMs: this.now() + Math.max(0, ms), host: null };
    this.timers.add(timer);
    this.arm(timer);
    return timer;
  }

  clearTimeout(timer: DeviceTimer | null | undefined): void {
    if (timer === null || timer === undefined || !this.timers.delete(timer)) return;
    this.disarm(timer);
  }

  /** Counts an emulator's time from here on; call it again with each new reading. */
  follow(timeMs: number): void {
    if (this.followedMs === null) {
      this.offsetMs = this.now() - timeMs;
      this.followedMs = timeMs;
      for (const timer of this.timers) this.disarm(timer);
    }
    this.followedMs = Math.max(this.followedMs, timeMs);
    // A callback can clear a timer that is due as well.
    for (const timer of [...this.timers].sort((a, b) => a.dueMs - b.dueMs)) {
      if (timer.dueMs <= this.now() && this.timers.has(timer)) this.fire(timer);
    }
  }

  /** Goes back to the phone's clock. Running timers keep the time they had left. */
  unfollow(): void {
    if (this.followedMs === null) return;
    this.offsetMs = this.now() - Date.now();
    this.followedMs = null;
    for (const timer of this.timers) this.arm(timer);
  }

  /** How long until the next timer is due, or null without one. */
  untilNextMs(): number | null {
    let next: number | null = null;
    for (const timer of this.timers) next = Math.min(next ?? timer.dueMs, timer.dueMs);
    return next === null ? null : Math.max(0, next - this.now());
  }

  private arm(timer: DeviceTimer): void {
    if (this.followedMs !== null) return;
    timer.host = setTimeout(() => this.fire(timer), Math.max(0, timer.dueMs - this.now()));
  }

  private disarm(timer: DeviceTimer): void {
    if (timer.host !== null) clearTimeout(timer.host);
    timer.host = null;
  }

  private fire(timer: DeviceTimer): void {
    this.timers.delete(timer);
    timer.callback();
  }
}

/** The app's one device clock: at most one emulator is connected at a time. */
export const deviceClock = new DeviceClock();
