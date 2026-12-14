/**
 * @fileoverview コンパイル済みカスタムブロックを、同じ結果を返す専用実装 (カーネル) に差し替える。
 *
 * 判定材料は正規化したブロック構造だけで、プロジェクトIDや名前は見ない (canonical.js)。
 * カーネルは処理できなければ何も変更せずに false を返し、その場合は元のコードがそのまま動く。
 */

const canonicalize = require('./canonical');

const registry = new Map();
for (const kernel of [...require('./string-zbuffer'), ...require('./curves')]) {
    registry.set(kernel.hash, kernel);
}

const settings = {
    /** false にすると本家と同じコードだけで動く。検証用。 */
    enabled: true,
    /** カーネルで処理できた回数と、元のコードに任せた回数。検証用。 */
    accepted: 0,
    declined: 0
};

const WARM_UP_STEPS = 16;
const warmedUp = new Set();

/**
 * ブラウザの手が空いたときに、カーネルの準備を少しずつ進める
 * @param {object} kernel カーネル
 */
const scheduleWarmUp = kernel => {
    if (!kernel.createWarmUp || warmedUp.has(kernel) || typeof requestIdleCallback !== 'function') return;
    warmedUp.add(kernel);
    let step = null;
    let remaining = WARM_UP_STEPS;
    const next = () => {
        if (step === null) step = kernel.createWarmUp();
        step();
        if (--remaining > 0) requestIdleCallback(next);
    };
    requestIdleCallback(next);
};

const findVariable = (thread, {id}) => {
    const target = thread.target;
    if (Object.prototype.hasOwnProperty.call(target.variables, id)) return target.variables[id];
    const stage = target.runtime.getTargetForStage();
    if (stage && Object.prototype.hasOwnProperty.call(stage.variables, id)) return stage.variables[id];
    return null;
};

/** yield* に渡すと、中断せずにすぐ '' を返すイテレーター */
const finished = {
    next: () => ({done: true, value: ''}),
    [Symbol.iterator]: () => finished
};

/**
 * 中断できる形 (ジェネレーター) の定義を、最後まで一気に実行する普通の関数にする
 * @param {function} procedure コンパイル済みの定義。カーネル付きのものも含む
 * @returns {function} カーネルの中から呼べる関数
 */
const runToEnd = procedure => (...args) => {
    const result = procedure(...args);
    if (result !== null && typeof result === 'object') {
        while (!result.next().done);
    }
};

/**
 * @param {import('../../engine/blocks')} blocks ブロックコンテナ
 * @param {import('../intermediate').IntermediateScript} script コンパイル対象
 * @param {function} factory 通常のコンパイル結果 (thread => function)
 * @returns {function} カーネル付きのファクトリ。対象外なら factory そのもの
 */
const applyKernel = (blocks, script, factory) => {
    if (!script.isProcedure || !script.isWarp) return factory;

    const match = canonicalize(blocks, script.procedureCode);
    const kernel = match && registry.get(match.hash);
    if (!kernel) return factory;
    if (settings.enabled) scheduleWarmUp(kernel);

    // エディターを一度でも開くとワープタイマーが有効になり、ループのある定義はすべて、500ms以上かかったときに
    // 中断できるジェネレーターになる。カーネルは一瞬で終わるので中断しない。元のコードに任せるときは、
    // そのジェネレーターをそのまま返して呼び出し元の yield* に渡す。
    const yields = script.yields;
    const done = yields ? finished : '';

    return thread => {
        const original = factory(thread);
        if (!settings.enabled) return original;

        const lists = match.lists.map(i => findVariable(thread, i));
        const variables = match.variables.map(i => findVariable(thread, i));
        if (lists.includes(null) || variables.includes(null)) return original;

        let run = null;
        // 可変長引数は遅いので、対象になる定義の引数の数 (最大14) だけ並べる
        return (a, b, c, d, e, f, g, h, i, j, k, l, m, n) => {
            if (run === null) {
                // thread.procedures が揃うのは全ファクトリの実行後なので、初回呼び出しまで遅らせる
                const procedures = match.procedures.map(code => thread.procedures[`W${code}`]);
                run = kernel.bind({
                    lists,
                    variables,
                    procedures: yields ? procedures.map(runToEnd) : procedures,
                    thread
                });
            }
            if (run(a, b, c, d, e, f, g, h, i, j, k, l, m, n)) {
                settings.accepted++;
                return done;
            }
            settings.declined++;
            return original(a, b, c, d, e, f, g, h, i, j, k, l, m, n);
        };
    };
};

module.exports = {
    applyKernel,
    settings
};
