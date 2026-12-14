// カーネル有りで1フレームのCPU時間を測る（描画なし）。
// 使い方: node tools/bench-cpu.js <project.sb3> [文字列] [解像度]
const {open} = require('./lib/headless');

const [,, file, text = 'fran', resolution = '0.125'] = process.argv;

const main = async () => {
    const project = await open({file, kernels: true, text, resolution});
    for (let t = 0; t < 12; t += 1 / 10) project.frame(t);
    const times = [];
    for (let t = 0; t < 15.5; t += 1 / 60) {
        const start = performance.now();
        project.frame(t);
        times.push([performance.now() - start, t]);
    }
    for (let i = 0; i < 16; i++) {
        const part = times.filter(j => Math.floor(j[1]) === i).map(j => j[0]);
        if (!part.length) continue;
        console.log(`${i}s台: 平均 ${(part.reduce((a, b) => a + b) / part.length).toFixed(2)}ms 最大 ${Math.max(...part).toFixed(2)}ms`);
    }
    times.sort((a, b) => a[0] - b[0]);
    console.log(`中央値 ${times[times.length >> 1][0].toFixed(2)}ms, 99% ${times[Math.floor(times.length * 0.99)][0].toFixed(2)}ms`);
    process.exit(0);
};

main();
