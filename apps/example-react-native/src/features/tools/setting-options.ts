export const languageOptions = [
  [0, 'English'],
  [1, 'Deutsch'],
  [2, 'Français'],
  [3, 'Español'],
  [4, 'Italiano'],
  [5, '日本語'],
  [6, '简体中文'],
  [7, '繁體中文'],
  [8, '\ud55c\uad6d\uc5b4'],
] as const;

export const dashboardOptions = [
  [3, '3 seconds'],
  [5, '5 seconds'],
  [10, '10 seconds'],
  [15, '15 seconds'],
  [0xff55, 'Never'],
] as const;

export const unitOptions = [[0, 'Metric'], [1, 'Imperial']] as const;
export const distanceOptions = [[0, 'Kilometers'], [1, 'Miles']] as const;
export const timeOptions = [[0, '24-hour'], [1, '12-hour']] as const;
export const dateOptions = [[0, 'YYYY/MM/DD'], [1, 'MM/DD/YYYY'], [2, 'DD/MM/YYYY']] as const;
export const temperatureOptions = [[1, 'Celsius (°C)'], [2, 'Fahrenheit (°F)']] as const;

export function settingLabel(options: readonly (readonly [number, string])[], value: number): string {
  return options.find(([code]) => code === value)?.[1] ?? `Firmware code ${value}`;
}
