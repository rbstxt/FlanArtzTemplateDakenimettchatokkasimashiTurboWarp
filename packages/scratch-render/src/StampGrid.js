/**
 * @fileoverview 格子状に並んだ大量の penStamp を、1枚ずつ描いたときと同じ画素になるようにまとめて描く。
 *
 * 対象は「全画素が同じ色で不透明なテクスチャ」を、位置だけ変えて順番に押していく場合。このとき最終的な画素の色は
 * 「その画素を覆うスタンプのうち最後に押されたもの」の色になる。同じ行に並ぶ同色のスタンプは1つの長い矩形に
 * まとめられるので、矩形を押した順に描けばよい。
 *
 * 矩形の内側は必ず覆われている。縁から一定距離以内の画素だけは、元の1枚1枚の四角形について、GPUの
 * ラスタライザと同じ頂点の丸めと塗りつぶし規則を整数演算で再現して判定する。丸めの粒度と規則はGPUごとに
 * 違いうるので、最初に小さなテクスチャへ描いて実測する。
 *
 * 色は本物のスプライトシェーダで 1x1 に描いて作る (NaN になる効果値の挙動もGPU任せで一致する)。
 */

const twgl = require('twgl.js');

const ShaderManager = require('./ShaderManager');

const PALETTE_SIZE = 256;
const CALIBRATION_SIZE = 256;

/** 色だけを変え、形を変えない効果 */
const COLOR_EFFECTS =
    ShaderManager.EFFECT_INFO.color.mask |
    ShaderManager.EFFECT_INFO.brightness.mask |
    ShaderManager.EFFECT_INFO.ghost.mask;

const CALIBRATION_VERTEX = `#version 300 es
precision highp float;
uniform int u_vertical;
void main () {
    // 4.5 + δ から始まる幅4の矩形を1行ずつ描く。画素4の中心は 4.5 にある。
    float delta = float(gl_InstanceID - ${CALIBRATION_SIZE / 2}) / ${CALIBRATION_SIZE * 8}.0;
    float along = (gl_VertexID & 1) == 0 ? 4.5 + delta : 8.0;
    float across = float(gl_InstanceID + (gl_VertexID >> 1));
    vec2 position = u_vertical == 1 ? vec2(across, along) : vec2(along, across);
    gl_Position = vec4(position * ${2 / CALIBRATION_SIZE} - 1.0, 0.0, 1.0);
}`;

const CALIBRATION_FRAGMENT = `#version 300 es
precision highp float;
out vec4 outColor;
void main () {
    outColor = vec4(1.0);
}`;

const GRID_COMMON = `#version 300 es
precision highp float;
precision highp int;
precision highp isampler2D;
// (列, 0) と (行, 1) に、その列・行による位置の寄与が固定小数点で入っている
uniform isampler2D u_table;
// 固定小数点の小数部のビット数
uniform int u_fractionBits;
// 1なら位置を整数に丸める (高品質ペンが無効のときの Drawable と同じ)
uniform int u_roundPosition;
uniform ivec2 u_origin;

// セルの中心。framebuffer のピクセル座標の固定小数点
ivec2 cellCenter (int column, int row) {
    ivec2 position = texelFetch(u_table, ivec2(column, 0), 0).xy + texelFetch(u_table, ivec2(row, 1), 0).xy;
    if (u_roundPosition == 1) {
        position = ((position + (1 << (u_fractionBits - 1))) >> u_fractionBits) << u_fractionBits;
    }
    return ivec2(position.x, -position.y) + u_origin;
}
`;

const GRID_VERTEX = `${GRID_COMMON}
layout(location = 0) in uvec4 a_run;
uniform vec2 u_size;
uniform vec2 u_along;
uniform vec2 u_extent;
uniform float u_margin;
flat out ivec3 v_run;
flat out int v_color;
flat out vec2 v_start;
void main () {
    v_run = ivec3(a_run.xyz);
    v_color = int(a_run.w);
    float unit = exp2(-float(u_fractionBits));
    v_start = vec2(cellCenter(v_run.y, v_run.x)) * unit;
    vec2 end = vec2(cellCenter(v_run.z, v_run.x)) * unit;
    vec2 across = vec2(-u_along.y, u_along.x);
    vec2 position = (gl_VertexID & 1) == 0 ?
        v_start - u_along * (u_extent.x + u_margin) :
        end + u_along * (u_extent.x + u_margin);
    position += across * (u_extent.y + u_margin) * ((gl_VertexID & 2) == 0 ? -1.0 : 1.0);
    gl_Position = vec4(position * 2.0 / u_size - 1.0, 0.0, 1.0);
}`;

