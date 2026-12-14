/**
 * @fileoverview 3次ベジェ曲線と、円弧の斜線塗りのカーネル。
 *
 * どちらも元のスクリプトは、途中の値をすべてScratchのリストに出し入れし、文字列との比較を挟みながら計算する。
 * 式の順序を変えずに普通の数値変数で計算すると、結果は同じまま数十倍速くなる。
 */

/** Scratchの数値キャスト (NaNは0) */
const num = value => {
    const n = +value;
    return n === n ? n : 0;
};

const isFiniteNumber = value => value - value === 0;

const setList = (variable, value) => {
    variable.value = value;
    variable._monitorUpToDate = false;
};

// 制御点の文字列は毎回同じなので、数値に直したものを覚えておく
const CURVE_CACHE_LIMIT = 1000;
const curveCache = new Map();

/**
 * @param {string} text "x,y,x,y,..." 形式の制御点
 * @returns {?Float64Array} 数値列。6n + 2 個の有限な数でなければ null
 */
const parseCurve = text => {
    let points = curveCache.get(text);
    if (typeof points === 'undefined') {
        points = Float64Array.from(text.split(','), num);
        if (points.length < 8 || (points.length - 2) % 6 !== 0 || !points.every(isFiniteNumber)) points = null;
        if (curveCache.size >= CURVE_CACHE_LIMIT) curveCache.clear();
        curveCache.set(text, points);
    }
    return points;
};

/** evaluateCurve の結果 */
const curve = {x: 0, y: 0, angle: 0};

/**
 * 曲線上の位置と向きを求めて curve に入れる。
 * @param {Float64Array} p 制御点
 * @param {number} start 開始時刻
 * @param {number} end 終了時刻
 * @param {number} time 時刻 (範囲内)
 * @param {number} flipX 1なら左右反転
 * @param {number} flipY 1なら上下反転
 * @returns {boolean} 有限な値になったか
 */
const evaluateCurve = (p, start, end, time, flipX, flipY) => {
    const segments = ((p.length / 2) - 1) / 3;
    const step = (end - start) / segments;
    let i = 0;
    let index = 0;
    while (index < segments - 1 && time > start + ((1 + index) * step)) {
        i += 6;
        index++;
    }
    const u = (time - (start + (index * step))) / step;
    const signX = (flipX * -2) + 1;
    const signY = (flipY * -2) + 1;

    const cubicX = p[i + 6] + ((3 * (p[i + 2] - p[i + 4])) - p[i]);
    const cubicY = p[i + 7] + ((3 * (p[i + 3] - p[i + 5])) - p[i + 1]);
    const squareX = p[i] + ((-2 * p[i + 2]) + p[i + 4]);
    const squareY = p[i + 1] + ((-2 * p[i + 3]) + p[i + 5]);
    const linearX = p[i] - p[i + 2];
    const linearY = p[i + 1] - p[i + 3];

    const x = signX * ((((cubicX * u) * u) * u) + ((((3 * squareX) * u) * u) + (((-3 * linearX) * u) + p[i])));
    const y = signY * ((((cubicY * u) * u) * u) + ((((3 * squareY) * u) * u) + (((-3 * linearY) * u) + p[i + 1])));
    let dx = (((3 * cubicX) * u) * u) + (((6 * squareX) * u) + (-3 * linearX));
    let dy = (((3 * cubicY) * u) * u) + (((6 * squareY) * u) + (-3 * linearY));
    if (dx === 0 && dy === 0) {
        dx = ((6 * cubicX) * u) + (6 * squareX);
        dy = ((6 * cubicY) * u) + (6 * squareY);
        if (dx === 0 && dy === 0) {
            dx = 6 * cubicX;
            dy = 6 * cubicY;
        }
    }
    // 元のスクリプトは最後の区間とそれ以外で係数が違う (-2 と -22)
    const signTurn = index < segments - 1 ? (flipX * -22) + 1 : signX;
    curve.x = x;
    curve.y = y;
    curve.angle = ((Math.atan(num((signY * dy) / (signX * dx))) * 180) / Math.PI) +
        (180 * (signTurn * dx < 0 ? 1 : 0));
    return isFiniteNumber(x + y + dx + dy);
};

