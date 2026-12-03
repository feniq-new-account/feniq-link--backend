// Security review 2026-12-03: every API route must run `authenticate`, except
// this exact allowlist. A new public route has to be added here on purpose,
// in review, instead of shipping open by accident.
process.env.JWT_SECRET ||= 'feniq-route-auth-coverage-tests-at-least-32-chars';
process.env.MONGODB_URI ||= 'mongodb://127.0.0.1:27017/unused';

const test = require('node:test');
const assert = require('node:assert/strict');

const PUBLIC_ROUTES = [
  'GET /api/app/status/',
  'GET /api/app/pilot-notice/',
  'GET /api/app/release/',
  'GET /api/app/features/',
  'GET /api/health/',
  'POST /api/auth/otp/send',
  'POST /api/auth/register',
  'POST /api/auth/login',
  'POST /api/auth/login-password',
  'POST /api/auth/refresh',
  'POST /api/auth/logout',
  'POST /api/auth/forgot-password',
  'POST /api/auth/reset-password',
  'POST /api/telegram/webhook',
].sort();

function mountPath(layer) {
  if (layer.path !== undefined && typeof layer.path === 'string') return layer.path;
  return layer.regexp.source
    .replace('^\\', '')
    .replace(/\\\/\?\(\?=\\\/\|\$\)$/, '')
    .replace(/\(\?:\\\/\(\[\^\\\/\]\+\?\)\)/g, '/:param')
    .replace(/\\\//g, '/')
    .replace('/?(?=/|$)', '');
}

function collect(stack, prefix, inherited, authenticate, out) {
  const chain = [...inherited];
  for (const layer of stack) {
    if (layer.route) {
      const handlers = layer.route.stack.map((s) => s.handle);
      const guarded = chain.includes(authenticate) || handlers.includes(authenticate);
      for (const method of Object.keys(layer.route.methods)) {
        out.push({ key: `${method.toUpperCase()} ${prefix}${layer.route.path}`, guarded });
      }
    } else if (layer.handle && Array.isArray(layer.handle.stack)) {
      collect(layer.handle.stack, prefix + mountPath(layer), chain, authenticate, out);
    } else {
      chain.push(layer.handle);
    }
  }
}

test('every API route requires authentication except the reviewed public allowlist', () => {
  const app = require('../src/app');
  const { authenticate } = require('../src/middlewares/auth.middleware');
  const routes = [];
  const root = app._router ? app._router.stack : app.router.stack;
  collect(root, '', [], authenticate, routes);
  assert.ok(routes.length > 200, `route walk found only ${routes.length} routes`);
  const open = [...new Set(routes.filter((r) => !r.guarded).map((r) => r.key))].sort();
  assert.deepEqual(open, PUBLIC_ROUTES);
});
