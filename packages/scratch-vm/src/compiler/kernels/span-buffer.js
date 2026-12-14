/**
 * @fileoverview 画素単位のZバッファと同じ結果を、行ごとの区間リストで求める。
 *
 * 元のスクリプトは「画素の深度が未設定、または既存の深度 > 新しい深度 なら上書き」を画素ごとに行う。
 * 1つの三角形が1行に落とす影は連続した区間で、深度は x の一次式になる。区間どうしの重なりは両端の
 * 深度差が丸め誤差の上限より十分大きければ途中で逆転しないので、まとめて決着をつけられる。
 * 差が小さい、または逆転する区間だけは、元と同じ倍精度の式を画素ごとに評価する。近似はしない。
 */

const INITIAL_SEGMENTS = 1 << 16;
const INITIAL_SPANS = 1 << 16;

// キャッシュに乗りやすいように、1件分の値を隣り合わせに置く
// 区間: 最初の列, 最後の列, 影の番号, 次の区間
const SEGMENT = 4;
// 影の一次式: 基準x, 基準xでの深度, 傾き, 途中の値の大きさの上限
const PLANE = 4;
// 影の範囲: 色番号, 行, 最初の列, 最後の列
const EXTENT = 4;

const grow = (array, size) => {
    const result = new array.constructor(size);
    result.set(array);
    return result;
};

class SpanBuffer {
    /**
     * @param {number} width 列数
     * @param {number} height 行数
     * @param {number} res 1セルの大きさ
     */
    constructor (width, height, res) {
        this.width = width;
        this.height = height;
        this.res = res;

        // 列の中心座標。インデックスは1始まりの列番号 (0と width + 1 も使う)。
        this.columnX = new Float64Array(width + 2);
        for (let c = 0; c < width + 2; c++) {
            this.columnX[c] = -240 + (res * (c - 0.5));
        }

        // 行ごとの区間リスト (列の昇順、互いに重ならない)。headは最初の区間
        this.head = new Int32Array(height + 1);
        // 直前に触った区間。次に入る区間はたいてい近くなので、ここから探し始める
        this.cursor = new Int32Array(height + 1);
        this.segmentData = new Int32Array(INITIAL_SEGMENTS * SEGMENT);
        this.planes = new Float64Array(INITIAL_SPANS * PLANE);
        this.extents = new Int32Array(INITIAL_SPANS * EXTENT);

        // 最右列は元のスクリプトの文字列処理の都合で特殊扱いになる。string-zbuffer.js を参照。
        this.lastColumnTouched = new Uint8Array(height + 1);

        this.colors = [];
        this.colorIndex = new Map();

        this.reset();
    }

    reset () {
        this.head.fill(-1);
        this.cursor.fill(-1);
        this.lastColumnTouched.fill(0);
        this.segments = 0;
        this.spans = 0;
        this.colors.length = 0;
        this.colorIndex.clear();
        this.pristine = true;

        // 最後に深度を調べたセルと、最後に書き込んだセル
        this.lastCheckRow = 0;
        this.lastCheckColumn = 0;
        this.lastCheckSpan = -1;
        this.lastWriteRow = 0;
        this.lastWriteColumn = 0;
        this.lastWriteSpan = -1;
    }

    /**
     * @param {number} h 整数 0-999
     * @param {number} s 整数 0-999
     * @param {number} v 整数 0-999
     * @returns {number} 色番号
     */
    addColor (h, s, v) {
        const key = (((h * 1000) + s) * 1000) + v;
        let index = this.colorIndex.get(key);
        if (typeof index === 'undefined') {
            index = this.colors.length;
            this.colors.push({h, s, v});
            this.colorIndex.set(key, index);
        }
        return index;
    }

    /**
     * @param {number} span 影の番号
     * @param {number} column 列番号
     * @returns {number} その列での深度 (元のスクリプトと同じ演算順)
     */
    depthAt (span, column) {
        const plane = span * PLANE;
        return (this.planes[plane + 2] * (this.columnX[column] - this.planes[plane])) + this.planes[plane + 1];
    }

    /**
     * @param {number} span 影の番号
     * @returns {number} 色番号
     */
    colorOf (span) {
        return this.extents[span * EXTENT];
    }