/**
 * 時刻から、曲線上の位置と向きを求めてリストに [x, y, 向き] を入れる
 */
const curvePosition = {
    hash: '0a851a60469fc4113623d96f0ed9',
    bind ({lists}) {
        const [output] = lists;
        return (start, end, data, time, flipX, flipY) => {
            if (
                typeof start !== 'number' || typeof end !== 'number' || typeof time !== 'number' ||
                !isFiniteNumber(start) || !isFiniteNumber(end) || !isFiniteNumber(time) || start === end
            ) return false;
            if (time < start || time > end) return true;
            const points = parseCurve(`${data}`);
            if (points === null || !evaluateCurve(points, start, end, time, num(flipX), num(flipY))) return false;
            setList(output, [curve.x, curve.y, curve.angle]);
            return true;
        };
    }
};

const CURVE_STEPS = 10001;
let curveTimes = null;

/**
 * 曲線を1万等分してたどり、両端から線の太さの半分だけ離れる時刻を探す
 */
const curveEnds = {
    hash: '0bf44d51b2cb091f74490e8d59a4',
    bind ({lists}) {
        const [output, position] = lists;
        return (data, thickness) => {
            const points = parseCurve(`${data}`);
            const radius = num(thickness) / 2;
            if (points === null || !isFiniteNumber(radius)) return false;

            if (curveTimes === null) {
                // 元と同じく足し算を繰り返す。誤差も同じように積もる
                curveTimes = new Float64Array(CURVE_STEPS + 1);
                for (let i = 0; i < CURVE_STEPS; i++) curveTimes[i + 1] = curveTimes[i] + 0.0001;
            }

            const startX = points[0];
            const startY = points[1];
            const endX = points[points.length - 2];
            const endY = points[points.length - 1];
            const found = [];
            for (let i = 0; i < CURVE_STEPS; i++) {
                // 範囲外の時刻では位置は変わらない
                if (curveTimes[i] <= 1 && !evaluateCurve(points, 0, 1, curveTimes[i], 0, 0)) return false;
                if (found.length === 0) {
                    const dx = curve.x - startX;
                    const dy = curve.y - startY;
                    if (Math.sqrt((dx * dx) + (dy * dy)) > radius) found.push(curveTimes[i + 1]);
                }
                if (found.length === 1) {
                    const dx = curve.x - endX;
                    const dy = curve.y - endY;
                    if (Math.sqrt((dx * dx) + (dy * dy)) < radius) found.push(curveTimes[i + 1]);
                }
            }
            if (found.length < 2) found.push(curveTimes[CURVE_STEPS]);
            setList(position, [curve.x, curve.y, curve.angle]);
            setList(output, [(points.length - 2) / 6, ...found]);
            return true;
        };
    }
};

const mod = (n, modulus) => {
    let result = n % modulus;
    if (result / modulus < 0) result += modulus;
    return result;
};

const tangent = angle => {
    angle = angle % 360;
    switch (angle) {
    case -270: case 90: return Infinity;
    case -90: case 270: return -Infinity;
    }
    return Math.round(Math.tan((Math.PI * angle) / 180) * 1e10) / 1e10;
};

/** 線分の端点 [x1, y1, x2, y2, (x3, y3, x4, y4)] と、その要素数 */
const line = new Float64Array(8);
let lineLength = 0;

/** ここでは扱わない特殊な配置 */
const UNUSUAL = -1;

const pushPoint = (x, y) => {
    line[lineLength++] = x;
    line[lineLength++] = y;
};

/** 線分の2端点を結果にする */
const setLine = (x1, y1, x2, y2) => {
    line[0] = x1;
    line[1] = y1;
    line[2] = x2;
    line[3] = y2;
    lineLength = 4;
};

