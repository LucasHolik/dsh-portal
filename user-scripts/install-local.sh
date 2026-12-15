#!/bin/sh
# Install this checkout into a local DSH profile for review.
set -eu
script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec node "$script_dir/install-local.mjs" "$@"
