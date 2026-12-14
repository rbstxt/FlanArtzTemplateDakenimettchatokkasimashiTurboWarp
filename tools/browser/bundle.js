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

module.exports = {open, VirtualMachine, Renderer, ScratchStorage};
