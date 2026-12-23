// The real web panel as one script, with mock.js in place of the network.
import { createRequire } from 'module'; import fs from 'fs'; import path from 'path';
const here = import.meta.dirname, W = path.resolve(here, '../../web') + '/'; const req = createRequire(W + 'package.json');
const react = (await import(req.resolve('@vitejs/plugin-react'))).default;
const inline = (p) => `data:image/${path.extname(p).slice(1).replace('svg', 'svg+xml').replace('jpg', 'jpeg')};base64,${fs.readFileSync(W + 'public' + p).toString('base64')}`;
export default { root: here, publicDir: false, configFile: false,
  define: { 'import.meta.env.VITE_API_BASE_URL': '"http://demo.invalid/api"', 'process.env.NODE_ENV': '"production"' },
  resolve: { alias: [{ find: /^socket\.io-client$/, replacement: here + '/io.js' }, { find: /^react-router-dom$/, replacement: here + '/router.js' }], dedupe: ['react', 'react-dom'] },
  plugins: [{ name: 'inline-public', enforce: 'pre', transform(c, id) { if (!id.startsWith(W + 'src')) return; const s = c.replace(/url\('\/fonts\/([^']+)'\)/g, (_, f) => `url(data:font/woff2;base64,${fs.readFileSync(W + 'public/fonts/' + f).toString('base64')})`).replace(/\/images\/[\w./-]+\.(?:png|webp|svg|jpe?g)/g, (p) => (fs.existsSync(W + 'public' + p) ? inline(p) : p)); return s === c ? null : { code: s, map: null }; } }, react()],
  build: { outDir: process.env.DEMO_OUT + '/panel', emptyOutDir: true, cssCodeSplit: false, modulePreload: false, lib: { entry: here + '/entry.js', formats: ['iife'], name: 'FeniqDemo', fileName: () => 'panel.js', cssFileName: 'panel' } } };