/**
 * 線分のうち、原点中心の円の内側 (inside) または外側だけを残す。
 * @returns {boolean} 扱えたか
 */
const clipCircle = (x1, y1, x2, y2, r, inside) => {
    lineLength = 0;
    if (x1 === x2) return false;
    const a = (y2 - y1) / (x2 - x1);
    const b = y1 - (a * x1);
    const A = (a * a) + 1;
    const B = 2 * (a * b);
    const C = (b * b) - (r * r);
    let ix1 = NaN;
    let iy1 = NaN;
    let ix2 = NaN;
    let iy2 = NaN;
    if (!(4 * (A * C) > B * B)) {
        const root = Math.sqrt((B * B) - (4 * (A * C)));
        ix1 = ((0 - B) + root) / (A * 2);
        ix2 = ((0 - B) - root) / (A * 2);
        iy1 = (a * ix1) + b;
        iy2 = (a * ix2) + b;
        const low = x1 > x2 ? x2 : x1;
        const high = x1 > x2 ? x1 : x2;
        const limit = r * r;
        const d1 = (ix1 * ix1) + (iy1 * iy1);
        const d2 = (ix2 * ix2) + (iy2 * iy2);
        if (!(high > ix1 && ix1 > low && d1 > limit + -0.5 && limit + 0.5 > d1)) ix1 = iy1 = NaN;
        if (!(high > ix2 && ix2 > low && d2 > limit + -0.5 && limit + 0.5 > d2)) ix2 = iy2 = NaN;
    }
    const distance1 = Math.sqrt((x1 * x1) + (y1 * y1));
    const distance2 = Math.sqrt((x2 * x2) + (y2 * y2));
    const missing1 = ix1 !== ix1;
    if (inside) {
        if (!(distance2 > r)) pushPoint(x2, y2);
        if (!missing1) pushPoint(ix1, iy1);
        if (!(distance1 > r)) pushPoint(x1, y1);
        if (ix2 === ix2) pushPoint(ix2, iy2);
    } else if (distance2 > r) {
        if (distance1 > r) {
            if (missing1) {
                setLine(x1, y1, x2, y2);
            } else if (Math.abs(x1 - ix1) > Math.abs(num(x1 - ix2))) {
                // 第2交点がないときは、元のスクリプトでは "NaN" が0として計算される
                setLine(x1, y1, ix2, iy2);
                pushPoint(x2, y2);
                pushPoint(ix1, iy1);
            } else {
                setLine(x1, y1, ix1, iy1);
                pushPoint(x2, y2);
                pushPoint(ix2, iy2);
            }
        } else if (missing1) {
            setLine(x2, y2, ix2, iy2);
        } else {
            setLine(x2, y2, ix1, iy1);
        }
    } else if (distance1 > r) {
        if (missing1) setLine(x1, y1, ix2, iy2);
        else setLine(x1, y1, ix1, iy1);
    }
    return true;
};

/** clipHalfPlane が元のスクリプトの変数とリストに残すはずの値 */
const trace = {a: 0, b: 0, x: 0, y: 0, saved: [0, 0], hasBlanks: false};

/**
 * 線分を、(x3, y3) と (x4, y4) を通る直線の片側だけにする。
 * @param {number} x1 始点
 * @param {number} y1 始点
 * @param {number} x2 終点
 * @param {number} y2 終点
 * @param {number} x3 直線上の点
 * @param {number} y3 直線上の点
 * @param {number} x4 直線上の点。x3 とは異なる
 * @param {number} y4 直線上の点
 * @param {boolean} flat 直線が水平とみなされるか
 * @param {boolean} greater 残す側
 * @returns {boolean} 扱えたか
 */
