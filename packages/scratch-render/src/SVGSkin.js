const twgl = require('twgl.js');

const Skin = require('./Skin');
const OpaqueRegions = require('./OpaqueRegions');
const {loadSvgString, serializeSvgToString} = require('@turbowarp/scratch-svg-renderer');
const ShaderManager = require('./ShaderManager');

/**
 * All scaled renderings of the SVG are stored in an array. The 1.0 scale of
 * the SVG is stored at the 8th index. The smallest possible 1 / 256 scale
 * rendering is stored at the 0th index.
 * @const {number}
 */
const INDEX_OFFSET = 8;

class SVGSkin extends Skin {
    /**
     * Create a new SVG skin.
     * @param {!int} id - The ID for this Skin.
     * @param {!RenderWebGL} renderer - The renderer which will use this skin.
     * @constructor
     * @extends Skin
     */
    constructor (id, renderer) {
        super(id, renderer);

        /** @type {HTMLImageElement} */
        this._svgImage = document.createElement('img');

        /** @type {boolean} */
        this._svgImageLoaded = false;

        /** @type {Array<number>} */
        this._size = [0, 0];

        /** @type {HTMLCanvasElement} */
        this._canvas = document.createElement('canvas');

        /** @type {CanvasRenderingContext2D} */
        this._context = this._canvas.getContext('2d');

        /** @type {Array<WebGLTexture>} */
        this._scaledMIPs = [];

        /** @type {number} */
        this._largestMIPScale = 0;

        /**
        * Ratio of the size of the SVG and the max size of the WebGL texture
        * @type {Number}
        */
        this._maxTextureScale = 1;

        /**
         * 等倍のMIPを作ったことになっているが、まだ実際には作っていないか。isMetricsReady を参照。
         * @type {boolean}
         */
        this._fullMIPPending = false;

        /**
         * 使われる前に用意しておいたMIP。warmUp を参照。
         * @type {?{level: number, canvas: HTMLCanvasElement, texture: WebGLTexture}}
         */
        this._warmMIP = null;

        /**
         * 画像を埋め込んでいて、最初に描くときに時間がかかるか。
         * @type {boolean}
         */
        this.hasEmbeddedImage = false;

        this._supportsOpaqueRegions = false;
        this._largeStamps = 0;
        /** @type {?OpaqueRegions} */
        this._opaqueRegions = null;
    }

    /**
     * 大きなスタンプを描く前に呼ぶ。何度も描かれるコスチュームなら、色のある範囲を調べる表を用意する。
     * @returns {?OpaqueRegions} 色のある範囲。使えない、またはまだ用意していなければ null
     */
    getOpaqueRegions () {
        if (!this._supportsOpaqueRegions || !this._svgImageLoaded) return null;
        if (this._opaqueRegions === null && ++this._largeStamps >= OpaqueRegions.MIN_STAMPS) {
            this._createOpaqueRegions();
        }
        return this._opaqueRegions;
    }

    _createOpaqueRegions () {
        this._opaqueRegions = new OpaqueRegions(this._svgImage, this._size[0], this._size[1]);
    }

    /**
     * @param {Array<number>} scale - The scaling factors to be used, each in the [0,100] range.
     * @returns {number} その倍率で使うテクスチャの、コスチュームの大きさに対する倍率
     */
    getTexelScale (scale) {
        return Math.pow(2, this._levelFor(scale) - INDEX_OFFSET);
    }

    /**
     * 等倍のMIPを後回しにしていても、当たり判定用のデータからは区別できないようにする。
     * @type {Silhouette}
     */
    get _silhouette () {
        this._createPendingMIP();
        return this._silhouetteData;
    }
    set _silhouette (silhouette) {
        this._silhouetteData = silhouette;
    }

    _createPendingMIP () {
        if (!this._fullMIPPending) return;
        this._fullMIPPending = false;
        // すでにもっと大きいMIPから作られているなら、等倍のMIPは当たり判定に影響しない
        if (this._largestMIPScale < 1) this.getTexture([100, 100]);
    }

