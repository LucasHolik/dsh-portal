#!/bin/sh
# Run the plugin against a local DSH profile during development.
set -eu
cd "$(dirname "$0")/.."
npm run dev