const clipHalfPlane = (x1, y1, x2, y2, x3, y3, x4, y4, flat, greater) => {
    lineLength = 0;
    if (x1 === x2 || x3 === x4) return false;
    const a1 = (y2 - y1) / (x2 - x1);
    const b1 = y1 - (a1 * x1);
    const a2 = (y4 - y3) / (x4 - x3);
    const b2 = y3 - (a2 * x3);
    if (!isFiniteNumber(a1 + b1 + a2 + b2)) return false;
    const c1 = 0 - b1;
    const c2 = 0 - b2;
    let ix = ((c1 * -1) - (c2 * -1)) / ((a1 * -1) - (a2 * -1));
    let iy = ((a1 * c2) - (a2 * c1)) / ((a1 * -1) - (a2 * -1));
    if (!(x1 > x2 ? (x1 > ix && ix > x2) : (x2 > ix && ix > x1))) ix = iy = NaN;
    trace.a = a2;
    trace.b = b2;
    trace.x = ix;
    trace.y = iy;
    trace.saved[0] = a1;
    trace.saved[1] = b1;
    trace.hasBlanks = false;

    if (ix !== ix) {
        let outside;
        if (flat) {
            outside = greater ? y3 > y1 : y1 > y3;
        } else {
            const y = (a2 * x1) + b2;
            outside = (a2 > 0) === greater ? y1 > y : y > y1;
        }
        if (!outside) setLine(x2, y2, x1, y1);
        return true;
    }
    if (flat) {
        if (greater) {
            if (y1 > y2) {
                if (!(y3 > y1)) setLine(ix, iy, x1, y1);
            } else if (!(y3 > y2)) {
                setLine(ix, iy, x2, y2);
            }
        } else if (y1 > y2) {
            if (!(y2 > y3)) setLine(ix, iy, x2, y2);
        } else if (!(y1 > y3)) {
            setLine(ix, iy, x1, y1);
        }
        return true;
    }
    const steeper = a2 > 0 ? a2 > a1 : a2 < a1;
    const ordered = greater ? x1 > x2 : x1 < x2;
    if (steeper === ordered) setLine(ix, iy, x1, y1);
    else setLine(ix, iy, x2, y2);
    return true;
};

/**
 * clipHalfPlane と同じ。縦の直線も扱う。
 * @returns {boolean} 扱えたか
 */
const clipByLine = (x1, y1, x2, y2, x3, y3, x4, y4, greater) => {
    if (x3 !== x4) return clipHalfPlane(x1, y1, x2, y2, x3, y3, x4, y4, y3 === y4, greater);
    // 縦線はxとyを入れ替えて計算する。元のスクリプトは、線が残った場合に結果を入れ替え直さない
    if (!clipHalfPlane(y1, x1, y2, x2, y3, x3, y4, x4, true, greater)) return false;
    trace.hasBlanks = lineLength === 0;
    return true;
};

const hasMissing = () => {
    for (let i = 0; i < lineLength; i++) if (line[i] !== line[i]) return true;
    return false;
};

/** 角度から、通る直線を作る。元のスクリプトは90度と270度だけ縦線にする */
const makeClipper = (angle, greater) => {
    const isSlanted = mod(num((angle / 2) + 45), 90) === 0 ? 0 : 1;
    return {
        x: Number(isSlanted),
        y: 1 + num(num(num(tangent(angle)) - 1) * isSlanted),
        blank: false,
        greater
    };
};

// 元のスクリプトは水平線の終点のyを空欄にしている。数値としては0だが、0とは等しくないと判定される
const horizontal = greater => ({x: 1, y: 0, blank: true, greater});

/**
 * 円弧を斜線で塗る
 */
