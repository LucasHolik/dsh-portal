#!/bin/sh
# Build the plugin.
set -eu
cd "$(dirname "$0")/.."
npm run build
