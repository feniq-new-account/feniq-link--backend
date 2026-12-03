# Security audit — 2026-12-03

Scope: backend (Node/Express/MongoDB), web panel (React), Flutter app, marketing site,
GitHub Actions, Render config. Requested by the owner: install and run every security
skill, fix everything, merge.

## Tools run (all free / open source)

| Tool | Result |
|---|---|
| `npm audit` backend | 18 → **0** (3 critical, 7 high fixed: mongoose sanitizeFilter, websocket-driver, cross-spawn, ws, engine.io, fast-xml-parser, …) |
| `npm audit` web | 9 → **0** (react-router, vite, vitest, ws, source-map-js) |
| `osv-scanner` phoenix/pubspec.lock | 0 (209 packages) |
| `gitleaks` tree + full history | 0 real secrets (only test fixtures and the public Firebase client config) |
| Semgrep via Trail of Bits runner (12 rulesets incl. trailofbits/elttam/apiiro) | 456 raw → 2 real (GCM tag length, `eval` in a local tool), 53 unpinned actions |
| Route-auth walk (new test) | 316 routes, 14 public — all intended |
| Manual review with ToB checklists (insecure-defaults, sharp-edges, agentic-actions-auditor, firebase-apk-scanner) | below |

## Findings and fixes

| # | Severity | Finding | Fix |
|---|---|---|---|
| 1 | Medium | A ~5 MB .xlsx "zip bomb" inflated to GBs in memory → API crash (any warehouse login, `/warehouse/products/import`; also admin catalog + syndicate imports) | `utils/xlsxGuard.js`: inflate-with-budget (60 MB, 1000 entries) before ExcelJS |
| 2 | Medium | Flutter kept the plaintext password after logout and refilled it; the eye button revealed it on a shared phone | Only the phone is remembered; legacy saved passwords wiped on next launch |
| 3 | Medium | Web panel had no CSP / anti-framing headers (clickjacking on one-click admin actions; localStorage token one XSS away) | `render.yaml` headers: CSP, `X-Frame-Options: DENY`, nosniff, no-referrer; sticker print no longer needs inline script |
| 4 | Low-Med | Logout never revoked the 30-day refresh token server-side | `POST /api/auth/logout` (revokes the presented refresh token); web + Flutter call it |
| 5 | Low-Med | Public Ops workflow printed staff names and money totals into public Actions logs | `scripts/ops/run.js`: role counts only; money amounts → "non-zero (hidden)" |
| 6 | Low | 53 third-party actions on mutable tags, some in jobs holding the APK signing key | All pinned to commit SHAs |
| 7 | Low | DB-backup workflow published per-collection production counts | Only the totals line is published |
| 8 | Low | Admin banner upload had no size cap (memory storage) | 80 MB cap |
| 9 | Low | Android `allowBackup` default true (cart drafts, inbox, offline cache in backups) | `allowBackup="false"` |
| 10 | Low | Placeholder admin WhatsApp number (963900000000) for payment chats | Real support number 0938456457 |
| 11 | Low | AES-GCM decrypt accepted truncated auth tags (Telegram token at rest) | `authTagLength: 16` |
| 12 | Hardening | JWT verify did not pin the algorithm | `algorithms: ['HS256']` on sign + verify |
| 13 | Hardening | Marketing site had no security headers | CSP + DENY framing in render.yaml |
| 14 | Hardening | `eval` on a dict literal in a local catalog tool | `ast.literal_eval` |

## Checked and OK (no change needed)

Auth (bcrypt, lockout, timing-safe OTP, no user enumeration, token revocation, refresh
rotation), all admin routers behind `authorize('admin')` + active-admin check, tenant
scoping on order/return/complaint/debt/invoice/visit-code/trip lookups, role
permissions (reverse = operators, proof review = accountant) enforced server-side,
mass-assignment (bodies destructured), regex search escaped, CSV injection neutralised,
uploads (magic bytes, no SVG, hashed names, traversal-safe), no SSRF, CI inputs via
`env:` only, no `pull_request_target`, APK updater (HTTPS, SHA-256, same signer),
tokens in flutter_secure_storage, no cleartext traffic, only LAUNCHER exported.

## Design notes (not bugs, owner's model)

- Accountant logins can do every warehouse operation except configuring features
  (`warehouseOperate` for all warehouse logins, owner decision 2026-11-17).
- Web access token in localStorage, refresh token in sessionStorage (documented trade-off;
  now backed by CSP).

## Regression guards added

- `backend/test/routeAuthCoverage.test.js` — fails if any new route ships without login.
- `backend/test/securityHardening.test.js` — zip bomb, HS256, GCM tag.
- `.claude/skills/security-audit` + Trail of Bits skills installed under `.claude/skills/`.

## Needs the owner (after merge)

- Deploy API + web panel on Render. **Render Blueprint headers apply on the next
  Blueprint sync** — if the web service was created by hand, add the same headers in
  the Render dashboard (Settings → Headers).
- New APK for the Flutter changes (#2, #4, #9).