const hatchedArc = {
    hash: '0ba106e6662d3d0c5030661dca67',
    bind ({lists, variables, procedures}) {
        const [result] = lists;
        const [counter] = variables;
        const [, circleProcedure, lineProcedure, drawProcedure] = procedures;

        const get = index => {
            const item = result.value[index - 1];
            return typeof item === 'undefined' ? '' : item;
        };
        const usable = () => result.value.length > 1 && !result.value.some(i => `${i}`.toLowerCase() === 'nan');

        // 1本分を元のブロックで計算する。リストと変数も元と同じ状態になる
        const originalStep = (n, extent, inner, outer, isWide, clippers) => {
            let usedLine = false;
            if (isWide) {
                circleProcedure(n, extent, n - (2 * extent), 0 - extent, outer, '>');
            } else {
                circleProcedure(n, 180, n - 360, -180, outer, '>');
                for (const clipper of clippers) {
                    if (clipper === null || !usable()) continue;
                    lineProcedure(
                        get(1), get(2), get(3), get(4), 0, 0,
                        clipper.x, clipper.blank ? '' : clipper.y, clipper.greater ? '>' : '<'
                    );
                    usedLine = true;
                }
            }
            if (usable()) circleProcedure(get(1), get(2), get(3), get(4), inner, '<');
            return usedLine;
        };

        // 同じことを数値だけで計算する。戻り値は線を使ったか、扱えなければ UNUSUAL
        const fastStep = (n, extent, inner, outer, isWide, clippers) => {
            let usedLine = 0;
            if (isWide) {
                if (!clipCircle(n, extent, n - (2 * extent), 0 - extent, outer, true)) return UNUSUAL;
            } else {
                if (!clipCircle(n, 180, n - 360, -180, outer, true)) return UNUSUAL;
                if (lineLength !== 0 && lineLength !== 4) return UNUSUAL;
                for (const clipper of clippers) {
                    if (clipper === null || lineLength < 2) continue;
                    usedLine = 1;
                    const [x1, y1, x2, y2] = line;
                    if (clipper.x === 0) {
                        // 縦線はxとyを入れ替えて計算する。元のスクリプトは結果を入れ替え直さない
                        if (y1 === y2 || clipper.blank) return UNUSUAL;
                        if (!clipHalfPlane(y1, x1, y2, x2, 0, 0, clipper.y, 0, true, clipper.greater)) return UNUSUAL;
                    } else if (!clipHalfPlane(
                        x1, y1, x2, y2, 0, 0, clipper.x, clipper.y, !clipper.blank && clipper.y === 0, clipper.greater
                    )) return UNUSUAL;
                }
            }
            if (lineLength !== 0 && lineLength !== 4) return UNUSUAL;
            if (lineLength === 4 && !clipCircle(line[0], line[1], line[2], line[3], inner, false)) return UNUSUAL;
            return usedLine;
        };

        return (centerX, centerY, inner, outer, from, sweep, thickness, gap) => {
            // 中心は足し引きにしか使われないので、空欄は0と同じ
            const x = num(centerX);
            const y = num(centerY);
            if (
                typeof inner !== 'number' ||
                typeof outer !== 'number' || typeof from !== 'number' || typeof sweep !== 'number' ||
                typeof thickness !== 'number' || typeof gap !== 'number' ||
                !isFiniteNumber(x + y + inner + outer + from + sweep + thickness + gap)
            ) return false;
            if (sweep === 0) return true;
            // 角度を分割する再帰は元のブロックに任せる。再帰先はまたここに来る
            if (from < 0 || from >= 360 || (sweep < 360 && sweep > 180)) return false;

            const period = thickness + gap;
            const extent = Math.ceil(num(outer / period)) * period;
            if (!isFiniteNumber(extent) || extent > 1e5 || thickness > 1e5) return false;

            const isWide = sweep > 180;
            const clippers = [null, null];
            if (!isWide) {
                const to = from + sweep;
                if (from > 0 && from < 180) clippers[0] = makeClipper(from, false);
                else if (from === 0) clippers[0] = horizontal(true);
                else if (from === 180) clippers[0] = horizontal(false);
                else clippers[0] = makeClipper(from, true);

                if (sweep !== 180) {
                    if (to > 0 && to < 180) clippers[1] = makeClipper(to, true);
                    else if (to === 0) clippers[1] = horizontal(false);
                    else if (to === 180) clippers[1] = horizontal(true);
                    else if (to > 180 && to < 360) clippers[1] = makeClipper(to, false);
                    else if (to === 360) clippers[1] = horizontal(false);
                    else if (to > 360 && to < 540) clippers[1] = makeClipper(to, true);
                }
            }

            let n = num(mod(num(y - x), 20)) - (extent + 0.01);
            // 元のスクリプトの作業用リストと変数には最後に使ったときの内容が残る。最後に各ブロックを使った回を覚えておく
            let lastLine = NaN;
            let last = NaN;
            for (let i = extent; i >= 0.5; i--) {
                for (let j = thickness; j >= 0.5; j--) {
                    const usedLine = fastStep(n, extent, inner, outer, isWide, clippers);
                    if (usedLine === UNUSUAL) {
                        if (originalStep(n, extent, inner, outer, isWide, clippers)) lastLine = n;
                        if (usable()) {
                            for (let k = 1; k < (result.value.length > 4 ? 8 : 4); k += 4) {
                                drawProcedure(
                                    num(get(k)) + x, num(get(k + 1)) + y,
                                    num(get(k + 2)) + x, num(get(k + 3)) + y,
                                    '', '', '', ''
                                );
                            }
                        }
                    } else {
                        if (usedLine === 1) lastLine = n;
                        if (lineLength > 1 && !hasMissing()) {
                            const count = lineLength;
                            const [x1, y1, x2, y2, x3, y3, x4, y4] = line;
                            drawProcedure(x1 + x, y1 + y, x2 + x, y2 + y, '', '', '', '');
                            if (count > 4) drawProcedure(x3 + x, y3 + y, x4 + x, y4 + y, '', '', '', '');
                        }
                    }
                    last = n;
                    n += 1;
                }
                n += gap;
            }
            if (lastLine === lastLine && lastLine !== last) {
                originalStep(lastLine, extent, inner, outer, isWide, clippers);
            }
            if (last === last) originalStep(last, extent, inner, outer, isWide, clippers);
            counter.value = n;
            return true;
        };
    }
};

