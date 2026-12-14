// 実ブラウザ (GPU) で素のTurboWarpとこのフォークを比べる、または時間を測る。
//
//   node tools/browser/run.js compare <project.sb3> key=value ...
//   node tools/browser/run.js project <project.sb3> frames=300 every=10 answers=a,b hqpen=0/1
//                                                                任意のプロジェクトを緑の旗から実行して比べる。
//                                                                warptimer=1 でエディターを開いたときと同じ設定
//   node tools/browser/run.js bench <project.sb3> key=value ...   1フレームの処理時間
//   node tools/browser/run.js play <project.sb3> key=value ...    実時間で再生したときのFPS
//
// 環境変数: OUT = webpack.config.js の出力先, PLAYWRIGHT = playwright-core の場所, CHROME = ブラウザの実行ファイル,
//   PROFILE = benchのときに .cpuprofile を書き出す場所
// 設定: text, res (3D解像度。大きいほど軽い), width, height, hqpen (0/1), fencing (0/1), from, to, step,
//       kernels=0 (フォーク側もカーネル無し。比較そのものの揺れを調べる),
//       reference (Stock または Fork。Forkならカーネルだけを無効にして比べる。
//       Stampsなら3D計算はカーネルで行い、描画だけ1枚ずつスタンプする)
const fs = require('fs');
const http = require('http');
const path = require('path');

const root = path.resolve(__dirname, '../..');
const out = process.env.OUT || path.join(root, 'build-test');
const {chromium} = require(process.env.PLAYWRIGHT || 'playwright-core');

const [,, mode, file, ...rest] = process.argv;
const options = Object.assign({
    text: 'fran',
    res: '30',
    width: '480',
    height: '360',
    hqpen: '0',
    fencing: '1',
    from: '2.6',
    to: '11.2',
    step: '0.5',
    reference: 'Stock'
}, Object.fromEntries(rest.map(i => i.split('='))));

const server = http.createServer((request, response) => {
    const name = decodeURIComponent(request.url.slice(1));
    if (name === '') {
        response.setHeader('content-type', 'text/html');
        response.end('<!doctype html><meta charset="utf-8"><script src="Fork.js"></script>' +
            `<script src="${fs.existsSync(path.join(out, 'Stock.js')) ? 'Stock.js' : 'none.js'}"></script>`);
    } else if (name === 'project.sb3') {
        response.end(fs.readFileSync(file));
    } else if (fs.existsSync(path.join(out, name))) {
        response.setHeader('content-type', 'text/javascript; charset=utf-8');
        response.end(fs.readFileSync(path.join(out, name)));
    } else {
        response.statusCode = 404;
        response.end();
    }
});

/* eslint-env browser */
const setup = async o => {
    const data = await (await fetch('project.sb3')).arrayBuffer();
    const common = {
        text: o.text,
        resolution: o.res,
        width: +o.width,
        height: +o.height,
        hqpen: o.hqpen === '1',
        fencing: o.fencing !== '0',
        warpTimer: o.warptimer === '1',
        softwareCanvas: o.mode === 'compare' || o.mode === 'project'
    };
    window.open_ = (bundle, kernels) => window[bundle].open(Object.assign({data: data.slice(0), kernels}, common));
    window.difference = (a, b) => {
        if (a.width !== b.width || a.height !== b.height) return {count: -1};
        const x = new Uint32Array(a.pixels.buffer);
        const y = new Uint32Array(b.pixels.buffer);
        const result = {count: 0, painted: 0, worst: 0, samples: []};
        for (let i = 0; i < x.length; i++) {
            if (x[i] !== 0) result.painted++;
            if (x[i] === y[i]) continue;
            result.count++;
            for (let j = 0; j < 4; j++) {
                result.worst = Math.max(result.worst, Math.abs(a.pixels[(i * 4) + j] - b.pixels[(i * 4) + j]));
            }
            if (result.samples.length < 4) {
                result.samples.push([i % a.width, Math.floor(i / a.width),
                    [...a.pixels.slice(i * 4, (i * 4) + 4)].join(), [...b.pixels.slice(i * 4, (i * 4) + 4)].join()]);
            }
        }
        return result;
    };
};

