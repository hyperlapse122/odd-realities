export function requireValue<T>(value: T | null, label: string): T {
  if (value === null) throw new Error(`Expected ${label} to be present`);
  return value;
}

export function requireAt<T>(values: ArrayLike<T>, index: number, label: string): T {
  const value = values[index];
  if (value === undefined) throw new Error(`Expected ${label} at index ${index}`);
  return value;
}