/** 毎回新しい配列を作らずに、リストの中身を数値の列で置き換える */
const fillList = (variable, values, length) => {
    const list = variable.value;
    if (list.length !== length) list.length = 0;
    for (let i = 0; i < length; i++) list[i] = values[i];
    variable._monitorUpToDate = false;
};

const cosine = angle => Math.round(Math.cos((Math.PI * angle) / 180) * 1e10) / 1e10;
const sine = angle => Math.round(Math.sin((Math.PI * angle) / 180) * 1e10) / 1e10;

/**
 * 線分を、回転した長方形の内側だけにする
 * @param {object} context 変数など
 * @returns {function} カーネル本体
 */
const bindRectangleClip = ({lists, variables}) => {
    const [result, corners, saved] = lists;
    const [slope, intercept, intersectionX, intersectionY] = variables;
    const orMissing = value => (value === value ? value : 'NaN');
    const rectangle = new Float64Array(8);
    // 1枚の模様の中では同じ長方形が続くので、前回と同じなら四隅を計算し直さない
    let last = [NaN, NaN, NaN, NaN, NaN];
    let d = 0;

    return (x1, y1, x2, y2, x, y, width, height, direction) => {
        if (
            typeof x1 !== 'number' || typeof y1 !== 'number' || typeof x2 !== 'number' || typeof y2 !== 'number' ||
            typeof x !== 'number' || typeof y !== 'number' || typeof width !== 'number' ||
            typeof height !== 'number' || typeof direction !== 'number' ||
            !isFiniteNumber(x1 + y1 + x2 + y2 + x + y + width + height + direction)
        ) return false;
        if (width === 0 || height === 0) {
            setList(result, []);
            return true;
        }
        const r = rectangle;
        if (
            last[0] !== x || last[1] !== y || last[2] !== width || last[3] !== height || last[4] !== direction
        ) {
            let w = width;
            let h = height;
            d = direction;
            if (d >= 90 || d < 0) {
                if (mod(Math.floor(d / 90), 2) !== 0) {
                    w = height;
                    h = width;
                }
                d = mod(d, 90);
            }
            last = [x, y, width, height, d >= 0 && d < 90 ? direction : NaN];
            const cos = cosine(d);
            const sin = sine(d);
            r[0] = x + ((w * cos) - (h * sin));
            r[1] = y + ((w * sin) + (h * cos));
            r[2] = x + (((0 - w) * cos) - (h * sin));
            r[3] = y + (((0 - w) * sin) + (h * cos));
            r[4] = x + (((0 - w) * cos) - ((0 - h) * sin));
            r[5] = y + (((0 - w) * sin) + ((0 - h) * cos));
            r[6] = x + ((w * cos) - ((0 - h) * sin));
            r[7] = y + ((w * sin) + ((0 - h) * cos));
        }
        if (!(d >= 0 && d < 90)) return false;

        line[0] = x1;
        line[1] = y1;
        line[2] = x2;
        line[3] = y2;
        for (let i = 0; i < 4; i++) {
            const greater = i === 0 ? d > 0 : i === 1 ? true : i === 2 ? !(d > 0) : false;
            const from = i * 2;
            const to = (from + 2) & 7;
            if (!clipByLine(
                line[0], line[1], line[2], line[3], r[from], r[from + 1], r[to], r[to + 1], greater
            )) return false;
            if (lineLength === 0) break;
        }

        fillList(corners, rectangle, 8);
        fillList(result, line, lineLength);
        if (trace.hasBlanks) setList(saved, [trace.saved[0], trace.saved[1], '', '']);
        else fillList(saved, trace.saved, 2);
        slope.value = trace.a;
        intercept.value = trace.b;
        intersectionX.value = orMissing(trace.x);
        intersectionY.value = orMissing(trace.y);
        return true;
    };
};

