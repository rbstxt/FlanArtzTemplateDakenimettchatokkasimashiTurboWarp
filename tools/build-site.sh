#!/bin/sh
# 公開用のサイトを build/ に作る。公開は cd site && cf deploy ../build
set -eu
cd "$(dirname "$0")/.."

rm -rf build
NODE_ENV=production CI=1 ROUTING_STYLE=wildcard ROOT=/ npx webpack --bail
cp site/_redirects site/_headers build/
