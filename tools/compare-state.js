// カーネル有り/無しで、フレームごとの全変数・全リスト・スプライト状態が一致することを確かめる。
// 使い方: node tools/compare-state.js <project.sb3> [文字列] [解像度] [時刻の間隔] [開始] [終了]
// 解像度は大きいほど軽い (30 = 16x9)。5未満は元のスクリプト側が非常に重い。
const {open} = require('./lib/headless');
const {settings} = require('../packages/scratch-vm/src/compiler/kernels');

const [,, file, text = 'fran', resolution = '30', step = '0.25', from = '2.6', to = '11.2'] = process.argv;
// WARP_TIMER=1 で、エディターを開いたときと同じ設定にする
const warpTimer = process.env.WARP_TIMER === '1';

const differences = (a, b) => {
    const result = [];
    for (const key of Object.keys(a)) {
        if (Array.isArray(a[key])) {
            if (a[key].length !== b[key].length) {
                result.push(`${key}: 長さ ${a[key].length} / ${b[key].length}`);
                continue;
            }
            const i = a[key].findIndex((v, j) => v !== b[key][j]);
            if (i !== -1) {
                const x = a[key][i];
                const y = b[key][i];
                let p = 0;
                while (x[p] === y[p]) p++;
                result.push(`${key}[${i + 1}] @${p}: ${x.slice(Math.max(0, p - 20), p + 40)} / ${y.slice(Math.max(0, p - 20), p + 40)}`);
            }
        } else if (a[key] !== b[key] && !(a[key] !== a[key] && b[key] !== b[key])) {
            result.push(`${key}: ${a[key]} / ${b[key]}`);
        }
    }
    return result;
};

const main = async () => {
    const reference = await open({file, kernels: false, text, resolution, warpTimer});
    const fast = await open({file, kernels: true, text, resolution, warpTimer});
    let frames = 0;
    let bad = 0;
    let referenceTime = 0;
    let fastTime = 0;
    for (let time = +from; time <= +to; time += +step) {
        let start = performance.now();
        reference.frame(time);
        referenceTime += performance.now() - start;
        start = performance.now();
        fast.frame(time);
        fastTime += performance.now() - start;
        const result = differences(reference.state(), fast.state());
        frames++;
        if (result.length) {
            bad++;
            console.log(`t=${time.toFixed(3)} 不一致 ${result.length}件\n  ${result.slice(0, 12).join('\n  ')}`);
            if (bad >= 3) break;
        }
    }
    console.log(`text=${text} res=${resolution}: ${frames}フレーム中 ${bad}フレーム不一致 / ` +
        `元 ${(referenceTime / frames).toFixed(1)}ms, カーネル ${(fastTime / frames).toFixed(1)}ms (1フレーム平均), 採用 ${settings.accepted} / 辞退 ${settings.declined}`);
    process.exit(bad ? 1 : 0);
};

main();
