<img src="assets/icon.svg" width="64" height="64" alt="">

# FlanArtzTemplateDakenimettchatokkasimashiTurboWarp

Created in [T3 Code](https://t3.codes).

[FlanArtzのイントロテンプレート](https://scratch.mit.edu/projects/1362105370/)を、最高画質の解像度入力 0.125 (4K) のまま60FPSで再生するための [TurboWarp](https://turbowarp.org/) のフォークです。

https://flanartztemplatedakenimettchatokkasimashiturbowarp.1zworks.com

プロジェクトIDは見ていません。録画を流しているわけでもなく、毎フレーム計算して描いています。ほかのプロジェクトも素のTurboWarpと同じように動きます。

## 速くなる理由

このテンプレートは、文字列のリストをZバッファにして3D文字を描きます。1画素書くたびに1行分の文字列を組み立て直すので、解像度を上げると計算が終わりません。

- **カーネル** (`packages/scratch-vm/src/compiler/kernels`): カスタムブロックの構造が既知のものと一致したら、同じ結果を返す専用実装に差し替えます。Zバッファは行ごとの区間リストで計算し、リストの中身は誰かが読んだときに元と同じ文字列へ復元します。扱えない入力なら何も変えず、元のブロックを実行します。
- **セルの一括描画** (`packages/scratch-render/src/StampGrid.js`): 1画素ずつのスタンプを、横に並ぶ同じ色ごとに1枚へまとめます。縁の画素はGPUの塗りつぶし規則を再現して判定します。
- **透明部分の省略** (`packages/scratch-render/src/OpaqueRegions.js`): ほとんど透明な大きいスタンプは、色がありうる範囲だけ塗ります。
- 画像を埋め込んだSVGのデコードなど、再生中に引っかかる処理は、読み込み後の空き時間に済ませます。

## 素のTurboWarpとの一致

`tools/browser/run.js` が、素のTurboWarpとこのフォークを同じ時刻と乱数で動かし、実ブラウザのGPUで描いた画素とすべての変数を比べます。

違いが出るのは次の2つです。

このテンプレートには、ごくまれに (再生1回あたり1%程度) 止まらなくなる処理が3か所あり、素のTurboWarpではスクリプトが落ちるか、タブが固まります。このフォークは、止まらないと計算でわかった場合だけ、その1フレームの線を省くか1回で描いて先へ進みます。再帰が深すぎてスタックがあふれるだけの線は、同じ計算をループで済ませて本来の位置に描きます (`kernels/curves.js` の `degenerateLineClips`, `endlessCurve`, `flippedLines`)。

また、高品質ペンでは、セルの縁の画素が1フレームに0〜1個ほど違うことがあります (6258万画素中4個など)。GPU内部の小数計算の丸めによるものです。

```sh
npm install
# 素のTurboWarp (scratch-vm, scratch-render など) を置いた場所を STOCK に指定する
STOCK=../upstream npx webpack --config tools/browser/webpack.config.js
node tools/browser/run.js project project.sb3 frames=300 answers=fran,30
node tools/browser/run.js play project.sb3 res=0.125 hqpen=1 width=3840 height=2160 from=0 to=15.4
```

元のプロジェクトは非常に重く、素のTurboWarpで解像度を3より細かくするとPCごと固まることがあります。比較は30や10で行ってください。

## 開発と公開

```sh
npm start                        # http://localhost:8601
tools/build-site.sh              # build/ に公開用のサイトを作る (コミット済みの内容がソースとして同梱される)
cd site && CLOUDFLARE_ACCOUNT_ID=... cf deploy ../build
```

`.npmrc` の `allow-git=all` は、TurboWarpがgitリポジトリを直接参照する依存関係を使っているために必要です。

## ライセンス

元にしたリビジョン:

| パッケージ | リビジョン | ライセンス |
| --- | --- | --- |
| [TurboWarp/scratch-gui](https://github.com/TurboWarp/scratch-gui) | `4dfc88243d75` | GPL-3.0 |
| [TurboWarp/scratch-vm](https://github.com/TurboWarp/scratch-vm) | `d0cce5b7097b` | MPL-2.0 |
| [TurboWarp/scratch-render](https://github.com/TurboWarp/scratch-render) | `32e381df6bcd` | MPL-2.0 |

変更した部分も同じライセンスです。サイトの `/source.tar.gz` にソースコードを置いています。容量の都合で `src/lib/libraries/decks` だけ除いてあり、これは上のscratch-guiのリビジョンから未変更で入手できます。

ScratchやTurboWarpの公式プロジェクトではありません。
