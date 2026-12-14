/**
 * @fileoverview 「文字列リスト上のZバッファ法3Dエンジン」のカーネル。
 *
 * 対象のスクリプトは、三角形を "x1,y1,z1,...,h,s,v,normal" という文字列で、Zバッファと色バッファを
 * 1行 = 1文字列のリストで持ち、1画素書くたびに行の文字列を1文字ずつ組み立て直す。最後に1画素を1スタンプで描く。
 * 計算量は O(画素数 * 行の文字数) なので、480x270で毎秒1フレームにも届かず、4Kでは事実上終わらない。
 *
 * ここでは同じアルゴリズムを型付き配列と区間リストで実行する。守っていること:
 *  - 演算は元と同じ倍精度・同じ順序。
 *  - リストの最終状態は (読まれた時点で) 元と同じ内容に復元される。
 *  - 元のスクリプトの癖 (最右列の扱い、1行ずれる行番号など) もそのまま再現する。
 *  - 非有限値など、扱いきれない入力では何も変更せず false を返し、元のスクリプトをそのまま動かす。
 */

const {setLazy, getVirtual} = require('./lazy-list');
const SpanBuffer = require('./span-buffer');

const FIELDS = 13;

/** Scratchの数値キャスト (NaNは0) */
const num = value => {
    const n = +value;
    return n === n ? n : 0;
};

const isFiniteNumber = value => value - value === 0;

const listItem = (list, index) => {
    const item = list[index - 1];
    return typeof item === 'undefined' ? '' : item;
};

const listSet = (variable, index, value) => {
    const list = variable.value;
    if (index <= list.length) {
        list[index - 1] = value;
        variable._monitorUpToDate = false;
    }
};

const cosine = angle => Math.round(Math.cos((Math.PI * angle) / 180) * 1e10) / 1e10;
const sine = angle => Math.round(Math.sin((Math.PI * angle) / 180) * 1e10) / 1e10;

/**
 * "||グループ名" の見出しと三角形の行からなるリストの仮想表現。
 */
class TriangleList {
    /**
     * @param {Array} rows 元のリスト
     * @returns {?TriangleList} 想定した形式でなければ null
     */
    static parse (rows) {
        const result = new TriangleList();
        const coordinates = [];
        for (let i = 0; i < rows.length; i++) {
            const row = `${rows[i]}`;
            if (row.includes('||')) {
                result.headers.push({text: row, key: row.toLowerCase(), row: i, start: result.count, end: result.count});
                continue;
            }
            const fields = row.split(',');
            if (fields.length !== FIELDS || result.headers.length === 0) return null;
            for (let j = 0; j < 9; j++) {
                const value = num(fields[j]);
                if (!isFiniteNumber(value)) return null;
                coordinates.push(value);
            }
            for (let j = 9; j < FIELDS; j++) {
                if (!isFiniteNumber(num(fields[j]))) return null;
            }
            result.source.push(row);
            result.h.push(fields[9]);
            result.s.push(fields[10]);
            result.v.push(fields[11]);
            result.normal.push(fields[12]);
            result.count++;
            result.headers[result.headers.length - 1].end = result.count;
        }
        result.rows = rows.length;
        result.coordinates = Float64Array.from(coordinates);
        return result;
    }

    constructor () {
        this.rows = 0;
        this.count = 0;
        this.headers = [];
        /** 座標が未変更の行は元の文字列、変更後は null */
        this.source = [];
        this.h = [];
        this.s = [];
        this.v = [];
        this.normal = [];
        this.coordinates = null;
    }

    clone () {
        const result = new TriangleList();
        result.rows = this.rows;
        result.count = this.count;
        result.headers = this.headers;
        result.source = this.source.slice();
        result.h = this.h;
        result.s = this.s;
        result.v = this.v;
        result.normal = this.normal.slice();
        result.coordinates = this.coordinates.slice();
        return result;
    }

    findGroup (name) {
        const key = `||${name}`.toLowerCase();
        for (const header of this.headers) {
            if (header.key === key) return header;
        }
        return null;
    }

    /** 1行をカンマで分割したもの。元のスクリプトが読み取り用リストに作る内容と同じ。 */
    fields (index) {
        if (this.source[index] !== null) return this.source[index].split(',');
        const result = [];
        for (let i = 0; i < 9; i++) result.push(`${this.coordinates[(index * 9) + i]}`);
        result.push(this.h[index], this.s[index], this.v[index], `${this.normal[index]}`);
        return result;
    }

    toList () {
        const result = [];
        for (const header of this.headers) {
            result.push(header.text);
            for (let i = header.start; i < header.end; i++) {
                result.push(this.source[i] === null ? this.fields(i).join(',') : this.source[i]);
            }
        }
        return result;
    }

