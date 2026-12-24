export const MAX_PENDING_ROLE_OPERATIONS = 3;

export interface EnqueueOptions {
  readonly bypassLimit?: boolean;
  readonly onAdmitted?: () => void;
  readonly onRejected?: () => void;
}

/** Bounded FIFO queue for one device role; counts both running and waiting tasks. */
export class RoleOperationQueue {
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;

  enqueue(task: () => Promise<void>, options: EnqueueOptions = {}): Promise<void> {
    if (options.bypassLimit !== true && this.pending >= MAX_PENDING_ROLE_OPERATIONS) {
      options.onRejected?.();
      return Promise.resolve();
    }
    this.pending += 1;
    options.onAdmitted?.();
    const next = this.tail.then(task, task);
    const release = (): void => {
      this.pending = Math.max(0, this.pending - 1);
    };
    this.tail = next.then(release, release);
    return next;
  }
}