    /**
     * 元の実装は getTexture([100, 100]) の結果で判定するので、スタンプのたびに等倍のテクスチャが必ず作られる。
     * 実際に描くのに使われるとは限らず、大きなコスチュームでは数十ミリ秒止まる。成否だけを先に答える。
     * @returns {boolean} 大きさと回転の中心が確定しているか
     */
    isMetricsReady () {
        if (
            this._svgImageLoaded && !this._scaledMIPs[INDEX_OFFSET] &&
            this._size[0] >= 1 && this._size[1] >= 1 &&
            this._svgImage.naturalWidth > 0 && this._svgImage.naturalHeight > 0
        ) {
            this._fullMIPPending = true;
            return true;
        }
        return super.isMetricsReady();
    }

    /**
     * Dispose of this object. Do not use it after calling this method.
     */
    dispose () {
        this.resetMIPs();
        this._svgImage.onload = null;
        super.dispose();
    }

    /**
     * @return {Array<number>} the natural size, in Scratch units, of this skin.
     */
    get size () {
        return [this._size[0], this._size[1]];
    }

    useNearest (scale, drawable) {
        // If the effect bits for mosaic, pixelate, whirl, or fisheye are set, use linear
        if ((drawable.enabledEffects & (
            ShaderManager.EFFECT_INFO.fisheye.mask |
            ShaderManager.EFFECT_INFO.whirl.mask |
            ShaderManager.EFFECT_INFO.pixelate.mask |
            ShaderManager.EFFECT_INFO.mosaic.mask
        )) !== 0) {
            return false;
        }

        // We can't use nearest neighbor unless we are a multiple of 90 rotation
        if (drawable._direction % 90 !== 0) {
            return false;
        }

        // Because SVG skins' bounding boxes are currently not pixel-aligned, the idea here is to hide blurriness
        // by using nearest-neighbor scaling if one screen-space pixel is "close enough" to one texture pixel.
        // If the scale of the skin is very close to 100 (0.99999 variance is okay I guess)
        // TODO: Make this check more precise. We should use nearest if there's less than one pixel's difference
        // between the screen-space and texture-space sizes of the skin. Mipmaps make this harder because there are
        // multiple textures (and hence multiple texture spaces) and we need to know which one to choose.
        if (Math.abs(scale[0]) > 99 && Math.abs(scale[0]) < 101 &&
            Math.abs(scale[1]) > 99 && Math.abs(scale[1]) < 101) {
            return true;
        }
        return false;
    }

    /**
     * Create a MIP for a given scale.
     * @param {number} scale - The relative size of the MIP
     * @return {SVGMIP} An object that handles creating and updating SVG textures.
     */
    createMIP (scale) {
        const isLargestMIP = this._largestMIPScale < scale;
        // TW: Silhouette will lazily read image data from our <canvas>. However, this canvas is shared
        // between the Skin and Silhouette so changing it here can mess up Silhouette. To prevent that,
        // we will force the silhouette to synchronously read the image data before we mutate the
        // canvas, unless the new MIP is the largest MIP, in which case doing so is unnecessary as we
        // will update the silhouette later anyways.
        // さらに、読み出し自体も遅いので、読み出す代わりにそのキャンバスを譲って新しいキャンバスに描く。
        if (!isLargestMIP && this._silhouetteData._lazyData === this._canvas) {
            this._canvas = document.createElement('canvas');
            this._context = this._canvas.getContext('2d');
        }

        const mip = this._drawMIP(this._canvas, this._context, scale);
        if (mip === null) return super.getTexture();

        // Check if this is the largest MIP created so far. Currently, silhouettes only get scaled up.
        if (isLargestMIP) {
            this._silhouetteData.update(this._canvas);
            this._largestMIPScale = scale;
        }

        return mip;
    }

