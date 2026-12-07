#!/usr/bin/env bash
# Architecture boundary check for learn-mcp-step-21.
#
# What this static check CANNOT catch:
# - Dynamic property access or computed module specifiers (e.g., import(var))
# - Runtime-only logic errors, SQL injection inside parameterized helpers, or
#   missing business-logic checks inside an otherwise valid module boundary.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

for required_dir in src widgets test evals scripts; do
  if [ ! -d "$required_dir" ]; then
    echo "FAIL [structure]: required directory '$required_dir/' is missing."
    exit 1
  fi
done

FAILURES=0

fail_matches() {
  local rule="$1"
  local matches="$2"
  if [ -n "$matches" ]; then
    echo "FAIL [$rule]:"
    echo "$matches"
    FAILURES=$((FAILURES + 1))
  fi
}

# Rule 1: Only src/db.ts may import "pg" (type-only imports allowed) or call set_config('app.tenant_id', ...)
PG_IMPORTS="$(grep -rnE 'from\s+["'\'']pg["'\'']' src/ | grep -v '^src/db\.ts:' | grep -v 'import type' || true)"
fail_matches "Rule 1 (direct pg import outside src/db.ts)" "$PG_IMPORTS"

SET_CONFIG_CALLS="$(grep -rn "set_config('app.tenant_id'" src/ | grep -v '^src/db\.ts:' || true)"
fail_matches "Rule 1 (set_config outside src/db.ts)" "$SET_CONFIG_CALLS"

# Rule 2: Only src/tenant.ts may define tenantKey / tenantObjectName
TENANT_HELPERS="$(grep -rnE 'function (tenantKey|tenantObjectName|createTenantEnvelope)\b' src/ | grep -v '^src/tenant\.ts:' || true)"
fail_matches "Rule 2 (tenant key/DO helper outside src/tenant.ts)" "$TENANT_HELPERS"

# Rule 3: Widgets must never import from ../src or use dangerouslySetInnerHTML
WIDGET_SERVER_IMPORTS="$(grep -rnE 'from\s+["'\'']\.\./src' widgets/ || true)"
fail_matches "Rule 3 (widget importing server src/)" "$WIDGET_SERVER_IMPORTS"

WIDGET_DANGEROUS_HTML="$(grep -rn 'dangerouslySetInnerHTML' widgets/ || true)"
fail_matches "Rule 3 (dangerouslySetInnerHTML in widgets/)" "$WIDGET_DANGEROUS_HTML"

# Rule 4: Tool input schemas (*InputSchema) in src/ must not expose orgId or userId parameters
SCHEMA_TENANT_FIELDS="$(python3 -c '
import glob, re
for p in sorted(glob.glob("src/**/*.ts", recursive=True)):
    txt = open(p).read()
    for m in re.finditer(r"InputSchema\s*=\s*z\.object\(\{([^}]*)\}\)", txt, re.S):
        block = m.group(1)
        for line in block.splitlines():
            if re.match(r"^\s*(orgId|userId)\s*:", line):
                print(f"{p}: {line.strip()}")
' || true)"
fail_matches "Rule 4 (orgId/userId in Zod tool input schema)" "$SCHEMA_TENANT_FIELDS"

# Rule 5: No hardcoded Postgres credentials or live keys in src/
HARDCODED_SECRETS="$(grep -rnE 'postgresql://[^/]+:[^@]+@|sk_live_[A-Za-z0-9]+' src/ || true)"
fail_matches "Rule 5 (hardcoded secret in src/)" "$HARDCODED_SECRETS"

if [ "$FAILURES" -gt 0 ]; then
  echo "Architecture check FAILED ($FAILURES rule violation(s))."
  exit 1
fi

echo "Architecture check PASSED (all 5 boundary rules satisfied)."