    attach (variable) {
        setLazy(variable, this, () => this.toList());
    }

    /**
     * @param {import('../../engine/variable')} variable リスト変数
     * @returns {?TriangleList} 仮想表現
     */
    static from (variable) {
        const virtual = getVirtual(variable);
        if (virtual !== null) return virtual instanceof TriangleList ? virtual : null;
        const parsed = TriangleList.parse(variable.value);
        if (parsed) parsed.attach(variable);
        return parsed;
    }
}

/** 色・深度バッファ4リストに共通の仮想表現 */
class Frame {
    constructor (width, height, res) {
        this.spans = new SpanBuffer(width, height, res);
        this.width = width;
        this.height = height;
        this.res = res;
        this.holders = [];
    }

    /** このフレームの内容をまだ誰かが遅延参照しているか */
    isInUse () {
        for (const variable of this.holders) {
            const virtual = getVirtual(variable);
            if (virtual && virtual.frame === this) return true;
        }
        return false;
    }

    hold (variable, kind, materialize) {
        if (!this.holders.includes(variable)) this.holders.push(variable);
        setLazy(variable, {frame: this, kind}, materialize);
    }

    /** 1行分の深度文字列 */
    depthRow (row) {
        const spans = this.spans;
        const cells = new Array(this.width).fill('n');
        spans.forEachSegment(row, (start, end, span) => {
            for (let x = start; x <= end; x++) cells[x - 1] = `${spans.depthAt(span, x)}`;
        });
        if (spans.lastColumnTouched[row]) {
            // 最右列を調べると、末尾の1文字を読み飛ばす癖で "n" が消え、行末にカンマが付く
            cells[this.width - 1] = '';
            return `${cells.join(',')},`;
        }
        return cells.join(',');
    }

    /** 1行分の色文字列 */
    colorRow (row, channel) {
        const spans = this.spans;
        const cells = new Array(this.width).fill('000');
        spans.forEachSegment(row, (start, end, span) => {
            cells.fill(`${spans.colors[spans.colorOf(span)][channel]}`.padStart(3, '0'), start - 1, end);
        });
        return cells.join(',');
    }

    rowsOf (makeRow) {
        const result = [];
        for (let row = 1; row <= this.height; row++) result.push(makeRow(row));
        return result;
    }
}

const getFrame = (variable, kind) => {
    const virtual = getVirtual(variable);
    return virtual && virtual.kind === kind ? virtual.frame : null;
};

/** 読み取り用リストに残る「最後に処理した三角形」の内容 */
const setReadList = (variable, fields) => {
    setLazy(variable, {fields}, () => fields.slice());
};

/**
 * 三角形リストの複製と、バッファの初期化
 */
const setup = {
    hash: '0e5095579fa76019f3faead2df29',
    bind ({lists, variables}) {
        const [memory, source, control, hue, saturation, brightness, depth] = lists;
        const [resolution] = variables;
        let cachedRows = [];
        let cached = null;
        let frames = [];

        return () => {
            const res = num(resolution.value);
            const width = 480 / res;
            const height = 270 / res;
            // 割り切れない解像度では元のスクリプトは終わらない。その挙動も含めて元に任せる。
            if (
                !(res > 0) || !Number.isInteger(width) || !Number.isInteger(height) ||
                width < 2 || height < 2 || width > 8192 || height > 8192
            ) return false;

            const rows = source.value;
            let same = cached !== null && rows.length === cachedRows.length;
            for (let i = 0; same && i < rows.length; i++) same = rows[i] === cachedRows[i];
            if (!same) {
                cached = TriangleList.parse(rows);
                cachedRows = rows.slice();
            }
            if (!cached) return false;

            frames = frames.filter(i => i.width === width && i.height === height && i.res === res);
            let frame = frames.find(i => !i.isInUse() ||
                (getFrame(depth, 'z') === i && i.holders.every(v => {
                    const virtual = getVirtual(v);
                    return v === depth || v === hue || v === saturation || v === brightness ||
                        !virtual || virtual.frame !== i;
                })));
            if (!frame) {
                frame = new Frame(width, height, res);
                frames.push(frame);
            }
            frame.spans.reset();

            cached.clone().attach(control);
            frame.hold(hue, 'h', () => frame.rowsOf(row => frame.colorRow(row, 'h')));
            frame.hold(saturation, 's', () => frame.rowsOf(row => frame.colorRow(row, 's')));
            frame.hold(brightness, 'v', () => frame.rowsOf(row => frame.colorRow(row, 'v')));
            frame.hold(depth, 'z', () => frame.rowsOf(row => frame.depthRow(row)));
            listSet(memory, 45, rows.length + 1);
            return true;
        };
    }
};

/**
 * グループの頂点を四元数で回転
 */
