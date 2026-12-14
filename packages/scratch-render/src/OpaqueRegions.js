/**
 * 大部分が透明なスタンプについて、色が付きうる画素を含む矩形だけを求める。
 *
 * 透明なテクセルは描いても何も変えないので、矩形の外を塗らなくても結果は同じになる。描く図形そのものは変えず、
 * 同じ四角形をシザー矩形を変えながら描くため、矩形の中の画素も変わらない。
 *
 * コスチュームのどこに色があるかは、中心からの距離と向きの表で持つ。魚眼レンズは距離だけを変えるので、
 * 逆算すれば同じ表が使える。判定はすべて「色があるかもしれない」側に倒す。
 */

/** 表を作るときに描く大きさ (長い辺の画素数) */
const MAP_SIZE = 512;

const RADIUS_BINS = 128;
const ANGLE_BINS = 128;
const MAX_RADIUS = 1.4143;
const STRIDE = (ANGLE_BINS * 2) + 1;

/** 矩形を1つ増やす手間に見合う画素数 */
const RECTANGLE_COST = 50000;

/** これより小さいスタンプは調べない */
const MIN_AREA = 300000;

/** 大きなスタンプがこの回数だけ描かれたら表を作る */
const MIN_STAMPS = 4;

/** シェーダの計算精度が低い環境でも安全なように、中心からの距離に持たせる余裕 */
const RADIUS_MARGIN = 0.002;

/** 拡大率で描かれ方が変わりうる機能 (フィルタ、文字、画像など) を使わないSVGだけを対象にする */
const SUPPORTED_ELEMENTS = new Set([
    'svg', 'g', 'defs', 'title', 'desc', 'path', 'circle', 'ellipse', 'rect', 'line', 'polygon', 'polyline',
    'linearGradient', 'radialGradient', 'stop'
]);

/**
 * @param {string} svgText SVG
 * @returns {boolean} 低い解像度で描いたものから、色のある範囲を推定できるか
 */
const isSupportedSVG = svgText => !svgText.includes('vector-effect') && !svgText.includes('<!') &&
    (svgText.match(/<[^\s/>!?]+/g) || []).every(i => SUPPORTED_ELEMENTS.has(i.slice(1).replace(/^svg:/, '')));

const areaOf = i => (i.to - i.from) * (i.end - i.start);

/**
 * @param {number} value 描画先の座標
 * @returns {boolean} 画素の中心に重なっているか
 */
const isPixelCenter = value => Math.abs(value - Math.floor(value) - 0.5) < 0.01;

class OpaqueRegions {
    /**
     * @param {HTMLImageElement} image 読み込み済みのSVG
     * @param {number} width コスチュームの幅
     * @param {number} height コスチュームの高さ
     */
    constructor (image, width, height) {
        this._width = width;
        this._height = height;
        this._recent = [];

        const scale = MAP_SIZE / Math.max(width, height);
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(width * scale);
        canvas.height = Math.ceil(height * scale);
        const context = canvas.getContext('2d', {willReadFrequently: true});
        context.setTransform(scale, 0, 0, scale, 0, 0);
        context.drawImage(image, 0, 0);
        const pixels = new Uint32Array(context.getImageData(0, 0, canvas.width, canvas.height).data.buffer);

        const occupied = new Uint8Array(RADIUS_BINS * ANGLE_BINS);
        let nearest = Infinity;
        let farthest = -Infinity;
        for (let row = 0, i = 0; row < canvas.height; row++) {
            const y = ((row + 0.5) / (height * scale) * 2) - 1;
            for (let column = 0; column < canvas.width; column++, i++) {
                if (pixels[i] === 0) continue;
                const x = ((column + 0.5) / (width * scale) * 2) - 1;
                const radius = Math.sqrt((x * x) + (y * y));
                if (radius < nearest) nearest = radius;
                if (radius > farthest) farthest = radius;
                const radiusBin = Math.min(Math.floor(radius / MAX_RADIUS * RADIUS_BINS), RADIUS_BINS - 1);
                const turn = (Math.atan2(y, x) / (2 * Math.PI)) + 0.5;
                occupied[(radiusBin * ANGLE_BINS) + (Math.floor(turn * ANGLE_BINS) % ANGLE_BINS)] = 1;
            }
        }
        this._nearest = nearest;
        this._farthest = farthest;

        // 範囲内に色があるかを一度で調べるための累積和。向きは1周分多く持つ。
        this._sums = new Uint16Array((RADIUS_BINS + 1) * STRIDE);
        for (let r = 0; r < RADIUS_BINS; r++) {
            let sum = 0;
            for (let a = 0; a < ANGLE_BINS * 2; a++) {
                sum += occupied[(r * ANGLE_BINS) + (a % ANGLE_BINS)];
                this._sums[((r + 1) * STRIDE) + a + 1] = this._sums[(r * STRIDE) + a + 1] + sum;
            }
        }
    }

