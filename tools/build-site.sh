#!/bin/sh
# 公開用のサイトを build/ に作る。公開は cd site && cf deploy ../build
set -eu
cd "$(dirname "$0")/.."

rm -rf build
NODE_ENV=production CI=1 ROUTING_STYLE=wildcard ROOT=/ npx webpack --bail
cp site/_redirects site/_headers build/

# GPL/MPLに従い、対応するソースコードも一緒に置く。
# 背景や音など未変更の素材 (src/lib/libraries/decks) は大きいので除く。入手先は README.md に書いてある。
git archive --format=tar.gz --prefix=source/ -o build/source.tar.gz HEAD . ':(exclude)src/lib/libraries/decks'