const rotate = {
    hash: '1b1a679248217a06b277aa36342e',
    bind ({lists}) {
        const [control, memory, read, rotated, quaternions, product] = lists;

        return (name, shiftXValue, shiftYValue, shiftZValue) => {
            const list = TriangleList.from(control);
            if (!list) return false;
            const group = list.findGroup(name);
            if (!group) return true;
            const shiftX = num(shiftXValue);
            const shiftY = num(shiftYValue);
            const shiftZ = num(shiftZValue);

            // 回転の合成は頂点によらないので1回だけ計算する
            const q = quaternions.value;
            let a = num(listItem(q, 1));
            let b = num(listItem(q, 2));
            let c = num(listItem(q, 3));
            let d = num(listItem(q, 4));
            let index = 1;
            const multiply = (a2, b2, c2, d2) => {
                const a3 = (((a * a2) - (b * b2)) - (c * c2)) - (d * d2);
                const b3 = (((a * b2) + (b * a2)) + (c * d2)) - (d * c2);
                const c3 = (((a * c2) - (b * d2)) + (c * a2)) + (d * b2);
                const d3 = (((a * d2) + (b * c2)) - (c * b2)) + (d * a2);
                a = a3;
                b = b3;
                c = c3;
                d = d3;
            };
            multiply(1, 0, 0, 0);
            for (let i = (q.length / 4) - 1; i >= 0.5; i--) {
                multiply(
                    num(listItem(q, (index * 4) + 1)),
                    num(listItem(q, (index * 4) + 2)),
                    num(listItem(q, (index * 4) + 3)),
                    num(listItem(q, (index * 4) + 4))
                );
                index++;
            }
            if (!isFiniteNumber(a) || !isFiniteNumber(b) || !isFiniteNumber(c) || !isFiniteNumber(d)) return false;

            const xx = (((a * a) + (b * b)) - (c * c)) - (d * d);
            const xy = 2 * ((b * c) - (a * d));
            const xz = 2 * ((a * c) + (b * d));
            const yx = 2 * ((a * d) + (b * c));
            const yy = (((a * a) - (b * b)) + (c * c)) - (d * d);
            const yz = 2 * ((c * d) - (a * b));
            const zx = 2 * ((b * d) - (a * c));
            const zy = 2 * ((c * d) + (a * b));
            const zz = (((a * a) - (b * b)) - (c * c)) + (d * d);

            const {start, end} = group;
            const data = list.coordinates;
            const result = new Float64Array((end - start) * 9);
            let ok = true;
            let rx = 0;
            let ry = 0;
            let rz = 0;
            for (let i = 0; i < result.length; i += 3) {
                const x = data[(start * 9) + i] - shiftX;
                const y = data[(start * 9) + i + 1] - shiftY;
                const z = data[(start * 9) + i + 2] - shiftZ;
                rx = ((x * xx) + (y * xy)) + (z * xz);
                ry = ((x * yx) + (y * yy)) + (z * yz);
                rz = ((x * zx) + (y * zy)) + (z * zz);
                // 文字列を経由すると -0 は 0 になる
                result[i] = rx + shiftX + 0;
                result[i + 1] = ry + shiftY + 0;
                result[i + 2] = rz + shiftZ + 0;
                if (!isFiniteNumber(result[i]) || !isFiniteNumber(result[i + 1]) || !isFiniteNumber(result[i + 2])) {
                    ok = false;
                }
            }
            if (!ok) return false;

            if (end > start) {
                const fields = list.fields(end - 1);
                for (let i = 0; i < 6; i++) fields[i] = result[result.length - 9 + i];
                setReadList(read, fields);
                const last = [rx, ry, rz];
                setLazy(rotated, {last}, () => last.slice());
                const quaternion = [a, b, c, d];
                setLazy(product, {quaternion}, () => quaternion.slice());
                data.set(result, start * 9);
                for (let i = start; i < end; i++) list.source[i] = null;
            }
            listSet(memory, 49, group.row + 2 + (end - start));
            return true;
        };
    }
};

/**
 * 平行移動と拡大縮小に共通する処理
 * @param {object} lists 対象リスト
 * @param {number} slot 行番号を残す位置
 * @param {function} prepare 引数から [頂点変換, 法線符号の変換] を作る。扱えないなら null
 * @returns {function} カーネル
 */
const mapGroup = ([control, memory, read], slot, prepare) => (name, xValue, yValue, zValue) => {
    const list = TriangleList.from(control);
    if (!list) return false;
    const group = list.findGroup(name);
    if (!group) return true;
    const operation = prepare(xValue, yValue, zValue);
    if (!operation) return false;
    const {map, normal} = operation;

    const {start, end} = group;
    const data = list.coordinates;
    const result = new Float64Array((end - start) * 9);
    for (let i = 0; i < result.length; i++) {
        const value = map(data[(start * 9) + i], i % 3) + 0;
        if (!isFiniteNumber(value)) return false;
        result[i] = value;
    }
    if (end > start) {
        setReadList(read, list.fields(end - 1));
        data.set(result, start * 9);
        for (let i = start; i < end; i++) {
            list.source[i] = null;
            if (normal) list.normal[i] = normal(num(list.normal[i]));
        }
    }
    listSet(memory, slot, group.row + 2 + (end - start));
    return true;
};