    /**
     * @param {number} from 中心からの距離の下限
     * @param {number} to 中心からの距離の上限
     * @param {number} angle 向き
     * @param {number} spread 向きの幅の半分
     * @returns {boolean} 色があるかもしれないか
     */
    _isOccupied (from, to, angle, spread) {
        const low = Math.max(Math.floor(from / MAX_RADIUS * RADIUS_BINS), 0);
        const high = Math.min(Math.floor(to / MAX_RADIUS * RADIUS_BINS), RADIUS_BINS - 1) + 1;
        if (low >= high) return to >= MAX_RADIUS;
        let start = 0;
        let end = ANGLE_BINS;
        if (spread < Math.PI * 0.9) {
            const turn = (angle / (2 * Math.PI)) + 0.5;
            const half = spread / (2 * Math.PI);
            start = Math.floor((turn - half) * ANGLE_BINS);
            end = Math.floor((turn + half) * ANGLE_BINS) + 1;
            if (start < 0) {
                start += ANGLE_BINS;
                end += ANGLE_BINS;
            }
        }
        const sums = this._sums;
        return sums[(high * STRIDE) + end] - sums[(low * STRIDE) + end] -
            sums[(high * STRIDE) + start] + sums[(low * STRIDE) + start] > 0;
    }

    /**
     * @param {Float32Array} matrix スプライトの四角形をステージ座標に写す行列
     * @param {number} fisheye 魚眼レンズの指数。使っていなければ1
     * @param {number} texelScale コスチュームの大きさに対するテクスチャの倍率
     * @param {number} quality ステージ座標に対する描画先の倍率
     * @param {Array<number>} stage ステージの大きさ
     * @param {Array<number>} viewport 描画先のうちスタンプが占める範囲 [x, y, 幅, 高さ]
     * @returns {?Array<Array<number>>} 互いに重ならない [x, y, 幅, 高さ] の一覧。全体を描くべきなら null
     */
    find (matrix, fisheye, texelScale, quality, stage, viewport) {
        const [left, bottom, width, height] = viewport;
        if (!(fisheye > 0.01 && width * height > 0)) return null;

        // 描画先の座標から、コスチュームの中心を原点、端を±1とする座標への変換
        const a = matrix[0] * quality * -0.5;
        const b = matrix[1] * quality * 0.5;
        const c = matrix[4] * quality * 0.5;
        const d = matrix[5] * quality * -0.5;
        const centerX = (stage[0] * 0.5 * quality) + (matrix[12] * quality);
        const centerY = (stage[1] * 0.5 * quality) - (matrix[13] * quality);
        const determinant = (a * d) - (b * c);
        if (!(Math.abs(determinant) > 1)) return null;
        // 魚眼レンズの計算は中心ちょうどの画素で 0/0 になり、何が描かれるか決まらない
        if (fisheye !== 1 && isPixelCenter(centerX) && isPixelCenter(centerY)) return null;

        const key = [a, b, c, d, centerX, centerY, fisheye, texelScale, left, bottom, width, height];
        const known = this._recent.find(i => i.key.every((value, index) => value === key[index]));
        if (known) return known.rectangles;
        const rectangles = this._find(
            d / determinant, -c / determinant, -b / determinant, a / determinant,
            centerX, centerY, fisheye, texelScale, left, bottom, width, height
        );
        if (this._recent.length >= 4) this._recent.shift();
        this._recent.push({key, rectangles});
        return rectangles;
    }

