export interface ManagedDevice {
  readonly platform: 'ios' | 'android';
  readonly id: string;
  readonly name: string;
}

export interface MatrixJob {
  readonly platform: 'ios' | 'android';
  readonly device: ManagedDevice;
  readonly args: readonly string[];
}

export function planJobs(devices: readonly ManagedDevice[], only: string | null): MatrixJob[];
