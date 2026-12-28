# Test the SDK without a device

Use Linux x64 with glibc or Apple silicon macOS. Install Renode on PATH and
supply your own R1 firmware files. The npm package includes the native addon
and board definitions. You do not need Cargo, GPUI, Bluetooth or a phone.

In a Node 24 or newer test project, add these lines to .npmrc. Set
NODE_AUTH_TOKEN to a GitHub token with read:packages access through your
shell or CI secret store. Keep the token out of source control.

```ini
@hyperlapse122:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}
```

```sh
npm install -D --legacy-peer-deps @hyperlapse122/odd-realities-emulator@next \
  @hyperlapse122/odd-realities-react-native@next @hyperlapse122/odd-realities-protocol@next vitest vite ws
export R1_APP=/absolute/path/application.bin
export R1_DAT=/absolute/path/application.dat
```

Use matching R1 files from the same firmware release, for example 2.5.0.0005.
The standalone test skips mobile peer dependencies because it imports only
the SDK's WebSocket transport. Keep the protocol version aligned with the
adapter's peer dependency when pinning versions.

Save this as r1.test.mjs and run `npx vitest run r1.test.mjs`. For Bun,
replace the first import with `import { test, expect } from 'bun:test'`
and run `bun test r1.test.mjs`. Allow time for firmware startup in CI.

```js
import { test, expect } from 'vitest'
import { WebSocket } from 'ws'
import { startGattBridge } from '@hyperlapse122/odd-realities-emulator/bridge'
import { EmulatorGattTransport } from '@hyperlapse122/odd-realities-react-native/emulator'

test('connect to the emulated R1', async () => {
  const bridge = await startGattBridge({
    emulatorOptions: { r1App: process.env.R1_APP, r1Dat: process.env.R1_DAT }
  })
  const { url, token } = bridge.startup()
  const sdk = new EmulatorGattTransport({
    url, token, webSocketFactory: address => new WebSocket(address)
  })
  const scan = new AbortController()
  try {
    let ring
    for await (const device of sdk.scan(scan.signal)) {
      if (device.role === 'r1') {
        ring = device
        break
      }
    }
    expect(ring).toBeDefined()
    const result = await sdk.connect(ring, AbortSignal.timeout(30000))
    if (!result.ok) throw new Error(result.error.message)
    expect(result.value.connected).toBe(true)
    await result.value.disconnect()
  } finally {
    scan.abort()
    try { await sdk.close() } finally { await bridge.close() }
  }
}, 180000)
```
