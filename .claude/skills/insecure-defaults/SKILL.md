---
name: insecure-defaults
description: Trail of Bits checklist for fail-open security defaults - fallback secrets, default credentials, debug features left on, permissive CORS/access, weak crypto, fail-open error handling. Use during a security audit of config, env handling and middleware.
---

# Insecure defaults (Trail of Bits)

Read the reference that matches what you are reviewing, then grep the code for each pattern:

- `references/fallback-secrets.md` — `process.env.X || 'default'` for secrets
- `references/default-credentials.md` — seeded/demo accounts reachable in production
- `references/debug-features.md` — stack traces, debug routes, verbose logs in prod
- `references/permissive-access.md` — CORS `*`, open buckets, missing auth on routes
- `references/weak-crypto.md` — MD5/SHA1 for security, ECB, short GCM tags, low bcrypt cost
- `references/fail-open-security.md` — `catch {}` that grants access on error

Report only defaults that are actually reachable in the production configuration
(`render.yaml`, `backend/src/config/env.js`). License: CC BY-SA 4.0, see ../TRAILOFBITS-LICENSE.txt.
