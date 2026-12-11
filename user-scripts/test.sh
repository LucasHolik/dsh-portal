#!/bin/sh
# Run the test suite. Extra arguments are passed to the test runner.
set -eu
cd "$(dirname "$0")/.."
npm test -- "$@"
