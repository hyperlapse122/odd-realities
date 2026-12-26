const appJson = require('./app.json');

const EMULATOR_ENV_KEYS = Object.freeze({
  url: 'EVEN_EMULATOR_WS_URL',
  token: 'EVEN_EMULATOR_TOKEN',
});

function readEnvValue(env, key) {
  const value = env[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function buildConfig(env, baseConfig) {
  const base = baseConfig ?? appJson.expo;
  if (base === null || typeof base !== 'object' || Array.isArray(base)) {
    throw new Error('app.json expo config must be an object');
  }
  const extra = base.extra !== undefined && base.extra !== null ? { ...base.extra } : {};
  const values = {
    url: readEnvValue(env, EMULATOR_ENV_KEYS.url),
    token: readEnvValue(env, EMULATOR_ENV_KEYS.token),
  };
  const anyPresent = Object.values(values).some((value) => value !== null);
  if (anyPresent) {
    // Keep partial env input in extra so the app reports a visible configuration
    // error instead of silently falling back to hardware BLE.
    extra.evenEmulator = values;
  }
  const config = { ...base };
  if (Object.keys(extra).length > 0) {
    config.extra = extra;
  } else {
    delete config.extra;
  }
  return config;
}

const config = ({ config: resolvedConfig } = {}) =>
  buildConfig(process.env, resolvedConfig ?? appJson.expo);

config.buildConfig = buildConfig;
config.EMULATOR_ENV_KEYS = EMULATOR_ENV_KEYS;

module.exports = config;
