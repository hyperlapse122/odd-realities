import 'core-js/actual/array/at.js';
import 'core-js/actual/string/at.js';
import 'core-js/actual/typed-array/at.js';
import 'core-js/actual/url/index.js';
import AbortControllerPolyfill from 'abort-controller';

if (typeof globalThis.AbortController === 'undefined') {
  globalThis.AbortController = AbortControllerPolyfill as typeof AbortController;
}