const rectangleClips = ['096918cbb7c0ac19e806fbb6fbc4', '1fa854c88daace0ac7669f57ca87'].map(hash => ({
    hash,
    bind: bindRectangleClip
}));

/** Scratchの「=」で等しい値か。数値の表記揺れは考えない */
const isSame = (a, b) => a === b || `${a}`.toLowerCase() === `${b}`.toLowerCase();

/**
 * 線分を直線の片側だけにする定義のうち、止まらなくなる場合だけを引き受ける。
 *
 * 線分が1点に縮んでいて直線が斜めのとき、元の定義はxとyを入れ替えて自分を呼び続ける。素のTurboWarpでは
 * スタックがあふれてスクリプトごと落ちるので、合わせるべき「正しい結果」がない。長さ0の線なので、何も残らないことにする。
 */
const degenerateLineClips = ['11886232c6841e0af57e1e69f0bd', '1ec2aebb1268d113ca7f869184dc'].map(hash => ({
    hash,
    bind: ({lists}) => {
        const [saved, result] = lists;
        return (x1, y1, x2, y2, x3, y3, x4, y4) => {
            if (!isSame(x1, x2) || !isSame(y1, y2) || isSame(x3, x4) || isSame(y3, y4)) return false;
            setList(saved, []);
            setList(result, []);
            return true;
        };
    }
}));

/**
 * 伸びてから消えていく曲線を描く定義のうち、止まらなくなる場合だけを引き受ける。
 *
 * 種類4は、描き始めの位置から太さの半分だけ離れる時刻を、少しずつ進めて探す。曲線が消える直前で残りがそれより
 * 短いと、終点で位置が変わらなくなって永久に見つからず、素のTurboWarpは固まる。次の瞬間には消える曲線なので、描かずに終える。
 */