const GRID_FRAGMENT = `${GRID_COMMON}
uniform sampler2D u_palette;
uniform vec2 u_along;
// 1枚のスタンプの半分の大きさ (並びの方向, 直交方向)
uniform vec2 u_extent;
uniform float u_margin;
uniform float u_spacing;
// 1なら矩形の内側でも1枚ずつ判定する
uniform int u_exactOnly;
// スタンプの四隅。中心からの差、反時計回り
uniform ivec2 u_corners[4];
// ラスタライザの頂点の小数部のビット数と、境界上の画素をどちら側の辺に含めるか
uniform int u_snapBits;
uniform ivec2 u_inclusive;
flat in ivec3 v_run;
flat in int v_color;
flat in vec2 v_start;
out vec4 outColor;

// cross(a, b) の符号。誤差なし
int crossSign (ivec2 a, ivec2 b) {
    float estimate = float(a.x) * float(b.y) - float(a.y) * float(b.x);
    if (abs(estimate) > 1e9) return estimate > 0.0 ? 1 : -1;
    // 結果が32ビットに収まると分かっているので、途中の桁あふれは打ち消し合う
    uint wrapped = uint(a.x) * uint(b.y) - uint(a.y) * uint(b.x);
    return sign(int(wrapped));
}

bool covers (int column, ivec2 pixelCenter) {
    ivec2 center = cellCenter(column, v_run.x);
    int shift = u_fractionBits - u_snapBits;
    ivec2 corners[4];
    for (int i = 0; i < 4; i++) {
        corners[i] = ((center + u_corners[i] + (1 << (shift - 1))) >> shift) - pixelCenter;
    }
    for (int i = 0; i < 4; i++) {
        ivec2 a = corners[i];
        ivec2 b = corners[(i + 1) & 3];
        int side = crossSign(a, b);
        if (side < 0) return false;
        if (side == 0) {
            ivec2 edge = b - a;
            bool inside = edge.y == 0 ? edge.x * u_inclusive.y > 0 : edge.y * u_inclusive.x < 0;
            if (!inside) return false;
        }
    }
    return true;
}

void main () {
    vec2 offset = gl_FragCoord.xy - v_start;
    float along = dot(offset, u_along);
    float across = abs(dot(offset, vec2(-u_along.y, u_along.x)));
    float runLength = float(v_run.z - v_run.y) * u_spacing;
    vec2 inner = u_extent - u_margin;
    if (u_exactOnly == 1 || across >= inner.y || along <= -inner.x || along >= runLength + inner.x) {
        float reach = u_extent.x + u_margin;
        int first = max(v_run.y, v_run.y + int(ceil((along - reach) / u_spacing)));
        int last = min(v_run.z, v_run.y + int(floor((along + reach) / u_spacing)));
        ivec2 pixelCenter = (ivec2(gl_FragCoord.xy) << u_snapBits) + (1 << (u_snapBits - 1));
        bool covered = false;
        for (int column = first; column <= last && !covered; column++) {
            covered = covers(column, pixelCenter);
        }
        if (!covered) discard;
    }
    outColor = texelFetch(u_palette, ivec2(v_color & ${PALETTE_SIZE - 1}, v_color / ${PALETTE_SIZE}), 0);
}`;

const isFiniteNumber = value => value - value === 0;

class StampGrid {
    /**
     * @param {RenderWebGL} renderer レンダラ
     */
    constructor (renderer) {
        this._renderer = renderer;
        this._gl = renderer._gl;

        /** 使えると確認できたか。未確認なら null */
        this._supported = null;

        // 同じ色で不透明なテクスチャか。テクスチャごとに1回だけ調べる
        this._uniformTextures = new WeakMap();

        this._paletteTexture = null;
        this._paletteSlots = new Map();
        this._paletteSource = null;
        this._paletteCount = 0;

        this._tableData = new Int32Array(0);
        this._tableWidth = 0;
    }

    /**
     * @returns {boolean} この環境で使えるか
     */
    get supported () {
        if (this._supported === null) {
            this._supported = false;
            try {
                this._supported = this._initialize();
            } catch (e) {
                // 使えなければ1枚ずつ描くだけなので、失敗は致命的ではない
            }
        }
        return this._supported;
    }