const shift = {
    hash: '05f811830fdaf8151fade7d18356',
    bind: ({lists}) => mapGroup(lists, 48, (x, y, z) => {
        const offset = [num(x), num(y), num(z)];
        return {map: (value, axis) => value + offset[axis], normal: null};
    })
};

const resize = {
    hash: '0257b9ce8d04e21a06a3751e68dd',
    bind: ({lists}) => mapGroup(lists, 47, (x, y, z) => {
        const factor = [num(x), num(y), num(z)];
        // 0倍や空文字は法線の符号計算で特別扱いされるので元に任せる
        if (!(factor[0] !== 0 && factor[1] !== 0 && factor.every(isFiniteNumber))) return null;
        const sign = (1 * 0) + (1 * ((factor[0] / Math.abs(factor[0])) * (factor[1] / Math.abs(factor[1]))));
        return {map: (value, axis) => value * factor[axis], normal: value => value * sign};
    })
};

/**
 * 頂点をyの昇順に並べる。同じ値のときの並びも元の再帰と同じになる。
 * @param {number[]} t x1,y1,z1,x2,y2,z2,x3,y3,z3
 */
const sortByY = t => {
    const swap = (i, j) => {
        for (let k = 0; k < 3; k++) {
            const temporary = t[i + k];
            t[i + k] = t[j + k];
            t[j + k] = temporary;
        }
    };
    for (;;) {
        if (t[4] < t[1]) swap(0, 3);
        else if (t[7] < t[1]) swap(0, 6);
        else if (t[7] < t[4]) swap(3, 6);
        else return;
    }
};

/**
 * 条件 value < coordinate(i) を満たす最小の i (0以上)。coordinate は単調増加。
 * @param {number} value 境界
 * @param {number} origin 原点
 * @param {number} res セルの大きさ
 * @returns {number} 番号
 */
const firstAbove = (value, origin, res) => {
    const coordinate = i => origin + (res * (i - 0.5));
    let i = Math.max(0, Math.floor(((value - origin) / res) + 0.5));
    while (i > 0 && value < coordinate(i - 1)) i--;
    while (!(value < coordinate(i))) i++;
    return i;
};

/**
 * 三角形の作業用リストに残る最終状態を再現する
 * @param {number[]} t yの昇順に並べた頂点
 * @param {number} res セルの大きさ
 * @returns {Array} 14要素のリスト
 */
const triangleState = (t, res) => {
    const [x1, y1, z1, x2, y2, z2, x3, y3, z3] = t;
    const state = [0, -135 + (res * (0 - 0.5)), 0, -240 + (res * (0 - 0.5)), '', '', '', '', '', '', '', '', '', ''];
    const scan = (from, to, xb, yb, zb) => {
        for (let row = from; row < to; row++) {
            const y = -135 + (res * (row - 0.5));
            const left = (num(state[4]) * (y - y1)) + x1;
            const right = (num(state[5]) * (y - yb)) + xb;
            const leftZ = (num(state[6]) * (y - y1)) + z1;
            const rightZ = (num(state[7]) * (y - yb)) + zb;
            state[8] = left;
            state[9] = right;
            state[10] = leftZ;
            state[11] = rightZ;
            if (left !== right) {
                const slope = (rightZ - leftZ) / (right - left);
                state[12] = slope;
                const first = firstAbove(Math.min(left, right), -240, res);
                const stop = firstAbove(Math.max(left, right), -240, res);
                if (stop > first) {
                    state[13] = (slope * ((-240 + (res * (stop - 1 - 0.5))) - left)) + leftZ;
                }
                state[2] = stop;
                state[3] = -240 + (res * (stop - 0.5));
            }
            state[0] = row + 1;
            state[1] = -135 + (res * (row + 1 - 0.5));
        }
    };
    const start = firstAbove(y1, -135, res);
    const end = firstAbove(y3, -135, res);
    state[0] = start;
    state[1] = -135 + (res * (start - 0.5));
    state[4] = (x3 - x1) / (y3 - y1);
    state[6] = (z3 - z1) / (y3 - y1);
    if (y1 === y2) {
        state[5] = (x3 - x2) / (y3 - y2);
        state[7] = (z3 - z2) / (y3 - y2);
        // 元の式は y1 を基準にしているが、この分岐では y1 = y2
        scan(start, end, x2, y1, z2);
    } else {
        state[5] = (x2 - x1) / (y2 - y1);
        state[7] = (z2 - z1) / (y2 - y1);
        const middle = firstAbove(y2, -135, res);
        scan(start, middle, x1, y1, z1);
        state[5] = (x3 - x2) / (y3 - y2);
        state[7] = (z3 - z2) / (y3 - y2);
        scan(middle, end, x2, y2, z2);
    }
    return state;
};

