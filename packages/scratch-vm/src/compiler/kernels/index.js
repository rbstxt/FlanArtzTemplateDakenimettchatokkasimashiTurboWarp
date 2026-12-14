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

const findVariable = (thread, {id}) => {
    const target = thread.target;
    if (Object.prototype.hasOwnProperty.call(target.variables, id)) return target.variables[id];
    const stage = target.runtime.getTargetForStage();
    if (stage && Object.prototype.hasOwnProperty.call(stage.variables, id)) return stage.variables[id];
    return null;
};

/**
 * @param {import('../../engine/blocks')} blocks ブロックコンテナ
 * @param {import('../intermediate').IntermediateScript} script コンパイル対象
 * @param {function} factory 通常のコンパイル結果 (thread => function)
 * @returns {function} カーネル付きのファクトリ。対象外なら factory そのもの
 */
const applyKernel = (blocks, script, factory) => {
    if (!script.isProcedure || !script.isWarp || script.yields) return factory;

    const match = canonicalize(blocks, script.procedureCode);
    const kernel = match && registry.get(match.hash);
    if (!kernel) return factory;

    return thread => {
        const original = factory(thread);
        if (!settings.enabled) return original;

        const lists = match.lists.map(i => findVariable(thread, i));
        const variables = match.variables.map(i => findVariable(thread, i));
        if (lists.includes(null) || variables.includes(null)) return original;

        let run = null;
        return (a, b, c, d, e, f, g, h, i, j) => {
            if (run === null) {
                // thread.procedures が揃うのは全ファクトリの実行後なので、初回呼び出しまで遅らせる
                run = kernel.bind({
                    lists,
                    variables,
                    procedures: match.procedures.map(i => thread.procedures[`W${i}`]),
                    thread
                });
            }
            if (run(a, b, c, d, e, f, g, h, i, j)) {
                settings.accepted++;
                return '';
            }
            settings.declined++;
            return original(a, b, c, d, e, f, g, h, i, j);
        };
    };
};

module.exports = {
    applyKernel,
    settings
};
