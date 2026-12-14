/**
 * @fileoverview 画素単位のZバッファと同じ結果を、行ごとの区間リストで求める。
 *
 * 元のスクリプトは「画素の深度が未設定、または既存の深度 > 新しい深度 なら上書き」を画素ごとに行う。
 * 1つの三角形が1行に落とす影は連続した区間で、深度は x の一次式になる。区間どうしの重なりは両端の
 * 深度差が丸め誤差の上限より十分大きければ途中で逆転しないので、まとめて決着をつけられる。
 * 差が小さい、または逆転する区間だけは、元と同じ倍精度の式を画素ごとに評価する。近似はしない。
 */

const INITIAL_SEGMENTS = 1 << 15;
const INITIAL_SPANS = 1 << 14;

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

        // 行ごとの区間リスト (x の昇順、互いに重ならない)
        this.head = new Int32Array(height + 1);
        this.segmentStart = new Int32Array(INITIAL_SEGMENTS);
        this.segmentEnd = new Int32Array(INITIAL_SEGMENTS);
        this.segmentSpan = new Int32Array(INITIAL_SEGMENTS);
        this.segmentNext = new Int32Array(INITIAL_SEGMENTS);

        // 区間を出した三角形の一次式: z = slope * (x - left) + z0
        this.spanLeft = new Float64Array(INITIAL_SPANS);
        this.spanZ0 = new Float64Array(INITIAL_SPANS);
        this.spanSlope = new Float64Array(INITIAL_SPANS);
        this.spanMagnitude = new Float64Array(INITIAL_SPANS);
        this.spanColor = new Int32Array(INITIAL_SPANS);
        this.spanRow = new Int32Array(INITIAL_SPANS);
        this.spanFrom = new Int32Array(INITIAL_SPANS);
        this.spanTo = new Int32Array(INITIAL_SPANS);

        // 最右列は元のスクリプトの文字列処理の都合で特殊扱いになる。zbuffer.js を参照。
        this.lastColumnTouched = new Uint8Array(height + 1);

        this.colors = [];
        this.colorIndex = new Map();

        this.reset();
    }

    reset () {
        this.head.fill(-1);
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
        this.lastCheckZ = 0;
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

    _addSegment (start, end, span, next) {
        const id = this.segments++;
        if (id === this.segmentStart.length) {
            const size = id * 2;
            this.segmentStart = grow(this.segmentStart, size);
            this.segmentEnd = grow(this.segmentEnd, size);
            this.segmentSpan = grow(this.segmentSpan, size);
            this.segmentNext = grow(this.segmentNext, size);
        }
        this.segmentStart[id] = start;
        this.segmentEnd[id] = end;
        this.segmentSpan[id] = span;
        this.segmentNext[id] = next;
        return id;
    }

    /**
     * @param {number} span 区間番号
     * @param {number} column 列番号
     * @returns {number} その列での深度 (元のスクリプトと同じ演算順)
     */
    depthAt (span, column) {
        return (this.spanSlope[span] * (this.columnX[column] - this.spanLeft[span])) + this.spanZ0[span];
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
        if (span === this.spanLeft.length) {
            const size = span * 2;
            this.spanLeft = grow(this.spanLeft, size);
            this.spanZ0 = grow(this.spanZ0, size);
            this.spanSlope = grow(this.spanSlope, size);
            this.spanMagnitude = grow(this.spanMagnitude, size);
            this.spanColor = grow(this.spanColor, size);
            this.spanRow = grow(this.spanRow, size);
            this.spanFrom = grow(this.spanFrom, size);
            this.spanTo = grow(this.spanTo, size);
        }
        const columnX = this.columnX;
        this.spanLeft[span] = left;
        this.spanZ0[span] = z0;
        this.spanSlope[span] = slope;
        // 式の途中に現れる値の大きさの上限。丸め誤差はこれに 2^-52 程度を掛けたものに収まる。
        const magnitude = (Math.abs(slope) * (240 + this.res + Math.abs(left))) + Math.abs(z0);
        this.spanMagnitude[span] = magnitude;
        this.spanColor[span] = color;
        this.spanRow[span] = row;
        this.spanFrom[span] = from;
        this.spanTo[span] = to;

        let previous = -1;
        let current = this.head[row];
        let position = from;
        let lastWrite = -1;

        while (position <= to) {
            while (current !== -1 && this.segmentEnd[current] < position) {
                previous = current;
                current = this.segmentNext[current];
            }

            // 未設定のセル
            if (current === -1 || this.segmentStart[current] > position) {
                const gapEnd = current === -1 ? to : Math.min(to, this.segmentStart[current] - 1);
                if (
                    previous !== -1 &&
                    this.segmentSpan[previous] === span &&
                    this.segmentEnd[previous] === position - 1
                ) {
                    this.segmentEnd[previous] = gapEnd;
                } else {
                    const id = this._addSegment(position, gapEnd, span, current);
                    if (previous === -1) this.head[row] = id;
                    else this.segmentNext[previous] = id;
                    previous = id;
                }
                lastWrite = gapEnd;
                position = gapEnd + 1;
                continue;
            }

            // 既存の区間との重なり
            const other = this.segmentSpan[current];
            const overlapEnd = Math.min(to, this.segmentEnd[current]);
            const otherLeft = this.spanLeft[other];
            const otherZ0 = this.spanZ0[other];
            const otherSlope = this.spanSlope[other];
            const startX = columnX[position];
            const endX = columnX[overlapEnd];
            const startDifference =
                ((otherSlope * (startX - otherLeft)) + otherZ0) - ((slope * (startX - left)) + z0);
            const endDifference =
                ((otherSlope * (endX - otherLeft)) + otherZ0) - ((slope * (endX - left)) + z0);
            const tolerance = (magnitude + this.spanMagnitude[other]) * 1e-13;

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

                const segmentEnd = this.segmentEnd[current];
                if (this.segmentStart[current] < x) {
                    // 左側を残す
                    const after = this.segmentNext[current];
                    this.segmentEnd[current] = x - 1;
                    const rest = winEnd < segmentEnd ?
                        this._addSegment(winEnd + 1, segmentEnd, other, after) :
                        after;
                    const id = this._addSegment(x, winEnd, span, rest);
                    this.segmentNext[current] = id;
                    previous = id;
                    current = rest;
                } else {
                    const merge = previous !== -1 &&
                        this.segmentSpan[previous] === span &&
                        this.segmentEnd[previous] === x - 1;
                    if (winEnd < segmentEnd) {
                        this.segmentStart[current] = winEnd + 1;
                        if (merge) {
                            this.segmentEnd[previous] = winEnd;
                        } else {
                            const id = this._addSegment(x, winEnd, span, current);
                            if (previous === -1) this.head[row] = id;
                            else this.segmentNext[previous] = id;
                            previous = id;
                        }
                    } else if (merge) {
                        this.segmentEnd[previous] = winEnd;
                        current = this.segmentNext[current];
                        this.segmentNext[previous] = current;
                    } else {
                        this.segmentSpan[current] = span;
                        previous = current;
                        current = this.segmentNext[current];
                    }
                }
                lastWrite = winEnd;
                x = winEnd + 1;
            }
            position = overlapEnd + 1;
        }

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
     * @param {number} row 行番号
     * @param {number} column 列番号
     * @returns {number} そのセルに見えている区間番号。未設定なら -1
     */
    spanAt (row, column) {
        for (let i = this.head[row]; i !== -1; i = this.segmentNext[i]) {
            if (this.segmentStart[i] <= column && column <= this.segmentEnd[i]) return this.segmentSpan[i];
        }
        return -1;
    }

    /**
     * ある区間を書き込む直前に、そのセルが持っていた区間番号を求める。
     * @param {number} row 行番号
     * @param {number} column 列番号
     * @param {number} before この区間より前に書かれたものだけを見る
     * @returns {number} 区間番号。未設定だったなら -1
     */
    spanBefore (row, column, before) {
        let result = -1;
        for (let i = 0; i < before; i++) {
            if (this.spanRow[i] !== row || this.spanFrom[i] > column || this.spanTo[i] < column) continue;
            if (result === -1 || this.depthAt(result, column) > this.depthAt(i, column)) result = i;
        }
        return result;
    }
}

module.exports = SpanBuffer;
