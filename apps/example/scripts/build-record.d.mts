export interface BuildRecord {
  readonly port: number;
  readonly token: string;
  readonly app: string | null;
  readonly sources: string;
  readonly builtAt: string;
}

export const BUILD_INPUTS: readonly string[];
export function sourceFingerprint(repoRoot: string, inputs?: readonly string[]): string;
export function buildFingerprint(repoRoot: string, settings: Readonly<Record<string, string>>, inputs?: readonly string[]): string;
export function reusableBuild(recordPath: string, fingerprint: string): BuildRecord | null;
