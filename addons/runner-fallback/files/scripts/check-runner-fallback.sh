#!/usr/bin/env bash
# Fails if a workflow job hard-codes its runner instead of using the fallback.
#
# Every job's `runs-on:` must be exactly this shape, with any hosted runner as
# the fallback:
#   runs-on: ${{ vars.RUNNER_OS || 'ubuntu-latest' }}
# so one repository variable can move every job to a different runner, and an
# unset variable falls back to a hosted one. The variable on its own is not
# enough: an unset variable becomes an empty runner, not a hosted one.
#
# The check is a line scan, not a YAML parser. It reads quoted keys, ignores
# the contents of `run: |` blocks, and ignores a trailing comment on the line.
#
# A job that must run on a specific machine can opt out with a YAML comment
# holding the whole marker, on the same line or alone on the line above:
#   # runner-fallback: exempt (why)
# Use that for jobs that exist to maintain one persistent machine. Such a job
# that followed the variable would run on a throwaway VM, report success, and
# never touch the machine it exists for.
#
# Usage: scripts/check-runner-fallback.sh [workflows-directory]
#   default directory: .github/workflows
set -euo pipefail

dir="${1:-.github/workflows}"

if [[ ! -d "$dir" ]]; then
  echo "::error::$dir does not exist."
  exit 2
fi

found=0
failed=0

for file in "$dir"/*.yml "$dir"/*.yaml; do
  [[ -e "$file" ]] || continue
  found=1
  if ! awk -v file="$file" '
    # An exemption is a YAML comment holding the whole marker, either on the
    # runs-on line itself or alone on the line above. Text inside a quoted
    # value, such as a job name, does not count.
    function exempt_same(line) { return line ~ /[[:space:]]#[[:space:]]*runner-fallback:[[:space:]]*exempt([[:space:](]|$)/ }
    function exempt_above(line) { return line ~ /^[[:space:]]*#[[:space:]]*runner-fallback:[[:space:]]*exempt([[:space:](]|$)/ }
    function indent_of(line) { match(line, /^[[:space:]]*/); return RLENGTH }

    {
      # Skip the contents of a block scalar (run: | or run: >). A script in
      # there can mention "runs-on:" without being a job runner.
      if (in_block) {
        if ($0 ~ /^[[:space:]]*$/ || indent_of($0) > block_indent) { next }
        in_block = 0
      }
      if ($0 ~ /:[[:space:]]*[|>][-+0-9]*[[:space:]]*(#.*)?$/) {
        in_block = 1
        block_indent = indent_of($0)
      }
    }

    /^[[:space:]]*(-[[:space:]]+)?["\x27]?runs-on["\x27]?:/ {
      value = $0
      sub(/^[^:]*:[[:space:]]*/, "", value)       # drop the key
      sub(/[[:space:]]+#.*$/, "", value)          # drop a trailing comment
      sub(/[[:space:]]+$/, "", value)
      ok = (value ~ /^"?\$\{\{[[:space:]]*vars\.RUNNER_OS[[:space:]]*\|\|[[:space:]]*\x27[^\x27]+\x27[[:space:]]*\}\}"?$/)
      if (!ok && !exempt_same($0) && !exempt_above(prev)) {
        printf "::error file=%s,line=%d::runs-on must be ${{ vars.RUNNER_OS || \x27<hosted runner>\x27 }}, or be marked \"# runner-fallback: exempt\": %s\n", file, NR, $0
        bad = 1
      }
    }
    { prev = $0 }
    END { exit bad }
  ' "$file"; then
    failed=1
  fi
done

if (( found == 0 )); then
  echo "::error::No workflow files found in $dir."
  exit 2
fi

if (( failed == 1 )); then
  exit 1
fi

echo "Every runs-on in $dir uses the runner fallback or is marked exempt."
