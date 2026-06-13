#!/usr/bin/env bash
set -eux

function test_project() {
    node ./e2e/generate.cjs $1
    for file in $(find e2e/$1/generated -name '*.rb'); do
        ruby -c "$file" > /dev/null
    done
}

test_project dummy
test_project system
test_project memo
test_project pump-fun
test_project kitchen-sink

# Lint the generated clients and the smoke tests (uses the repo .rubocop.yml).
if command -v rubocop > /dev/null 2>&1; then
    rubocop --no-color e2e
else
    echo 'rubocop not found, skipping lint check.' >&2
fi

# Smoke tests exercising the generated clients.
ruby e2e/system/main.rb
ruby e2e/pump-fun/main.rb
ruby e2e/memo/main.rb
ruby e2e/kitchen-sink/main.rb

# Cross-language conformance vectors (../../conformance/vectors); the runner
# warns and exits zero when the corpus is not checked out.
ruby e2e/conformance_runner.rb

# Line coverage of the generated clients (stdlib Coverage, no gems): re-runs
# the conformance vectors, smoke tests and runtime exercises under coverage
# and enforces >= 90% lines on every generated shared/ file. Skips gracefully
# when the conformance corpus is missing.
ruby e2e/coverage.rb
