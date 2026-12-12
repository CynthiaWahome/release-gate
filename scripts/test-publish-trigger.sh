#!/usr/bin/env bash
# Tests for scripts/check-publish-trigger.sh. Each case writes a small workflow
# file to a temporary folder and checks whether the guard accepts or refuses it.
#
# Usage: scripts/test-publish-trigger.sh
set -uo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
guard="$root/scripts/check-publish-trigger.sh"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

failures=0
pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1"; failures=$((failures + 1)); }

# expect <accept|refuse> <name> <workflow text>
expect() {
  local want="$1" name="$2" text="$3" file="$work/_publish.yml" code
  printf '%s\n' "$text" > "$file"
  "$guard" "$file" > /dev/null 2>&1
  code=$?
  if [[ "$want" == accept && $code -eq 0 ]] || [[ "$want" == refuse && $code -ne 0 ]]; then
    pass "$name"
  else
    fail "$name (wanted $want, exit code $code)"
  fi
}

body='jobs:
  a:
    runs-on: ubuntu-latest
    steps:
      - run: echo hi'

expect accept "only workflow_call" "name: x
on:
  workflow_call:
$body"

expect accept "workflow_call with inputs and outputs underneath" "name: x
on:
  workflow_call:
    inputs:
      app:
        required: true
        type: string
    secrets:
      token:
        required: false
$body"

expect accept "a comment line and a trailing comment" "name: x
on: # triggers
  # only called by the approval workflow
  workflow_call:
$body"

expect refuse "an unquoted extra trigger" "name: x
on:
  workflow_call:
  push:
$body"

expect refuse "a double-quoted extra trigger" "name: x
on:
  workflow_call:
  \"push\":
$body"

expect refuse "a single-quoted extra trigger" "name: x
on:
  workflow_call:
  'workflow_dispatch':
$body"

expect refuse "a quoted workflow_call alongside another trigger" "name: x
on:
  \"workflow_call\":
  pull_request:
$body"

expect refuse "a trigger with a dash in its name" "name: x
on:
  workflow_call:
  some-event:
$body"

expect refuse "a list item under on:" "name: x
on:
  workflow_call:
  - push
$body"

expect refuse "a flow mapping under on:" "name: x
on:
  workflow_call:
  { push: {} }
$body"

expect refuse "no trigger at all" "name: x
on:
$body"

expect refuse "inline form: on: push" "name: x
on: push
$body"

expect refuse "inline form: a list of triggers" "name: x
on: [push, workflow_call]
$body"

expect refuse "children indented four spaces, which the guard cannot read" "name: x
on:
    workflow_call:
$body"

# The file must exist.
"$guard" "$work/missing.yml" > /dev/null 2>&1
if [[ $? -ne 0 ]]; then pass "a missing file is refused"; else fail "a missing file is refused"; fi

# The real publish workflow in this repository passes.
if [[ -f "$root/.github/workflows/_publish.yml" ]]; then
  if "$guard" "$root/.github/workflows/_publish.yml" > /dev/null 2>&1; then
    pass "this repository's _publish.yml passes"
  else
    fail "this repository's _publish.yml passes"
  fi
fi

echo
if (( failures > 0 )); then
  echo "$failures test(s) failed."
  exit 1
fi
echo "All trigger-guard tests passed."