    /**
     * 1行分の連続したセル列を深度テスト付きで書き込む。
     * @param {number} row 行番号 (1始まり)
     * @param {number} from 最初の列 (1以上)
     * @param {number} to 最後の列 (width - 1 以下)
     * @param {number} left 一次式の基準x
     * @param {number} z0 基準xでの深度
     * @param {number} slope 傾き
     * @param {number} color 色番号
     */
    insert (row, from, to, left, z0, slope, color) {
        const span = this.spans++;
        if (this.spans * PLANE > this.planes.length) {
            this.planes = grow(this.planes, this.planes.length * 2);
            this.extents = grow(this.extents, this.extents.length * 2);
        }
        // 1回の呼び出しで増える区間は、多くても1列につき2つ
        if ((this.segments + ((to - from + 2) * 2)) * SEGMENT > this.segmentData.length) {
            this.segmentData = grow(this.segmentData, this.segmentData.length * 2);
        }
        const columnX = this.columnX;
        const planes = this.planes;
        const data = this.segmentData;
        const head = this.head;

        // 式の途中に現れる値の大きさの上限。丸め誤差はこれに 2^-52 程度を掛けたものに収まる。
        const magnitude = (Math.abs(slope) * (240 + this.res + Math.abs(left))) + Math.abs(z0);
        const plane = span * PLANE;
        planes[plane] = left;
        planes[plane + 1] = z0;
        planes[plane + 2] = slope;
        planes[plane + 3] = magnitude;
        const extents = this.extents;
        extents[plane] = color;
        extents[plane + 1] = row;
        extents[plane + 2] = from;
        extents[plane + 3] = to;

        let segments = this.segments;
        // previous は current の直前の区間。cursorから始めたときは -1 のままだが、current の開始列が from より
        // 小さいので、previous が必要になる前に必ず current の次へ進む
        let previous = -1;
        let current = this.cursor[row];
        if (current === -1 || data[current * SEGMENT] >= from) current = head[row];
        let position = from;
        let lastWrite = -1;
        let touched = current;

        while (position <= to) {
            while (current !== -1 && data[(current * SEGMENT) + 1] < position) {
                previous = current;
                current = data[(current * SEGMENT) + 3];
            }

            // 未設定のセル
            if (current === -1 || data[current * SEGMENT] > position) {
                let gapEnd = to;
                if (current !== -1 && data[current * SEGMENT] - 1 < to) gapEnd = data[current * SEGMENT] - 1;
                const p = previous * SEGMENT;
                if (previous !== -1 && data[p + 2] === span && data[p + 1] === position - 1) {
                    data[p + 1] = gapEnd;
                } else {
                    const id = segments++;
                    const n = id * SEGMENT;
                    data[n] = position;
                    data[n + 1] = gapEnd;
                    data[n + 2] = span;
                    data[n + 3] = current;
                    if (previous === -1) head[row] = id;
                    else data[p + 3] = id;
                    previous = id;
                }
                touched = previous;
                lastWrite = gapEnd;
                position = gapEnd + 1;
                continue;
            }

            // 既存の区間との重なり
            const c = current * SEGMENT;
            const currentEnd = data[c + 1];
            const other = data[c + 2];
            const overlapEnd = to < currentEnd ? to : currentEnd;
            const otherPlane = other * PLANE;
            const otherLeft = planes[otherPlane];
            const otherZ0 = planes[otherPlane + 1];
            const otherSlope = planes[otherPlane + 2];
            const startX = columnX[position];
            const endX = columnX[overlapEnd];
            const startDifference =
                ((otherSlope * (startX - otherLeft)) + otherZ0) - ((slope * (startX - left)) + z0);
            const endDifference =
                ((otherSlope * (endX - otherLeft)) + otherZ0) - ((slope * (endX - left)) + z0);
            const tolerance = (magnitude + planes[otherPlane + 3]) * 1e-13;

            if (startDifference < -tolerance && endDifference < -tolerance) {
                position = overlapEnd + 1;
                continue;
            }

            let x = position;
            const allWin = startDifference > tolerance && endDifference > tolerance;
            while (x <= overlapEnd) {
                // [x, winEnd] = 連続して新しい方が手前になる範囲
                let winEnd;
                if (allWin) {
                    winEnd = overlapEnd;
                } else {
                    while (
                        x <= overlapEnd &&
                        !((otherSlope * (columnX[x] - otherLeft)) + otherZ0 > (slope * (columnX[x] - left)) + z0)
                    ) x++;
                    if (x > overlapEnd) break;
                    winEnd = x;
                    while (
                        winEnd < overlapEnd &&
                        (otherSlope * (columnX[winEnd + 1] - otherLeft)) + otherZ0 >
                            (slope * (columnX[winEnd + 1] - left)) + z0
                    ) winEnd++;
                }

                const now = current * SEGMENT;
                if (data[now] < x) {
                    // 左側を残す
                    let rest = data[now + 3];
                    data[now + 1] = x - 1;
                    if (winEnd < currentEnd) {
                        const id = segments++;
                        const n = id * SEGMENT;
                        data[n] = winEnd + 1;
                        data[n + 1] = currentEnd;
                        data[n + 2] = other;
                        data[n + 3] = rest;
                        rest = id;
                    }
                    const id = segments++;
                    const n = id * SEGMENT;
                    data[n] = x;
                    data[n + 1] = winEnd;
                    data[n + 2] = span;
                    data[n + 3] = rest;
                    data[now + 3] = id;
                    previous = id;
                    current = rest;
                } else {
                    const p = previous * SEGMENT;
                    const merge = previous !== -1 && data[p + 2] === span && data[p + 1] === x - 1;
                    if (winEnd < currentEnd) {
                        data[now] = winEnd + 1;
                        if (merge) {
                            data[p + 1] = winEnd;
                        } else {
                            const id = segments++;
                            const n = id * SEGMENT;
                            data[n] = x;
                            data[n + 1] = winEnd;
                            data[n + 2] = span;
                            data[n + 3] = current;
                            if (previous === -1) head[row] = id;
                            else data[p + 3] = id;
                            previous = id;
                        }
                    } else if (merge) {
                        // current はリストから外れる
                        data[p + 1] = winEnd;
                        current = data[now + 3];
                        data[p + 3] = current;
                    } else {
                        data[now + 2] = span;
                        previous = current;
                        current = data[now + 3];
                    }
                }
                touched = previous;
                lastWrite = winEnd;
                x = winEnd + 1;
            }
            position = overlapEnd + 1;
        }

        this.segments = segments;
        // 外れた区間を指したままにならないよう、今回書き込んだ区間か、探し始めた区間だけを覚える
        if (touched !== -1) this.cursor[row] = touched;

        if (lastWrite !== -1) {
            this.lastWriteRow = row;
            this.lastWriteColumn = lastWrite;
            this.lastWriteSpan = span;
        }
        this.lastCheckRow = row;
        this.lastCheckColumn = to;
        this.lastCheckSpan = span;
    }

