---
name: security-audit
description: Full Feniq security check (server, web panel, Flutter app, CI). Runs the free scanners (npm audit, osv-scanner, gitleaks, Semgrep with the Trail of Bits runner), the route-auth coverage test, then a manual review using the installed Trail of Bits skills. Use when the owner asks "افحص الأمان" / "security audit" / "شوف إذا في ثغرات". Only when asked — never scheduled.
---

# Feniq security audit

Owner decision: free/open-source tools only; never raise MongoDB/Firebase/Cloudinary key
rotation; the public Firebase client key is not a finding. Money-touching fixes need
`money-reviewer` before merge.

## 1. Automated scanners (≈5 min, run in parallel)

```bash
S=/tmp/sec && mkdir -p $S
# dependencies — target is 0 for both, runtime and dev
(cd backend && npm audit) ; (cd web && npm audit)
curl -sSL -o $S/osv https://github.com/google/osv-scanner/releases/download/v2.2.3/osv-scanner_linux_amd64 && chmod +x $S/osv
$S/osv scan source -r phoenix/pubspec.lock
# secrets (working tree + history). Known false positives: test fixtures, the
# public Firebase client config, .serena/graphify caches.
curl -sSL https://github.com/gitleaks/gitleaks/releases/download/v8.28.0/gitleaks_8.28.0_linux_x64.tar.gz | tar xz -C $S gitleaks
$S/gitleaks git . --no-banner --report-path $S/gl.json
# static analysis: see .claude/skills/semgrep/SKILL.md (scripts/run-scans.sh),
# rulesets: p/security-audit p/secrets p/owasp-top-ten p/javascript p/nodejs
# p/express p/jwt p/github-actions + trailofbits/elttam/apiiro third-party rules.
pip install semgrep
```

## 2. Built-in guards (must stay green)

- `backend/test/routeAuthCoverage.test.js` — every route needs `authenticate` except the
  reviewed public allowlist. A new public route must be added there deliberately.
- `backend/test/securityHardening.test.js` — xlsx zip-bomb guard, HS256 pinning, GCM tag.

## 3. Manual review (the installed skills)

`entry-point-analyzer` (attack surface) → `insecure-defaults` (references/) →
`sharp-edges` → `agentic-actions-auditor` (.github/workflows; the repo is PUBLIC, so
logs/summaries/artifacts are public) → `firebase-apk-scanner` → `supply-chain-risk-auditor`
→ `fp-check` on every finding before fixing → `variant-analysis` after each real bug.

Focus areas that matter here: tenant scoping (warehouseId/pharmacyId on every `:id`
lookup), role permissions in `utils/rolePermissions.js`, money paths (transactions,
idempotency), uploads (`middlewares/upload.middleware.js`, `utils/xlsxGuard.js`),
Ops output in public Actions logs (`scripts/ops/run.js` redacts money and names).

## 4. Report

Findings worst-first with file:line, exploit, fix; then fix, test, PR. Last audit:
2026-12-03 (see design-reviews/security-audit-2026-12-03.md).