    /**
     * @param {HTMLCanvasElement} canvas 描画に使うキャンバス
     * @param {CanvasRenderingContext2D} context そのコンテキスト
     * @param {number} scale 倍率
     * @returns {?WebGLTexture} テクスチャ。大きさが0なら null
     */
    _drawMIP (canvas, context, scale) {
        const [width, height] = this._size;
        canvas.width = width * scale;
        canvas.height = height * scale;
        if (
            canvas.width <= 0 ||
            canvas.height <= 0 ||
            // Even if the canvas at the current scale has a nonzero size, the image's dimensions are floored
            // pre-scaling; e.g. if an image has a width of 0.4 and is being rendered at 3x scale, the canvas will have
            // a width of 1, but the image's width will be rounded down to 0 on some browsers (Firefox) prior to being
            // drawn at that scale, resulting in an IndexSizeError if we attempt to draw it.
            this._svgImage.naturalWidth <= 0 ||
            this._svgImage.naturalHeight <= 0
        ) return null;
        context.clearRect(0, 0, canvas.width, canvas.height);
        context.setTransform(scale, 0, 0, scale, 0, 0);
        context.drawImage(this._svgImage, 0, 0);

        // TW: Reading image data from <canvas> is very slow and causes animations to stutter,
        // so we just use the canvas directly instead.
        const textureData = canvas;

        const textureOptions = {
            auto: false,
            wrap: this._renderer.gl.CLAMP_TO_EDGE,
            src: textureData,
            premultiplyAlpha: true
        };

        return twgl.createTexture(this._renderer.gl, textureOptions);
    }

    /**
     * 再生中に引っかかる原因になる処理を先に済ませる。
     * 画像を埋め込んだSVGは最初に描くときのデコードが遅く、数十ミリ秒止まる。使いそうな大きさのMIPを
     * 先に作っておき、実際に使うときに createMIP と同じ扱いで引き渡す。
     * 単純な図形だけのSVGには、色のある範囲の表を用意する。
     * @param {number} scale 使いそうな倍率 (100 = 等倍)
     */
    warmUp (scale) {
        if (!this._svgImageLoaded) return;
        if (this._supportsOpaqueRegions) {
            if (this._opaqueRegions === null) this._createOpaqueRegions();
            return;
        }
        const level = this._levelFor([scale, scale]);
        if (this._warmMIP !== null && this._warmMIP.level === level) return;
        this._discardWarmMIP();
        if (this._scaledMIPs[level]) return;
        const canvas = document.createElement('canvas');
        const texture = this._drawMIP(canvas, canvas.getContext('2d'), Math.pow(2, level - INDEX_OFFSET));
        if (texture !== null) this._warmMIP = {level, canvas, texture};
    }

    /** @type {boolean} warmUp で準備できるものが残っているか */
    get needsWarmUp () {
        return this.hasEmbeddedImage || (this._supportsOpaqueRegions && this._opaqueRegions === null);
    }

    /** @type {number} 用意したまま使われていないMIPの画素数 */
    get warmedPixels () {
        return this._warmMIP === null ? 0 : this._warmMIP.canvas.width * this._warmMIP.canvas.height;
    }

    _discardWarmMIP () {
        if (this._warmMIP === null) return;
        this._renderer.gl.deleteTexture(this._warmMIP.texture);
        this._warmMIP = null;
    }

    _useWarmMIP () {
        const {level, canvas, texture} = this._warmMIP;
        this._warmMIP = null;
        const scale = Math.pow(2, level - INDEX_OFFSET);
        if (this._largestMIPScale < scale) {
            this._silhouetteData.update(canvas);
            this._largestMIPScale = scale;
        }
        return texture;
    }

    updateSilhouette (scale = [100, 100]) {
        // Ensure a silhouette exists.
        this.getTexture(scale);
        this._silhouette.unlazy();
    }

    /**
     * @param {Array<number>} scale - The scaling factors to be used, each in the [0,100] range.
     * @return {WebGLTexture} The GL texture representation of this skin when drawing at the given scale.
     */
    getTexture (scale) {
        const mipLevel = this._levelFor(scale);

        if (this._svgImageLoaded && !this._scaledMIPs[mipLevel]) {
            this._scaledMIPs[mipLevel] = this._warmMIP !== null && this._warmMIP.level === mipLevel ?
                this._useWarmMIP() :
                // Can't use bitwise stuff here because we need to handle negative exponents
                this.createMIP(Math.pow(2, mipLevel - INDEX_OFFSET));
        }

        return this._scaledMIPs[mipLevel] || super.getTexture();
    }

