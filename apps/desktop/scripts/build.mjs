// Bundles the Electron main process and preload into self-contained CommonJS files,
// so the packaged app ships no node_modules.
import { build } from 'esbuild';

const common = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  sourcemap: 'linked',
  external: ['electron', 'bufferutil', 'utf-8-validate'],
  logLevel: 'info',
};

await build({ ...common, entryPoints: ['src/main/main.ts'], outfile: 'dist-electron/main.cjs' });
await build({ ...common, entryPoints: ['src/preload/preload.ts'], outfile: 'dist-electron/preload.cjs' });

// The speech model's process: transformers.js bundled in, the native ONNX runtime loaded from
// resources/ort at run time (NODE_PATH), and the image library transformers.js never needs here stubbed.
await build({
  ...common,
  entryPoints: ['src/main/speech-worker.ts'],
  outfile: 'dist-electron/speech-worker.cjs',
  external: [...common.external, 'onnxruntime-node'],
  plugins: [{
    name: 'no-sharp',
    setup(b) {
      b.onResolve({ filter: /^sharp$/ }, () => ({ path: 'sharp', namespace: 'no-sharp' }));
      b.onLoad({ filter: /.*/, namespace: 'no-sharp' }, () => ({ contents: 'module.exports = function sharp() { throw new Error("Images are not handled here."); };', loader: 'js' }));
    },
  }],
  // transformers.js reads import.meta.url for its own paths; the bundle is CommonJS
  define: { 'import.meta.url': '__importMetaUrl' },
  banner: { js: 'const __importMetaUrl = require("url").pathToFileURL(__filename).href;' },
  logLevel: 'warning',
});

// the speech model that ships with the app
await import('./fetch-speech-model.mjs');