    /**
     * 行の区間を左から順に調べる。
     * @param {number} row 行番号
     * @param {function(number, number, number)} callback 最初の列, 最後の列, 影の番号
     */
    forEachSegment (row, callback) {
        const data = this.segmentData;
        for (let i = this.head[row]; i !== -1; i = data[(i * SEGMENT) + 3]) {
            callback(data[i * SEGMENT], data[(i * SEGMENT) + 1], data[(i * SEGMENT) + 2]);
        }
    }

    /**
     * 全区間を [行, 最初の列, 最後の列, 色番号] の繰り返しとして書き出す。
     * @param {Uint16Array} output 書き出し先
     * @param {number} extraColor lastColumnTouched の行の最後に足す、最右列だけの区間の色番号
     * @returns {number} 書き出した区間の数
     */
    writeRuns (output, extraColor) {
        const {head, width, segmentData: data, extents, lastColumnTouched} = this;
        let count = 0;
        for (let row = 1; row < head.length; row++) {
            let i = head[row];
            if (i === -1) continue;
            for (; i !== -1; i = data[(i * SEGMENT) + 3]) {
                const segment = i * SEGMENT;
                output[count] = row;
                output[count + 1] = data[segment];
                output[count + 2] = data[segment + 1];
                output[count + 3] = extents[data[segment + 2] * EXTENT];
                count += 4;
            }
            if (lastColumnTouched[row]) {
                output[count] = row;
                output[count + 1] = width;
                output[count + 2] = width;
                output[count + 3] = extraColor;
                count += 4;
            }
        }
        return count / 4;
    }

    /**
     * @param {number} row 行番号
     * @param {number} column 列番号
     * @returns {number} そのセルに見えている影の番号。未設定なら -1
     */
    spanAt (row, column) {
        let result = -1;
        this.forEachSegment(row, (start, end, span) => {
            if (start <= column && column <= end) result = span;
        });
        return result;
    }

    /**
     * ある影を書き込む直前に、そのセルが持っていた影の番号を求める。
     * @param {number} row 行番号
     * @param {number} column 列番号
     * @param {number} before この影より前に書かれたものだけを見る
     * @returns {number} 影の番号。未設定だったなら -1
     */
    spanBefore (row, column, before) {
        const extents = this.extents;
        let result = -1;
        for (let i = 0; i < before; i++) {
            const extent = i * EXTENT;
            if (extents[extent + 1] !== row || extents[extent + 2] > column || extents[extent + 3] < column) continue;
            if (result === -1 || this.depthAt(result, column) > this.depthAt(i, column)) result = i;
        }
        return result;
    }
}

module.exports = SpanBuffer;