    /**
     * @param {Array<number>} scale - The scaling factors to be used, each in the [0,100] range.
     * @returns {number} その倍率で使うMIPの番号
     */
    _levelFor (scale) {
        // The texture only ever gets uniform scale. Take the larger of the two axes.
        const scaleMax = scale ? Math.max(Math.abs(scale[0]), Math.abs(scale[1])) : 100;
        const requestedScale = Math.min(scaleMax / 100, this._maxTextureScale);

        // Math.ceil(Math.log2(scale)) means we use the "1x" texture at (0.5, 1] scale,
        // the "2x" texture at (1, 2] scale, the "4x" texture at (2, 4] scale, etc.
        // This means that one texture pixel will always be between 0.5x and 1x the size of one rendered pixel,
        // but never bigger than one rendered pixel--this prevents blurriness from blowing up the texture too much.
        return Math.max(Math.ceil(Math.log2(requestedScale)) + INDEX_OFFSET, 0);
    }

    /**
     * Do a hard reset of the existing MIPs by deleting them.
     */
    resetMIPs () {
        this._scaledMIPs.forEach(oldMIP => this._renderer.gl.deleteTexture(oldMIP));
        this._scaledMIPs.length = 0;
        this._discardWarmMIP();
        this._opaqueRegions = null;
        this._largeStamps = 0;
        this._fullMIPPending = false;
        this._largestMIPScale = 0;
    }

    /**
     * Set the contents of this skin to a snapshot of the provided SVG data.
     * @param {string} svgData - new SVG to use.
     * @param {Array<number>} [rotationCenter] - Optional rotation center for the SVG. If not supplied, it will be
     * calculated from the bounding box
     * @fires Skin.event:WasAltered
     */
    setSVG (svgData, rotationCenter) {
        // 後回しにしたMIPは、今の画像が置き換わる前に作る必要がある
        this._createPendingMIP();

        const svgTag = loadSvgString(svgData);
        const svgText = serializeSvgToString(svgTag, this._renderer.customFonts);
        this._svgImageLoaded = false;

        const {x, y, width, height} = svgTag.viewBox.baseVal;
        // While we're setting the size before the image is loaded, this doesn't cause the skin to appear with the wrong
        // size for a few frames while the new image is loading, because we don't emit the `WasAltered` event, telling
        // drawables using this skin to update, until the image is loaded.
        // We need to do this because the VM reads the skin's `size` directly after calling `setSVG`.
        // TODO: return a Promise so that the VM can read the skin's `size` after the image is loaded.
        this._size[0] = width;
        this._size[1] = height;

        // If there is another load already in progress, replace the old onload to effectively cancel the old load
        this._svgImage.onload = () => {
            if (width === 0 || height === 0) {
                super.setEmptyImageData();
                return;
            }

            const maxDimension = Math.ceil(Math.max(width, height));
            const rendererMax = this._renderer.maxTextureDimension;
            let testScale = 2;
            for (testScale; maxDimension * testScale <= rendererMax; testScale *= 2) {
                this._maxTextureScale = testScale;
            }

            this.resetMIPs();

            if (typeof rotationCenter === 'undefined') rotationCenter = this.calculateRotationCenter();
            // Compensate for viewbox offset.
            // See https://github.com/LLK/scratch-render/pull/90.
            this._rotationCenter[0] = rotationCenter[0] - x;
            this._rotationCenter[1] = rotationCenter[1] - y;

            this._svgImageLoaded = true;

            this.emitWasAltered();
            this._supportsOpaqueRegions = OpaqueRegions.isSupportedSVG(svgText);
            this.hasEmbeddedImage = svgText.includes('<image');
            if (this.needsWarmUp) this._renderer.scheduleSkinWarmUp(this);
        };

        this._svgImage.src = `data:image/svg+xml;utf8,${encodeURIComponent(svgText)}`;
    }

}

module.exports = SVGSkin;
