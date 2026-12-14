#!/usr/bin/env bash
#
# The real-product check in one command, one line per layer: smoke.py installs the newest target/rest-api-browser-*.jar
# and checks it over HTTP, then the Playwright suite runs in a browser, against a local product.sh instance. The whole
# output goes to target/checks/<product>-<version>/ (smoke.log, playwright.log, test-results/summary.json): read it
# when a layer fails. See src/test/product/README.md.
#
#   src/test/product/check.sh [jira|confluence]   the product.sh instance of that product (default: $RAB_PRODUCT, jira)
#   src/test/product/check.sh --matrix            every product that answers on its port (Jira 2992, Confluence 1992),
#                                                 one after the other
#
# Settings (environment):
#   RAB_GREP         Playwright's -g: only the tests whose title matches
#   RAB_SKIP_SMOKE   1: Playwright only, on the plugin already installed
#   RAB_SMOKE_ARGS   more smoke.py arguments, such as --expect-bundle or --jar PATH
#   RAB_WORKERS      Playwright workers (default 3 on a local product)
#   RAB_PARALLEL     1: --matrix checks the products side by side. Two products and six browsers need about 15 GB more
#                    commit memory: without it Windows fails the products' allocations and both JVMs die (seen 2026-12-14)
#
# Exit code: 0 when every layer passed, 1 when one failed, 2 when no product answered.

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$SCRIPT_DIR/../../.." && pwd)"
# these checks install and remove plugins: never against a shared instance (smoke.py refuses one without --allow-remote).
# The URL comes from product.sh (localhost, RAB_HTTP_PORT or the product's port), so smoke.py and Playwright check the
# instance whose version product.sh read.
unset RAB_URL
# CI and most Linux hosts have python3 only, Windows often python only (its python3 may be the Store's stub)
if python3 -c '' >/dev/null 2>&1; then PY=python3; else PY=python; fi

# product.sh's URL or version of a product's instance (empty when it does not answer)
product_field() {
    RAB_PRODUCT="$1" bash "$SCRIPT_DIR/product.sh" status 2>/dev/null | sed -n "s/^$2: *//p"
}
product_version() { product_field "$1" Version; }

check_one() {
    local product="$1" version url dir rc=0 t0 line
    version="$(product_version "$product")"
    url="$(product_field "$product" URL)"
    if [ -z "$version" ]; then
        echo "$product: no product answers (start one with: RAB_PRODUCT=$product src/test/product/product.sh start)"
        return 2
    fi
    dir="$REPO/target/checks/$product-$version"
    rm -rf "$dir"
    mkdir -p "$dir"

    if [ "${RAB_SKIP_SMOKE:-}" != 1 ]; then
        t0=$SECONDS
        # shellcheck disable=SC2086 # RAB_SMOKE_ARGS is a list of arguments
        RAB_VERSION="$version" "$PY" -B "$SCRIPT_DIR/smoke.py" --product "$product" --url "$url" --expect-version "$version" \
            ${RAB_SMOKE_ARGS:-} > "$dir/smoke.log" 2>&1 || rc=1
        line="$(grep -E '^[0-9]+ checks, ' "$dir/smoke.log" | tail -n 1)"
        echo "$product $version smoke:      ${line:-no summary} ($((SECONDS - t0))s)"
        grep -E '^(FAIL |smoke\.py: )' "$dir/smoke.log" | head -n 5 | cut -c1-200 | sed 's/^/    /'
    fi

    t0=$SECONDS
    local pw=(npx playwright test)
    [ -n "${RAB_GREP:-}" ] && pw+=(-g "$RAB_GREP")
    (cd "$SCRIPT_DIR" && RAB_PRODUCT="$product" RAB_URL="$url" RAB_REPORTER=line PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
        RAB_OUTPUT_DIR="$dir/test-results" RAB_REPORT_DIR="$dir/playwright-report" "${pw[@]}") \
        > "$dir/playwright.log" 2>&1 || rc=1
    local summary="$dir/test-results/summary.json"
    if [ -f "$summary" ]; then
        "$PY" -B - "$summary" "$product $version playwright: " "$((SECONDS - t0))" <<'EOF'
import json, sys
s = json.load(open(sys.argv[1], encoding='utf-8'))
print('%s%d passed, %d failed, %d flaky, %d skipped (%ss)' % (sys.argv[2], s['passed'], s['failed'], s['flaky'],
                                                             s['skipped'], sys.argv[3]))
for f in s['failures'][:5]:
    print('    FAIL %s (%s): %s' % (f['title'], f['location'], f['error'][:160]))
EOF
    else
        echo "$product $version playwright: no summary ($((SECONDS - t0))s): see $dir/playwright.log"
    fi
    [ "$rc" = 0 ] || echo "    logs: ${dir#"$REPO"/}/"
    return "$rc"
}

if [ "${1:-}" = "--matrix" ]; then
    # each product on its own port: one RAB_HTTP_PORT would send both checks to the same instance
    unset RAB_HTTP_PORT
    products=()
    for product in jira confluence; do
        [ -n "$(product_version "$product")" ] && products+=("$product")
    done
    [ "${#products[@]}" -gt 0 ] || { echo "check.sh: no product answers on its port (src/test/product/product.sh start)"; exit 2; }
    rc=0
    if [ "${RAB_PARALLEL:-}" = 1 ]; then
        outs=() pids=()
        for product in "${products[@]}"; do
            out="$(mktemp)"
            check_one "$product" > "$out" 2>&1 &
            pids+=("$!") outs+=("$out")
        done
        for i in "${!pids[@]}"; do
            wait "${pids[$i]}" || rc=1
            cat "${outs[$i]}"
            rm -f "${outs[$i]}"
        done
    else
        for product in "${products[@]}"; do
            check_one "$product" || rc=1
        done
    fi
    exit "$rc"
fi

check_one "${1:-${RAB_PRODUCT:-jira}}"
