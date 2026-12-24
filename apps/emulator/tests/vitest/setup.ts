import { setTimeout } from 'node:timers/promises';
import { beforeAll, beforeEach } from 'vitest';

// Booting and driving the firmware are synchronous calls that can block a worker for minutes. Let
// Vitest's pending reports finish first, or its worker RPC times out and fails the run.
beforeAll(() => setTimeout(500));
beforeEach(() => setTimeout(500));