/**
 * 陰影計算、透視変換、裏面除去、Zバッファへの書き込み
 */
const draw = {
    hash: '1a0afffcca1d271ee26a948be528',
    bind ({lists, variables}) {
        const [
            memory, control, read, process, light, camera, triangleBuffers,
            depthEdit, depth, colorEdit, hue, saturation, brightness
        ] = lists;
        const [resolution] = variables;
        const t = new Array(9).fill(0);

        return () => {
            const list = TriangleList.from(control);
            const frame = getFrame(depth, 'z');
            if (
                !list || !frame || !frame.spans.pristine || frame.res !== num(resolution.value) ||
                getFrame(hue, 'h') !== frame ||
                getFrame(saturation, 's') !== frame ||
                getFrame(brightness, 'v') !== frame
            ) return false;

            const spans = frame.spans;
            const {width, height, res} = frame;
            const columnX = spans.columnX;
            const lightX = num(listItem(light.value, 1));
            const lightY = num(listItem(light.value, 2));
            const lightZ = num(listItem(light.value, 3));
            const pinhole = num(listItem(camera.value, 1));
            const zoom = num(listItem(camera.value, 2)) / 100;
            const data = list.coordinates;
            let ok = isFiniteNumber(lightX + lightY + lightZ + pinhole + zoom);

            const projected = [0, 0, 0, 0, 0, 0];
            let lastDrawn = null;
            let lastChecked = null;

            // 行番号 row と row の中心y: 元のスクリプトは下から数え、書き込み先は height - row になる
            const scan = (from, to, yb, xb, zb, leftSlope, rightSlope, leftDepthSlope, rightDepthSlope, color) => {
                const last = Math.min(to - 1, height - 1);
                for (let row = from; row <= last; row++) {
                    const y = -135 + (res * (row - 0.5));
                    const left = (leftSlope * (y - t[1])) + t[0];
                    const right = (rightSlope * (y - yb)) + xb;
                    if (left === right) continue;
                    const leftZ = (leftDepthSlope * (y - t[1])) + t[2];
                    const rightZ = (rightDepthSlope * (y - yb)) + zb;
                    const slope = (rightZ - leftZ) / (right - left);
                    if (!isFiniteNumber(slope) || !isFiniteNumber(left)) {
                        ok = false;
                        return;
                    }
                    const low = left < right ? left : right;
                    const high = left < right ? right : left;
                    // 塗るのは low < x かつ x <= high の列
                    if (!(low < columnX[width]) || high < columnX[1]) continue;
                    let first = Math.max(1, Math.floor(((low + 240) / res) + 0.5));
                    while (first > 1 && columnX[first - 1] > low) first--;
                    while (first <= width && !(columnX[first] > low)) first++;
                    let final = Math.min(width, Math.floor(((high + 240) / res) + 0.5) + 1);
                    while (final > 0 && columnX[final] > high) final--;
                    while (final < width && !(columnX[final + 1] > high)) final++;
                    if (first > final) continue;

                    const target = height - row;
                    if (first < width) {
                        spans.insert(target, first, Math.min(final, width - 1), left, leftZ, slope, color);
                    }
                    if (final === width) {
                        spans.lastColumnTouched[target] = 1;
                        lastChecked = {row: target, column: width, span: -1, depth: 0};
                    } else {
                        lastChecked = null;
                    }
                }
            };

            spans.pristine = false;
            for (let i = 0; ok && i < list.count; i++) {
                const o = i * 9;
                const z1 = data[o + 2];
                const z2 = data[o + 5];
                const z3 = data[o + 8];
                const normal = num(list.normal[i]);
                for (let j = 0; j < 3; j++) {
                    const divisor = (data[o + (j * 3) + 2] + pinhole) / 256;
                    projected[j * 2] = zoom * num(data[o + (j * 3)] / divisor);
                    projected[(j * 2) + 1] = zoom * num(data[o + (j * 3) + 1] / divisor);
                }
                for (let j = 0; j < 6; j++) if (!isFiniteNumber(projected[j])) ok = false;
                if (!ok) break;

                const [px1, py1, px2, py2, px3, py3] = projected;
                if (!(normal * (((px2 - px1) * (py3 - py1)) - ((px3 - px1) * (py2 - py1))) > 0)) continue;

                const e1 = data[o + 3] - data[o];
                const e2 = data[o + 4] - data[o + 1];
                const e3 = data[o + 5] - data[o + 2];
                const e4 = data[o + 6] - data[o];
                const e5 = data[o + 7] - data[o + 1];
                const e6 = data[o + 8] - data[o + 2];
                const n1 = (e2 * e6) - (e3 * e5);
                const n2 = (e3 * e4) - (e1 * e6);
                const n3 = (e1 * e5) - (e2 * e4);
                const lambert = normal * num(
                    ((lightX * n1) + ((lightY * n2) + (lightZ * n3))) /
                    Math.sqrt((n1 * n1) + ((n2 * n2) + (n3 * n3)))
                );
                const h = Math.round(num(list.h[i]));
                const s = Math.round(num(list.s[i]));
                const v = Math.round(((((lambert + Math.abs(lambert)) / 2) * 0.6) + 0.4) * num(list.v[i]));
                // 3桁固定の色バッファに収まらない値は、元のスクリプトでは桁ずれを起こす
                if (!(h >= 0 && h <= 999 && s >= 0 && s <= 999 && v >= 0 && v <= 999)) {
                    ok = false;
                    break;
                }
                const color = spans.addColor(h, s, v);

                t[0] = px1;
                t[1] = py1;
                t[2] = z1;
                t[3] = px2;
                t[4] = py2;
                t[5] = z2;
                t[6] = px3;
                t[7] = py3;
                t[8] = z3;
                sortByY(t);
                lastDrawn = t.slice();

                // 画面より上は読み飛ばせる
                const top = -135 + (res * (height + 1 - 0.5));
                if (t[1] < top) {
                    const limit = value => (value < top ? firstAbove(value, -135, res) : height + 1);
                    const start = limit(t[1]);
                    const end = limit(t[7]);
                    const leftSlope = (t[6] - t[0]) / (t[7] - t[1]);
                    const leftDepthSlope = (t[8] - t[2]) / (t[7] - t[1]);
                    if (t[1] === t[4]) {
                        scan(
                            start, end, t[1], t[3], t[5],
                            leftSlope, (t[6] - t[3]) / (t[7] - t[4]),
                            leftDepthSlope, (t[8] - t[5]) / (t[7] - t[4]), color
                        );
                    } else {
                        const middle = limit(t[4]);
                        scan(
                            start, middle, t[1], t[0], t[2],
                            leftSlope, (t[3] - t[0]) / (t[4] - t[1]),
                            leftDepthSlope, (t[5] - t[2]) / (t[4] - t[1]), color
                        );
                        scan(
                            middle, end, t[4], t[3], t[5],
                            leftSlope, (t[6] - t[3]) / (t[7] - t[4]),
                            leftDepthSlope, (t[8] - t[5]) / (t[7] - t[4]), color
                        );
                    }
                }
            }

            if (!ok) {
                // バッファを初期状態に戻し、元のスクリプトに最初からやらせる
                spans.reset();
                return false;
            }

            listSet(memory, 50, list.rows + 1);
            if (list.rows > 0) {
                const lastHeader = list.headers[list.headers.length - 1];
                if (lastHeader.end > lastHeader.start) {
                    setReadList(read, list.fields(list.count - 1));
                } else {
                    read.value = [];
                    read._monitorUpToDate = false;
                }
            }
            if (list.count > 0) {
                const last = projected.slice();
                setLazy(process, {last}, () => last.slice());
            }
            if (lastDrawn !== null) {
                setLazy(triangleBuffers, {lastDrawn}, () => triangleState(lastDrawn, res));
            }
            if (lastChecked !== null || spans.lastCheckSpan !== -1) {
                const row = lastChecked === null ? spans.lastCheckRow : lastChecked.row;
                const column = lastChecked === null ? spans.lastCheckColumn : lastChecked.column;
                frame.hold(depthEdit, 'depth-edit', () => {
                    const text = frame.depthRow(row);
                    if (column === width) return [text, text.length, column, ''];
                    const before = spans.spanBefore(row, column, spans.lastCheckSpan);
                    const now = spans.depthAt(spans.spanAt(row, column), column);
                    const old = before === -1 ? 'n' : `${spans.depthAt(before, column)}`;
                    return [text, text.length - `${now}`.length + old.length, column, old];
                });
            }
            if (spans.lastWriteSpan !== -1) {
                const row = spans.lastWriteRow;
                const color = spans.colors[spans.colorOf(spans.lastWriteSpan)];
                const pad = value => `${value}`.padStart(3, '0');
                frame.hold(colorEdit, 'color-edit', () => [
                    frame.colorRow(row, 'h'),
                    frame.colorRow(row, 's'),
                    frame.colorRow(row, 'v'),
                    (4 * width) - 1,
                    pad(color.h),
                    pad(color.s),
                    pad(color.v)
                ]);
            }
            return true;
        };
    },

    /**
     * 最初の数フレームだけ遅くならないように、架空の三角形を処理してJITコンパイルを済ませておく。
     * プロジェクトの変数には触らない。
     * @returns {function()} 数ミリ秒ずつ進める関数
     */
    createWarmUp () {
        const list = value => ({value, _monitorUpToDate: false});
        const [source, control, hue, saturation, brightness, depth] = Array.from({length: 6}, () => list([]));
        const resolution = {value: '0.5'};
        source.value = ['||warm up'];
        for (let i = 0; i < 400; i++) {
            const x = ((i * 37) % 400) - 200;
            const y = ((i * 53) % 220) - 110;
            const z = (i * 29) % 50;
            const side = i % 2 === 0 ? 1 : -1;
            source.value.push([
                x, y, z, x + (side * (20 + (i % 30))), y + (i % 7), z + (i % 11), x + (i % 13), y + 30 + (i % 9), z,
                i % 999, 50, 99, side
            ].join(','));
        }
        const start = setup.bind({
            lists: [list([]), source, control, hue, saturation, brightness, depth],
            variables: [resolution]
        });
        const run = this.bind({
            lists: [
                list([]), control, list([]), list([]), list([0, 0, -1]), list([256, 100]), list([]),
                list([]), depth, list([]), hue, saturation, brightness
            ],
            variables: [resolution]
        });
        return () => start() && run();
    }
};