const endlessCurve = {
    hash: '101c7b5c19ffab13162cfdac536a',
    bind: ({lists}) => {
        const [known] = lists;
        return (from, to, data, time, length, thickness, type) => {
            if (num(type) !== 4) return false;
            const points = parseCurve(`${data}`);
            const index = known.value.indexOf(data);
            if (points === null || index === -1) return false;

            const now = num(num(num(time) - num(from)) / num(num(to) - num(from)));
            const start = now - num(length);
            const step = num(0.015 / num(thickness)) / num(known.value[index + 1]);
            if (!(now >= 0 && start > 0 && start <= 1 && step > 0 && isFiniteNumber(step))) return false;
            if (now > 1) {
                const end = num(known.value[index + 3]);
                let position = 1;
                while (!(position < start || position < end)) position -= step;
                // もう消えているので、元の定義は何も描かずに終わる
                if (position < start) return false;
            }

            if (!evaluateCurve(points, 0, 1, start, 0, 0)) return false;
            const {x, y} = curve;
            const distance = num(thickness) / 2;
            for (let position = start; position <= 1; position += step) {
                if (!evaluateCurve(points, 0, 1, position, 0, 0)) return false;
                const dx = curve.x - x;
                const dy = curve.y - y;
                if (Math.sqrt((dx * dx) + (dy * dy)) > distance) return false;
            }
            return true;
        };
    }
};

const arcTangent = value => (Math.atan(value) * 180) / Math.PI;

/** これだけ繰り返しても終わらなければ、終わらないとみなす。素のTurboWarpのスタックは数千回であふれる */
const FLIP_LIMIT = 20000;

/**
 * 線を描く定義の、再帰の部分。
 *
 * 長さが太さより短い線は、縦横を入れ替えて自分を呼び直すことで描かれる。両者がほとんど等しいと、丸め誤差のせいで
 * 何度入れ替えても「長さが太さより短い」ままになり、数千回続くか、永久に終わらない。素のTurboWarpはスタックがあふれて落ちる。
 * ここでは同じ計算をループで進め、入れ替えの済んだ引数で元の定義を1回だけ呼ぶ。
 * 終わらないときは、入れ替えても見た目の変わらない正方形なので、太さを長さに合わせて描く。
 */
const flippedLines = [
    {hash: '0b0f692d9995db05115d908604ca', widthIndex: 4},
    {hash: '0fae6223ebadce15e23bb44e7128', widthIndex: 5}
].map(({hash, widthIndex}) => ({
    hash,
    bind: ({procedures}) => (...args) => {
        let [x1, y1, x2, y2] = args;
        let width = args[widthIndex];
        if (
            typeof x1 !== 'number' || typeof y1 !== 'number' || typeof x2 !== 'number' ||
            typeof y2 !== 'number' || typeof width !== 'number' || !isFiniteNumber(x1 + y1 + x2 + y2 + width)
        ) return false;

        let flips = 0;
        for (;;) {
            const length = Math.sqrt(((x2 - x1) * (x2 - x1)) + ((y2 - y1) * (y2 - y1)));
            // 長さ0の線の扱いは定義によって違うので元に任せる
            if (length === 0) return false;
            if (!(length < width)) break;
            if (++flips > FLIP_LIMIT) {
                width = length;
                break;
            }
            const angle = arcTangent(num((x2 - x1) / (y2 - y1))) + (180 * (y2 < y1 ? 0 : 1)) + 90;
            const x = (x1 + x2) / 2;
            const y = (y1 + y2) / 2;
            const offsetX = sine(angle) * (width / 2);
            const offsetY = cosine(angle) * (width / 2);
            x1 = x - offsetX;
            y1 = y - offsetY;
            x2 = x + offsetX;
            y2 = y + offsetY;
            width = length;
        }
        if (flips === 0) return false;

        const flipped = args.slice();
        flipped[0] = x1;
        flipped[1] = y1;
        flipped[2] = x2;
        flipped[3] = y2;
        flipped[widthIndex] = width;
        procedures[0](...flipped);
        return true;
    }
}));

module.exports = [
    curvePosition, curveEnds, hatchedArc, ...rectangleClips, ...degenerateLineClips, endlessCurve, ...flippedLines
];