    _initialize () {
        const gl = this._gl;
        if (!gl.drawArraysInstanced || !gl.texStorage2D) return false;

        this._renderer._doExitDrawRegion();
        const calibration = this._calibrate();
        if (!calibration) return false;
        this._snapBits = calibration.snapBits;
        this._inclusive = calibration.inclusive;

        this._program = twgl.createProgramInfo(gl, [GRID_VERTEX, GRID_FRAGMENT]);
        if (!this._program) return false;

        this._runBuffer = gl.createBuffer();
        this._vao = gl.createVertexArray();
        gl.bindVertexArray(this._vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this._runBuffer);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribIPointer(0, 4, gl.UNSIGNED_SHORT, 8, 0);
        gl.vertexAttribDivisor(0, 1);
        gl.bindVertexArray(null);

        this._tableTexture = gl.createTexture();
        this._paletteTexture = this._createTarget(PALETTE_SIZE);
        this._paletteFramebuffer = this._createFramebuffer(this._paletteTexture);
        this._maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
        return true;
    }

    _createTarget (size) {
        const gl = this._gl;
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, size, size);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        return texture;
    }

    _createFramebuffer (texture) {
        const gl = this._gl;
        const framebuffer = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        return framebuffer;
    }

    /**
     * ラスタライザの頂点の丸め幅と、辺の真上にある画素の扱いを測る。
     * @returns {?{snapBits: number, inclusive: Array<number>}} 想定した規則に当てはまらなければ null
     */
    _calibrate () {
        const gl = this._gl;
        const program = twgl.createProgramInfo(gl, [CALIBRATION_VERTEX, CALIBRATION_FRAGMENT]);
        if (!program) return null;
        const texture = this._createTarget(CALIBRATION_SIZE);
        const framebuffer = this._createFramebuffer(texture);
        const vao = gl.createVertexArray();
        gl.bindVertexArray(vao);
        gl.viewport(0, 0, CALIBRATION_SIZE, CALIBRATION_SIZE);
        gl.useProgram(program.program);
        gl.disable(gl.BLEND);

        const thresholds = [0, 1].map(vertical => {
            gl.clearColor(0, 0, 0, 0);
            gl.clear(gl.COLOR_BUFFER_BIT);
            twgl.setUniforms(program, {u_vertical: vertical});
            gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, CALIBRATION_SIZE);
            const pixels = new Uint8Array(CALIBRATION_SIZE * 4);
            if (vertical) gl.readPixels(0, 4, CALIBRATION_SIZE, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
            else gl.readPixels(4, 0, 1, CALIBRATION_SIZE, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
            let covered = 0;
            while (covered < CALIBRATION_SIZE && pixels[covered * 4] === 255) covered++;
            for (let i = covered; i < CALIBRATION_SIZE; i++) {
                if (pixels[i * 4] !== 0) return NaN;
            }
            // 最初に外れた矩形の左端が、画素中心からどれだけ右にあったか
            return (covered - 0.5 - (CALIBRATION_SIZE / 2)) / (CALIBRATION_SIZE * 8);
        });

        gl.enable(gl.BLEND);
        gl.bindVertexArray(null);
        gl.deleteVertexArray(vao);
        twgl.bindFramebufferInfo(gl, null);
        gl.deleteFramebuffer(framebuffer);
        gl.deleteTexture(texture);
        gl.deleteProgram(program.program);

        // 最近接丸めなら、境目は丸め幅の半分だけ中心からずれる
        const bits = thresholds.map(i => Math.round(-Math.log2(Math.abs(i) * 2)));
        this.calibration = {thresholds, bits};
        if (bits[0] !== bits[1] || !(bits[0] >= 4 && bits[0] <= 9)) return null;
        return {
            snapBits: bits[0],
            inclusive: thresholds.map(i => (i > 0 ? 1 : -1))
        };
    }

    /**
     * 全テクセルが同じ不透明色なら、補間も端の扱いも結果に影響しない。
     * @param {WebGLTexture} texture 調べるテクスチャ
     * @returns {boolean} 全テクセルが同じ不透明色か
     */
    _isSolid (texture) {
        if (this._uniformTextures.has(texture)) return this._uniformTextures.get(texture);
        const gl = this._gl;
        const framebuffer = this._createFramebuffer(texture);
        let solid = false;
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) {
            gl.bindTexture(gl.TEXTURE_2D, texture);
            // WebGL2 にはテクスチャの寸法を問い合わせるAPIがないので、シェーダの textureSize で調べる
            const [width, height] = this._textureSize(texture);
            gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
            const pixels = new Uint8Array(width * height * 4);
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
            const colors = new Uint32Array(pixels.buffer);
            solid = pixels[3] === 255 && colors.every(i => i === colors[0]);
        }
        twgl.bindFramebufferInfo(gl, null);
        gl.deleteFramebuffer(framebuffer);
        this._uniformTextures.set(texture, solid);
        return solid;
    }

    _textureSize (texture) {
        const gl = this._gl;
        if (!this._sizeProgram) {
            this._sizeProgram = twgl.createProgramInfo(gl, [`#version 300 es
                void main () {
                    gl_Position = vec4(0.0, 0.0, 0.0, 1.0);
                    gl_PointSize = 4.0;
                }`, `#version 300 es
                precision highp float;
                uniform highp sampler2D u_texture;
                out vec4 outColor;
                void main () {
                    ivec2 size = textureSize(u_texture, 0);
                    outColor = vec4(size.x & 255, size.x >> 8, size.y & 255, size.y >> 8) / 255.0;
                }`]);
        }
        const target = this._createTarget(1);
        const framebuffer = this._createFramebuffer(target);
        const vao = gl.createVertexArray();
        gl.bindVertexArray(vao);
        gl.viewport(0, 0, 1, 1);
        gl.disable(gl.BLEND);
        gl.useProgram(this._sizeProgram.program);
        twgl.setUniforms(this._sizeProgram, {u_texture: texture});
        gl.drawArrays(gl.POINTS, 0, 1);
        const pixel = new Uint8Array(4);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        gl.enable(gl.BLEND);
        gl.bindVertexArray(null);
        gl.deleteVertexArray(vao);
        gl.deleteFramebuffer(framebuffer);
        gl.deleteTexture(target);
        return [pixel[0] | (pixel[1] << 8), pixel[2] | (pixel[3] << 8)];
    }

    /**
     * penStamp が描くはずだった内容を記録する。
     * @param {Drawable} drawable スタンプするDrawable
     * @param {number} quality ペンの解像度の倍率
     * @returns {object} 記録
     */
    static describe (drawable, quality) {
        const uniforms = drawable.getUniforms();
        const rotation = drawable._rotationMatrix;
        const adjusted = drawable._rotationAdjusted;
        const scale = drawable.scale;
        const matrix = uniforms.u_modelMatrix;
        return {
            effects: drawable.enabledEffects,
            uniforms: {
                u_color: uniforms.u_color,
                u_brightness: uniforms.u_brightness,
                u_ghost: uniforms.u_ghost
            },
            texture: drawable.skin.getTexture([scale[0] * quality, scale[1] * quality]),
            skinSize: drawable.skin.size,
            // 四隅 = ±axisX/2 ± axisY/2 + offset
            axisX: [matrix[0], matrix[1]],
            axisY: [matrix[4], matrix[5]],
            offset: [
                (rotation[0] * adjusted[0]) + (rotation[4] * adjusted[1]),
                (rotation[1] * adjusted[0]) + (rotation[5] * adjusted[1])
            ],
            roundPosition: !drawable._highQuality
        };
    }

    /**
     * 色ごとに、本物のシェーダで重ね塗りした結果を 1x1 に描いておく。
     * @param {Array} palette 色ごとの層の配列
     * @param {object} stamp 代表のスタンプ
     * @returns {?Array<number>} パレット番号。不透明でない色があれば null
     */
    _preparePalette (palette, stamp) {
        if (this._paletteSource !== stamp.texture) {
            this._paletteSource = stamp.texture;
            this._paletteSlots = new Map();
            this._paletteCount = 0;
        }
        const missing = palette.filter(i => !this._paletteSlots.has(i));
        if (this._paletteCount + missing.length > PALETTE_SIZE * PALETTE_SIZE) {
            this._paletteSlots = new Map();
            this._paletteCount = 0;
        }
        for (const layers of palette) {
            if (layers.length === 0) return null;
            for (const {effects} of layers) if ((effects & ~COLOR_EFFECTS) !== 0) return null;
            const first = layers[0];
            if ((first.effects & ShaderManager.EFFECT_INFO.ghost.mask) !== 0 && first.uniforms.u_ghost !== 1) {
                return null;
            }
        }

        const gl = this._gl;
        let bound = false;
        const slots = [];
        for (const layers of palette) {
            let slot = this._paletteSlots.get(layers);
            if (typeof slot === 'undefined') {
                slot = this._paletteCount++;
                this._paletteSlots.set(layers, slot);
                if (!bound) {
                    gl.bindFramebuffer(gl.FRAMEBUFFER, this._paletteFramebuffer);
                    bound = true;
                    // 作られたばかりのテクスチャは補間方法が未設定で、そのままでは黒として読まれる
                    twgl.setTextureParameters(gl, stamp.texture, {minMag: gl.LINEAR});
                }
                gl.viewport(slot % PALETTE_SIZE, Math.floor(slot / PALETTE_SIZE), 1, 1);
                for (const {effects, uniforms} of layers) {
                    const shader = this._renderer._shaderManager.getShader(
                        ShaderManager.DRAW_MODE.default, effects
                    );
                    gl.useProgram(shader.program);
                    twgl.setBuffersAndAttributes(gl, shader, this._renderer._bufferInfo);
                    twgl.setUniforms(shader, Object.assign({
                        u_skin: stamp.texture,
                        u_skinSize: stamp.skinSize,
                        u_projectionMatrix: twgl.m4.ortho(-0.5, 0.5, -0.5, 0.5, -1, 1),
                        u_modelMatrix: twgl.m4.identity()
                    }, uniforms));
                    twgl.drawBufferInfo(gl, this._renderer._bufferInfo, gl.TRIANGLES);
                }
            }
            slots.push(slot);
        }
        return slots;
    }

    /**
     * @param {PenSkin} skin 描き込むペンレイヤー
     * @param {object} grid 描く内容
     * @param {number} grid.width 列数
     * @param {number} grid.height 行数
     * @param {Float64Array} grid.columns 列番号ごとの位置の寄与 (x, y)。列番号は1始まりで、width + 1 まで
     * @param {Float64Array} grid.rows 行番号ごとの位置の寄与 (x, y)
     * @param {Uint16Array} grid.runs [行, 最初の列, 最後の列, 色番号] の繰り返し。描く順。色番号は書き換えられる
     * @param {number} grid.runCount 繰り返しの数
     * @param {Array<Array>} grid.palette 色番号ごとの、重ねるスタンプの配列
     * @param {object} grid.stamp 代表のスタンプ。describe() の結果
     * @returns {boolean} 描けたか。false なら何も変更していない
     */
    draw (skin, grid) {
        const {width, height, columns, rows, runs, runCount, palette, stamp} = grid;
        const {axisX, axisY, offset, roundPosition} = stamp;
        const gl = this._gl;
        const quality = skin.renderQuality;
        const tableWidth = Math.max(width, height) + 2;
        if (tableWidth > this._maxTextureSize || width < 1 || height < 1) return false;
        if (roundPosition && quality !== 1) return false;
        if (!isFiniteNumber(axisX[0] + axisX[1] + axisY[0] + axisY[1] + offset[0] + offset[1])) return false;

        // 固定小数点の桁数を、桁あふれしない範囲で最大にする
        let largest = 1;
        for (const i of [2, 3, (width * 2), (width * 2) + 1]) largest = Math.max(largest, Math.abs(columns[i]));
        for (const i of [2, 3, (height * 2), (height * 2) + 1]) largest = Math.max(largest, Math.abs(rows[i]));
        largest = ((largest + Math.abs(axisX[0]) + Math.abs(axisX[1]) + Math.abs(axisY[0]) + Math.abs(axisY[1]) +
            Math.abs(offset[0]) + Math.abs(offset[1])) * quality * 2) + (skin._size[0] + skin._size[1]);
        const fractionBits = Math.min(16, 30 - Math.ceil(Math.log2(largest)));
        // 丸めが同じ側に落ちる程度の精度が残らないなら使わない
        if (!(fractionBits >= this._snapBits + 2)) return false;
        const fixed = 2 ** fractionBits;

        // 列の並びの方向
        const steps = Math.max(1, width - 1);
        const last = Math.max(width, 2);
        const stepX = (columns[last * 2] - columns[2]) / steps * quality;
        const stepY = -(columns[(last * 2) + 1] - columns[3]) / steps * quality;
        const spacing = Math.hypot(stepX, stepY);
        if (!(spacing > 1e-4)) return false;
        const along = [stepX / spacing, stepY / spacing];
        const across = [-along[1], along[0]];

        // ピクセル座標 (下向き) でのスタンプの軸
        const halfX = [axisX[0] * quality / 2, -axisX[1] * quality / 2];
        const halfY = [axisY[0] * quality / 2, -axisY[1] * quality / 2];
        const dot = (a, b) => (a[0] * b[0]) + (a[1] * b[1]);
        const extent = [
            Math.abs(dot(halfX, along)) + Math.abs(dot(halfY, along)),
            Math.abs(dot(halfX, across)) + Math.abs(dot(halfY, across))
        ];
        const sides = [Math.hypot(...halfX), Math.hypot(...halfY)];
        // 並びとスタンプの辺が平行でなければ、まとめた矩形の内側でも覆われない画素がありうる
        const skew = Math.min(
            Math.abs(dot(halfX, across)) + Math.abs(dot(halfY, along)),
            Math.abs(dot(halfX, along)) + Math.abs(dot(halfY, across))
        );
        const margin = roundPosition ? 1.5 : 0.02;
        const exactOnly = roundPosition || skew > 0.005 ||
            Math.min(...sides) * 2 < spacing + (margin * 4);

        if (!this._isSolid(stamp.texture)) return false;

        this._renderer._doExitDrawRegion();
        const slots = this._preparePalette(palette, stamp);
        if (slots === null) {
            twgl.bindFramebufferInfo(gl, null);
            return false;
        }
        for (let i = 3; i < runCount * 4; i += 4) runs[i] = slots[runs[i]];

        // 回転していなければ列と行が独立なので、先に倍精度で丸めて誤差をなくす
        let aligned = roundPosition;
        for (let i = 1; aligned && i <= width; i++) aligned = columns[(i * 2) + 1] === 0;
        for (let i = 1; aligned && i <= height; i++) aligned = rows[i * 2] === 0;
        const toFixed = aligned ?
            value => Math.round(value) * fixed :
            value => Math.round(value * quality * fixed);

        if (this._tableData.length !== tableWidth * 4) this._tableData = new Int32Array(tableWidth * 4);
        const table = this._tableData;
        for (let i = 2; i < (width + 1) * 2; i++) table[i] = toFixed(columns[i]);
        for (let i = 2; i < (height + 1) * 2; i++) table[(tableWidth * 2) + i] = toFixed(rows[i]);

        gl.bindTexture(gl.TEXTURE_2D, this._tableTexture);
        if (this._tableWidth === tableWidth) {
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, tableWidth, 2, gl.RG_INTEGER, gl.INT, table);
        } else {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32I, tableWidth, 2, 0, gl.RG_INTEGER, gl.INT, table);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            this._tableWidth = tableWidth;
        }

        // penStamp は viewport の原点を整数に切り捨てるので、中心は常に整数になる
        const native = this._renderer._nativeSize;
        const origin = [
            (Math.floor(native[0] * 0.5 * quality) + (offset[0] * quality)) * fixed,
            (Math.floor(native[1] * 0.5 * quality) - (offset[1] * quality)) * fixed
        ].map(Math.round);
        const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => [
            (x * halfX[0]) + (y * halfY[0]),
            (x * halfX[1]) + (y * halfY[1])
        ]);
        if ((halfX[0] * halfY[1]) - (halfX[1] * halfY[0]) < 0) corners.reverse();

        twgl.bindFramebufferInfo(gl, skin._framebuffer);
        gl.viewport(0, 0, skin._size[0], skin._size[1]);
        gl.bindVertexArray(this._vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this._runBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, runs.subarray(0, runCount * 4), gl.STREAM_DRAW);
        gl.useProgram(this._program.program);
        twgl.setUniforms(this._program, {
            u_table: this._tableTexture,
            u_fractionBits: fractionBits,
            u_roundPosition: roundPosition && !aligned ? 1 : 0,
            u_origin: origin,
            u_size: [Math.floor(skin._size[0]), Math.floor(skin._size[1])],
            u_along: along,
            u_extent: extent,
            u_margin: margin,
            u_palette: this._paletteTexture,
            u_spacing: spacing,
            u_exactOnly: exactOnly ? 1 : 0,
            u_corners: corners.flat().map(i => Math.round(i * fixed)),
            u_snapBits: this._snapBits,
            u_inclusive: this._inclusive
        });
        gl.disable(gl.BLEND);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, runCount);
        gl.enable(gl.BLEND);
        gl.bindVertexArray(null);
        twgl.bindFramebufferInfo(gl, null);
        return true;
    }
}

module.exports = StampGrid;
