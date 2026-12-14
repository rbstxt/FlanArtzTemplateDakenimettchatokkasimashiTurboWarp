// ブラウザでの比較用に、scratch-vm と scratch-render を1つの変数にまとめる。
const VirtualMachine = require('scratch-vm');
const Renderer = require('scratch-render');
const ScratchStorage = require('@turbowarp/scratch-storage');
const {BitmapAdapter} = require('@turbowarp/scratch-svg-renderer');
const jsexecute = require('scratch-vm/src/compiler/jsexecute');
const harness = require('../lib/harness');

let settings = null;
try {
    settings = require('scratch-vm/src/compiler/kernels').settings;
} catch (e) {
    // 素のTurboWarpにはカーネルがない
}

/**
 * @param {object} options 設定
 * @param {ArrayBuffer} options.data sb3
 * @param {number} options.width キャンバスの幅
 * @param {number} options.height キャンバスの高さ
 * @param {boolean} options.hqpen 高品質ペンを使うか
 * @param {boolean} options.softwareCanvas 2DキャンバスをCPUで処理するか
 * @returns {Promise<object>} 操作用のオブジェクト
 */
const open = async options => {
    // 2Dキャンバスの拡縮がGPU/CPUのどちらで行われるかで画素が変わるので、比較のときはCPUに固定する
    const getContext = HTMLCanvasElement.prototype.getContext;
    if (options.softwareCanvas && !getContext.fixed) {
        HTMLCanvasElement.prototype.getContext = function (type, settings) {
            return getContext.call(this, type, type === '2d' ? Object.assign({willReadFrequently: true}, settings) : settings);
        };
        HTMLCanvasElement.prototype.getContext.fixed = true;
    }
    const canvas = document.createElement('canvas');
    document.body.appendChild(canvas);
    const renderer = new Renderer(canvas);
    renderer.resize(options.width, options.height);
    renderer.setUseHighQualityRender(options.hqpen);
    const project = await harness.open({VirtualMachine, jsexecute, settings}, Object.assign({
        prepare: vm => {
            vm.attachStorage(new ScratchStorage());
            vm.attachRenderer(renderer);
            vm.attachV2BitmapAdapter(new BitmapAdapter());
            if (options.fencing === false) vm.setRuntimeOptions({fencing: false});
        }
    }, options));
    // プロジェクトに保存された設定が読み込み時に適用されるので、その後で指定し直す
    renderer.setUseHighQualityRender(options.hqpen);
    const gl = renderer.gl;
    const penSkin = () => renderer._allSkins[project.runtime.ext_pen._getPenLayerID()];
    // 実際の利用と同じように、再生前に少し待つ時間を作る
    await new Promise(resolve => setTimeout(resolve, 4000));
    return Object.assign(project, {
        renderer,
        canvas,
        settings,
        finish () {
            renderer._doExitDrawRegion();
            gl.finish();
        },
        penPixels () {
            renderer._doExitDrawRegion();
            const skin = penSkin();
            const width = Math.floor(skin._size[0]);
            const height = Math.floor(skin._size[1]);
            const pixels = new Uint8Array(width * height * 4);
            gl.bindFramebuffer(gl.FRAMEBUFFER, skin._framebuffer.framebuffer);
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            return {width, height, pixels};
        },
        screenPixels () {
            renderer.dirty = true;
            renderer.draw();
            const pixels = new Uint8Array(canvas.width * canvas.height * 4);
            gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
            return {width: canvas.width, height: canvas.height, pixels};
        }
    });
};

/**
 * プロジェクトを緑の旗から普通に実行する。時計と乱数を固定するので、2つの実装を同じ条件で比べられる。
 * @param {object} options 設定 (data, width, height, hqpen, answers, kernels, warpTimer)
 * @returns {Promise<object>} 操作用のオブジェクト
 */
const run = async options => {
    if (settings) settings.enabled = options.kernels;
    const canvas = document.createElement('canvas');
    document.body.appendChild(canvas);
    const renderer = new Renderer(canvas);
    renderer.resize(options.width, options.height);
    const vm = new VirtualMachine();
    vm.attachStorage(new ScratchStorage());
    vm.attachRenderer(renderer);
    vm.attachV2BitmapAdapter(new BitmapAdapter());
    vm.setCompilerOptions({enabled: true, warpTimer: Boolean(options.warpTimer)});
    vm.setTurboMode(false);
    await vm.loadProject(options.data);
    if (options.hqpen !== null) renderer.setUseHighQualityRender(options.hqpen);
    const answers = options.answers.slice();
    vm.runtime.on('QUESTION', question => {
        if (question !== null) {
            Promise.resolve().then(() => vm.runtime.emit('ANSWER', answers.length > 0 ? answers.shift() : 'a'));
        }
    });
    await new Promise(resolve => setTimeout(resolve, 1000));

    const real = {now: Date.now, performanceNow: performance.now, random: Math.random};
    let clock = 1.7e12;
    const deterministic = fn => {
        // 時計が止まったままだと終わらないループがあるので、読まれるたびに少しだけ進める
        Date.now = () => Math.floor(clock += 0.002);
        performance.now = () => (clock += 0.002) - 1.7e12;
        Math.random = random;
        try {
            return fn();
        } finally {
            Date.now = real.now;
            performance.now = real.performanceNow;
            Math.random = real.random;
        }
    };
    const random = harness.seededRandom(1);
    let frame = 0;
    deterministic(() => vm.greenFlag());
    return {
        vm,
        renderer,
        settings,
        step () {
            frame++;
            clock = 1.7e12 + (frame * 1000 / 30);
            deterministic(() => vm.runtime._step());
        },
        screenPixels () {
            renderer.dirty = true;
            renderer.draw();
            const gl = renderer.gl;
            const pixels = new Uint8Array(canvas.width * canvas.height * 4);
            gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
            return {width: canvas.width, height: canvas.height, pixels};
        },
        state () {
            return vm.runtime.targets.map(t => [
                t.getName(), t.x, t.y, t.size, t.direction, t.currentCostume, t.visible,
                ...Object.values(t.effects),
                ...Object.values(t.variables).map(v => (Array.isArray(v.value) ? v.value.join('\n') : String(v.value)))
            ].join('\u0001'));
        }
    };
};

module.exports = {open, run, VirtualMachine, Renderer, ScratchStorage};