/**
 * 色バッファを1セル1スタンプで描く
 */
const present = {
    hash: '1d473445b25ce919d939a41f8784',
    bind ({lists, variables, procedures, thread}) {
        const [read, depth, hue, saturation, brightness, , position] = lists;
        const [resolution, colorSet, , screenSize] = variables;
        const target = thread.target;
        const runtime = target.runtime;
        const stampCell = procedures[1];

        // 色だけで決まるスタンプの見た目。位置や大きさには依存しない。
        const layerCache = new Map();
        let columns = new Float64Array(0);
        let rows = new Float64Array(0);
        let runs = new Uint16Array(0);

        const callStamp = (cellX, cellY, res, h, s, v) => stampCell(
            cellX, cellY, '', 90, res * 2, 'dot', h, s, v, 0
        );

        return () => {
            const frame = getFrame(depth, 'z');
            const res = num(resolution.value);
            if (
                !frame || frame.res !== res || !stampCell ||
                getFrame(hue, 'h') !== frame ||
                getFrame(saturation, 's') !== frame ||
                getFrame(brightness, 'v') !== frame
            ) return false;
            const penState = runtime.ext_pen && runtime.ext_pen._getPenState(target);
            if (!penState || penState.penDown || target.onTargetMoved || target.isStage) return false;
            const renderer = runtime.renderer;
            if (renderer && !(renderer.canStampGrid && renderer.canStampGrid())) return false;

            const {spans, width, height} = frame;
            let lastRow = 0;
            for (let row = height; row > 0; row--) {
                if (spans.head[row] !== -1) {
                    lastRow = row;
                    break;
                }
            }

            const cameraX = num(listItem(position.value, 1));
            const cameraY = num(listItem(position.value, 2));
            const cameraZ = num(listItem(position.value, 3));
            const angle = num(listItem(position.value, 4));
            const cameraSize = num(listItem(position.value, 5));
            const screen = num(screenSize.value);
            const cos = cosine(angle);
            const sin = sine(angle);
            const scale = (cameraSize / 100) * num(256 / (0 + cameraZ));
            const offset = num(colorSet.value);
            const cellX = column => -240 + (res * (column - 0.5));
            const cellY = row => 135 - (res * (row - 0.5));
            const stageX = (column, row) => screen * (
                (((cellX(column) + cameraX) * cos) - ((cellY(row) + cameraY) * sin)) * scale
            );
            const stageY = (column, row) => screen * (
                (((cellX(column) + cameraX) * sin) + ((cellY(row) + cameraY) * cos)) * scale
            );

            if (lastRow !== 0) {
                if (!isFiniteNumber(offset) || !isFiniteNumber(scale * screen) || !(cameraZ > 0)) return false;

                let drawn = true;
                if (renderer) {
                    drawn = this.drawGrid({
                        frame, res, renderer, runtime, target, callStamp, layerCache, offset, cellX, cellY,
                        stageX, stageY, cameraX, cameraY, cos, sin, factor: scale * screen,
                        buffers: {
                            get columns () {
                                if (columns.length !== (width + 2) * 2) columns = new Float64Array((width + 2) * 2);
                                return columns;
                            },
                            get rows () {
                                if (rows.length !== (height + 2) * 2) rows = new Float64Array((height + 2) * 2);
                                return rows;
                            },
                            runs: size => {
                                if (runs.length < size) runs = new Uint16Array(size * 2);
                                return runs;
                            }
                        }
                    });
                }
                if (!drawn) return false;

                // スプライトと作業リストの最終状態は、最後のセルを元のスクリプトに処理させて作る。
                // 絵は描き終わっているので、スタンプだけを無効にする。
                let column = width;
                let color = {h: 0, s: 0, v: 0};
                if (!spans.lastColumnTouched[lastRow]) {
                    spans.forEachSegment(lastRow, (start, end, span) => {
                        column = end;
                        color = spans.colors[spans.colorOf(span)];
                    });
                }
                const finish = () => callStamp(
                    cellX(column), cellY(lastRow), res, color.h + offset, color.s, color.v
                );
                if (renderer) renderer.captureStamps(finish);
                else finish();
            }

            frame.hold(read, 'read', () => {
                if (lastRow === 0) return ['', '', '', '', 0, height, 1];
                const pad = value => `${value}`.padStart(3, '0');
                const touched = spans.lastColumnTouched[lastRow];
                const span = touched ? -1 : spans.spanAt(lastRow, width);
                const color = span === -1 ? {h: 0, s: 0, v: 0} : spans.colors[spans.colorOf(span)];
                const length = frame.depthRow(lastRow).length;
                return [
                    pad(color.h), pad(color.s), pad(color.v),
                    touched ? '' : 'n',
                    width, height,
                    touched ? length + 1 : length + 2
                ];
            });
            return true;
        };
    },

    /**
     * @param {object} options bind を参照
     * @returns {boolean} 描けたか。false のときは何も変更していない
     */
    drawGrid (options) {
        const {
            frame, res, renderer, runtime, callStamp, layerCache, offset, cellX, cellY, stageX, stageY,
            target, cameraX, cameraY, cos, sin, factor, buffers
        } = options;
        const {spans, width, height} = frame;

        // 実物のスプライトを1回動かしてスタンプ条件 (大きさ、コスチューム、向き) を採取する。
        // 効果の値・最小サイズ制限・設定の違いをここで計算し直さないので、本家とずれない。
        const sample = (column, row, color) => {
            const captured = renderer.captureStamps(() => callStamp(
                cellX(column), cellY(row), res, color.h + offset, color.s, color.v
            ));
            if (captured === null) return null;
            return {layers: captured, x: target.x, y: target.y};
        };

        // 画面端のフェンス処理などで位置が一次変換から外れるなら扱わない
        let reference = null;
        for (const [column, row] of [[1, 1], [width, 1], [1, height], [width, height]]) {
            const corner = sample(column, row, {h: 0, s: 0, v: 0});
            if (
                corner === null ||
                corner.x !== stageX(column, row) ||
                corner.y !== stageY(column, row)
            ) return false;
            reference = corner;
        }

        // 色ごとのスタンプの重ね方 (元のスクリプトは純色 + 灰色の2枚)
        const palette = [];
        const black = {h: 0, s: 0, v: 0};
        for (const color of [...spans.colors, black]) {
            const key = `${color.h + offset},${color.s},${color.v}`;
            let layers = layerCache.get(key);
            if (!layers) {
                const result = sample(width, height, color);
                if (result === null) return false;
                layers = result.layers.map(({effects, uniforms}) => ({effects, uniforms}));
                if (layers.length > 2) return false;
                if (layerCache.size > 20000) layerCache.clear();
                // 大きさが0に丸められてスタンプされない場合は、解像度が変われば結果も変わるので覚えない
                if (layers.length > 0) layerCache.set(key, layers);
            }
            palette.push(layers);
        }
        if (reference.layers.length === 0) return true;

        const columns = buffers.columns;
        const rows = buffers.rows;
        for (let i = 0; i < width + 2; i++) {
            columns[i * 2] = ((cellX(i) + cameraX) * cos) * factor;
            columns[(i * 2) + 1] = ((cellX(i) + cameraX) * sin) * factor;
        }
        for (let i = 0; i < height + 2; i++) {
            rows[i * 2] = -((cellY(i) + cameraY) * sin) * factor;
            rows[(i * 2) + 1] = ((cellY(i) + cameraY) * cos) * factor;
        }

        // 空文字になった最右列は "n" ではないので、初期値の黒で描かれる
        const runs = buffers.runs((spans.segments + height) * 4);
        const runCount = spans.writeRuns(runs, spans.colors.length);

        const drawn = renderer.penStampGrid(runtime.ext_pen._getPenLayerID(), {
            width, height, runs, runCount, palette, columns, rows,
            stamp: reference.layers[0]
        });
        if (drawn) runtime.requestRedraw();
        return drawn;
    }
};

present.bind = present.bind.bind(present);

module.exports = [setup, rotate, shift, resize, draw, present];
