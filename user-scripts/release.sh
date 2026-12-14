#!/bin/sh
# Cut a release from main and stop before publishing. The argument is the new version.
set -eu
script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec node "$script_dir/release.mjs" "$@"
