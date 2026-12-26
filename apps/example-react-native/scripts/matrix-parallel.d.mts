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

export function deviceResult(code: number | null, report: {
  readonly verdict: string;
  readonly reason: string | null;
  readonly steps: readonly { readonly id: string; readonly outcome: string }[];
} | null): {
  readonly exitCode: number;
  readonly verdict: string | null;
  readonly reason: string | null;
  readonly actions: number;
  readonly counts: Readonly<Record<string, number>>;
  readonly notPassed: string[];
};
