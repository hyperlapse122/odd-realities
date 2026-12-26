import { root, useEffect, useState } from '@lynx-js/react';
import './App.css';

declare function require(name: string): typeof import('./App');

// Keep the SDK and native modules out of the initial Lepus render.
function Bootstrap() {
  const [ready, setReady] = useState(false);
  useEffect(() => { setReady(true); }, []);
  if (__BACKGROUND__ && ready) {
    const { App } = require('./App');
    return <App />;
  }
  return <view><text>Opening Odd Realities…</text></view>;
}
root.render(<Bootstrap />);