    _find (xx, xy, yx, yy, centerX, centerY, fisheye, texelScale, left, bottom, width, height) {
        // 補間や縁のぼかし、表の粗さによるずれの上限
        const margin = 2 * Math.SQRT2 * (
            (4 / (texelScale * Math.min(this._width, this._height))) +
            (2 / (MAP_SIZE * Math.min(this._width, this._height) / Math.max(this._width, this._height)))
        );
        const nearest = Math.max(this._nearest - margin, 0);
        const farthest = this._farthest + margin;
        // 魚眼レンズを逆算して、色がありうる距離の範囲を求める
        const inner = (nearest < 1 ? Math.pow(nearest, 1 / fisheye) : nearest) - RADIUS_MARGIN;
        const outer = (farthest < 1 ? Math.pow(farthest, 1 / fisheye) : farthest) + RADIUS_MARGIN;

        const cell = Math.max(16, Math.ceil(Math.max(width, height) / 32));
        const reach = (cell * 0.5) + 2;
        const reachX = (Math.abs(xx) + Math.abs(xy)) * reach;
        const reachY = (Math.abs(yx) + Math.abs(yy)) * reach;
        const radius = reach * Math.max(
            Math.hypot(xx + xy, yx + yy),
            Math.hypot(xx - xy, yx - yy)
        );
        const tooNear = inner > radius ? (inner - radius) * (inner - radius) : 0;
        const tooFar = (outer + radius) * (outer + radius);

        const closed = [];
        let open = [];
        for (let top = 0; top < height; top += cell) {
            const end = Math.min(top + cell, height);
            const spans = [];
            for (let from = 0; from < width; from += cell) {
                const dx = left + from + (cell * 0.5) - centerX;
                const dy = bottom + top + (cell * 0.5) - centerY;
                const x = (xx * dx) + (xy * dy);
                const y = (yx * dx) + (yy * dy);
                const squared = (x * x) + (y * y);
                if (
                    squared < tooNear || squared > tooFar || Math.abs(x) > 1 + reachX || Math.abs(y) > 1 + reachY
                ) continue;

                const distance = Math.sqrt(squared);
                const near = Math.max(distance - radius - RADIUS_MARGIN, 0);
                const far = distance + radius + RADIUS_MARGIN;
                const low = (near < 1 ? Math.pow(near, fisheye) : near) - margin;
                const high = (far < 1 ? Math.pow(far, fisheye) : far) + margin;
                const spread = radius < distance ? Math.asin(radius / distance) : Math.PI;
                const blur = low > margin ? Math.asin(margin / low) : Math.PI;
                if (!this._isOccupied(low, high, Math.atan2(y, x), spread + blur + RADIUS_MARGIN)) continue;

                const to = Math.min(from + cell, width);
                const last = spans[spans.length - 1];
                if (last && (from - last.to) * (end - top) < RECTANGLE_COST) last.to = to;
                else spans.push({from, to, start: top, end});
            }

            // 上の行の矩形とまとめても無駄な面積が小さければ1つにする。半透明の色が二重に乗らないよう、重なりは作らない。
            const next = [];
            while (spans.length > 0) {
                const span = spans.shift();
                let best = null;
                let bestWaste = RECTANGLE_COST;
                for (const i of open) {
                    const joined = {
                        from: Math.min(i.from, span.from),
                        to: Math.max(i.to, span.to),
                        start: i.start,
                        end
                    };
                    const waste = areaOf(joined) - areaOf(i) - areaOf(span);
                    const isApart = other => other === i || other.to <= joined.from || other.from >= joined.to ||
                        other.end <= joined.start || other.start >= joined.end;
                    if (
                        waste < bestWaste && closed.every(isApart) && open.every(isApart) &&
                        next.every(isApart) && spans.every(isApart)
                    ) {
                        best = {above: i, joined};
                        bestWaste = waste;
                    }
                }
                if (best === null) {
                    next.push(span);
                } else {
                    open.splice(open.indexOf(best.above), 1);
                    next.push(best.joined);
                }
            }
            closed.push(...open);
            open = next;
        }
        closed.push(...open);
        if (closed.reduce((sum, i) => sum + areaOf(i), 0) > width * height * 0.9) return null;
        return closed.map(i => [left + i.from, bottom + i.start, i.to - i.from, i.end - i.start]);
    }
}

OpaqueRegions.isSupportedSVG = isSupportedSVG;
OpaqueRegions.MIN_AREA = MIN_AREA;
OpaqueRegions.MIN_STAMPS = MIN_STAMPS;

module.exports = OpaqueRegions;