const main = async () => {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const browser = await chromium.launch({
        executablePath: process.env.CHROME,
        headless: process.env.HEADED !== '1',
        args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--js-flags=--max-old-space-size=2048']
    });
    const page = await browser.newPage();
    page.on('pageerror', e => console.log('ページのエラー:', e.message));
    page.on('console', m => {
        if (m.type() === 'error' || process.env.VERBOSE) console.log(m.text());
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.evaluate(setup, Object.assign({mode}, options));
    let failed = false;

    if (mode === 'compare') {
        console.log(await page.evaluate(async ({reference, kernels}) => {
            if (reference === 'Stamps') {
                window.a = await window.open_('Fork', true);
                window.a.renderer.canStampGrid = () => false;
            } else {
                window.a = await window.open_(reference, false);
            }
            window.b = await window.open_('Fork', kernels !== '0');
            const gl = window.b.renderer.gl;
            const info = gl.getExtension('WEBGL_debug_renderer_info');
            return {
                gpu: info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL),
                grid: window.b.renderer.canStampGrid(),
                calibration: window.b.renderer._stampGrid.calibration
            };
        }, options));
        let total = 0;
        let painted = 0;
        let frames = 0;
        for (let t = +options.from; t <= +options.to; t += +options.step) {
            const result = await page.evaluate(time => {
                for (const project of [window.a, window.b]) {
                    project.runtime.ext_pen.clear();
                    project.frame(time);
                }
                return {
                    pen: window.difference(window.a.penPixels(), window.b.penPixels()),
                    screen: window.difference(window.a.screenPixels(), window.b.screenPixels())
                };
            }, t);
            frames++;
            total += result.pen.count;
            painted += result.pen.painted;
            if (result.pen.count || result.screen.count) {
                console.log(`t=${t.toFixed(3)} ペン ${JSON.stringify(result.pen)} 画面 ${result.screen.count}`);
                failed = true;
            }
        }
        const settings = await page.evaluate(() => window.b.settings);
        console.log(`${JSON.stringify(options)}\n${frames}フレーム, 描かれた画素 ${painted}, 不一致 ${total}, ` +
            `カーネル 採用 ${settings.accepted} / 辞退 ${settings.declined}`);
    } else if (mode === 'project') {
        const given = Object.fromEntries(rest.map(i => i.split('=')));
        const result = await page.evaluate(async o => {
            const data = await (await fetch('project.sb3')).arrayBuffer();
            const fixCanvas = () => {
                const getContext = HTMLCanvasElement.prototype.getContext;
                HTMLCanvasElement.prototype.getContext = function (type, settings) {
                    return getContext.call(this, type,
                        type === '2d' ? Object.assign({willReadFrequently: true}, settings) : settings);
                };
            };
            fixCanvas();
            const open = (bundle, kernels) => window[bundle].run({
                data: data.slice(0), kernels, width: +o.width, height: +o.height,
                hqpen: o.hqpen ? o.hqpen === '1' : null, answers: (o.answers || '').split(',').filter(Boolean),
                warpTimer: o.warptimer === '1'
            });
            const a = await open(o.reference || 'Stock', false);
            const b = await open('Fork', true);
            const list = [];
            let pixels = 0;
            let drawn = 0;
            const frames = +(o.frames || 300);
            const every = +(o.every || 10);
            const times = [0, 0];
            for (let i = 1; i <= frames; i++) {
                [a, b].forEach((project, index) => {
                    const start = performance.now();
                    project.step();
                    project.renderer.draw();
                    times[index] += performance.now() - start;
                });
                // 質問への回答などの非同期処理を進める
                await new Promise(resolve => setTimeout(resolve, 0));
                if (i % every !== 0) continue;
                const x = a.screenPixels();
                const difference = window.difference(x, b.screenPixels());
                const stateA = a.state();
                const stateB = b.state();
                const states = stateA.length === stateB.length ?
                    stateA.filter((v, index) => v !== stateB[index]).map(v => v.split('\u0001')[0]) : ['数が違う'];
                pixels += x.width * x.height;
                const colors = new Set(new Uint32Array(x.pixels.buffer)).size;
                drawn = Math.max(drawn, colors);
                if (difference.count || states.length) list.push({frame: i, difference, states});
            }
            return {list, pixels, drawn, times: times.map(i => (i / frames).toFixed(1)),
                settings: window.Fork.settings || b.settings};
        }, Object.assign({width: '480', height: '360'}, given));
        for (const i of result.list.slice(0, 6)) console.log(JSON.stringify(i));
        const count = result.list.reduce((sum, i) => sum + i.difference.count, 0);
        failed = result.list.length > 0;
        console.log(`${failed ? '不一致' : '一致'} ${path.basename(file)}: 比べた画素 ${result.pixels}, 違う画素 ${count}, ` +
            `最大の色数 ${result.drawn}, 1フレーム ${result.times.join(' / ')}ms, ` +
            `カーネル 採用 ${result.settings.accepted} / 辞退 ${result.settings.declined}`);
    } else if (mode === 'bench') {
        const profiler = process.env.PROFILE && await page.context().newCDPSession(page);
        if (profiler) {
            await profiler.send('Profiler.enable');
            await profiler.send('Profiler.setSamplingInterval', {interval: 200});
            await profiler.send('Profiler.start');
        }
        const result = await page.evaluate(async o => {
            const b = window.b = await window.open_('Fork', true);
            const times = [];
            const pause = () => new Promise(resolve => requestAnimationFrame(resolve));
            for (let t = +o.from; t <= +o.to; t += +o.step) {
                await pause();
                const start = performance.now();
                b.frame(t);
                b.renderer.draw();
                const cpu = performance.now() - start;
                // 1画素読んで、GPUの処理が終わるまで待つ
                b.renderer.gl.readPixels(0, 0, 1, 1, 6408, 5121, new Uint8Array(4));
                times.push([t, cpu, performance.now() - start]);
            }
            return {
                times,
                settings: b.settings,
                shaders: Object.keys(b.renderer._shaderManager._shaderCache.default)
            };
        }, options);
        if (profiler) {
            const {profile} = await profiler.send('Profiler.stop');
            fs.writeFileSync(process.env.PROFILE, JSON.stringify(profile));
        }
        const groups = new Map();
        for (const [t, cpu, all] of result.times.slice(5)) {
            const key = Math.floor(t);
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push([cpu, all]);
        }
        for (const [key, list] of groups) {
            const mean = i => (list.reduce((a, b) => a + b[i], 0) / list.length).toFixed(1);
            console.log(`${key}s台: CPU ${mean(0)}ms, GPU完了まで ${mean(1)}ms, 最大 ${Math.max(...list.map(i => i[1])).toFixed(1)}ms`);
        }
        console.log(JSON.stringify(result.settings), `シェーダ ${result.shaders}`);
    }
    if (mode === 'play') {
        const frames = await page.evaluate(async o => {
            const b = window.b = await window.open_('Fork', true);
            b.canvas.style.width = `${Math.min(960, +o.width)}px`;
            const list = [];
            await new Promise(resolve => {
                let start = null;
                const step = now => {
                    if (start === null) start = now;
                    const t = +o.from + ((now - start) / 1000);
                    if (t > +o.to) {
                        resolve();
                        return;
                    }
                    const before = performance.now();
                    b.frame(t);
                    b.renderer.draw();
                    list.push([t, now, performance.now() - before]);
                    requestAnimationFrame(step);
                };
                requestAnimationFrame(step);
            });
            return list;
        }, options);
        for (let s = Math.floor(+options.from); s < +options.to; s++) {
            const part = frames.filter(i => Math.floor(i[0]) === s);
            if (part.length < 2) continue;
            const gaps = part.slice(1).map((i, j) => i[1] - part[j][1]);
            const fps = 1000 * gaps.length / gaps.reduce((a, b) => a + b, 0);
            console.log(`${s}s台: ${fps.toFixed(1)}fps, 最長の間隔 ${Math.max(...gaps).toFixed(0)}ms, ` +
                `CPU 平均 ${(part.reduce((a, b) => a + b[2], 0) / part.length).toFixed(1)}ms`);
        }
    }
    if (process.env.SHOT) await page.screenshot({path: process.env.SHOT, fullPage: true});
    await browser.close();
    server.close();
    process.exit(failed ? 1 : 0);
};

main().catch(e => {
    console.error(e);
    process.exit(1);
});
