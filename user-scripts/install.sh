#!/bin/sh
# Install the toolchain for this repository.
set -eu
cd "$(dirname "$0")/.."
npm install
