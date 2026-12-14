// プロジェクトの定義を直接呼ぶための小さな土台。時刻と乱数を固定する。Node.js (描画なし) とブラウザの両方で使う。
const seededRandom = seed => () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/**
 * @param {object} engine 使う scratch-vm 一式
 * @param {object} options 設定
 * @returns {Promise<object>} 操作用のオブジェクト
 */
const open = async ({VirtualMachine, jsexecute, settings}, options) => {
    const {data, prepare, kernels, text, resolution, warpTimer = false, seed = 1} = options;
    let nextSeed = seed;
    const vm = new VirtualMachine();
    if (prepare) prepare(vm);
    // エディターを開いたときと同じ設定
    if (warpTimer) vm.setCompilerOptions({warpTimer});
    await vm.loadProject(data);
    const runtime = vm.runtime;
    const target = runtime.targets.find(i => i.getName().startsWith('Intro'));
    let now = 0;
    runtime.ioDevices.clock.projectTimer = () => now;

    // レンダラがないとフェンスが効かず、ステージ寸法の測定が Infinity になるので補う
    const setXY = target.setXY;
    if (!runtime.renderer) target.setXY = function (x, y, force) {
        if (x === Infinity && y === Infinity) return setXY.call(this, 240, 180, force);
        return setXY.call(this, x, y, force);
    };

    const stage = runtime.getTargetForStage();
    const byName = (owner, name) => Object.values(owner.variables).find(i => i.name === name);
    byName(stage, '[Delete this]Intro Text').value = text;
    byName(stage, '[Delete this]Resolution').value = resolution;
    byName(target, 'Text').value = text;

    if (settings) settings.enabled = kernels;
    const hat = Object.values(target.blocks._blocks).find(i =>
        i.opcode === 'event_whenbroadcastreceived' && i.topLevel);
    const thread = runtime._pushThread(hat.id, target);
    if (!thread.isCompiled) thread.tryToCompile();
    if (!thread.isCompiled) throw new Error('compile failed');
    const call = (proccode, ...args) => {
        // 生成コードが参照する「現在のスレッド」を設定する
        const current = Object.create(thread);
        current.compiledFunction = () => {};
        jsexecute(current);
        const result = thread.procedures[`W${proccode}`](...args);
        // 音のブロックなどを含む定義はジェネレータになる
        if (result && typeof result.next === 'function') {
            // ワープタイマーを使うとき、ここではタイマーが始まっていないので、ループ100回ごとに必ず中断する
            let limit = warpTimer ? 1e7 : 1000;
            while (!result.next().done) if (limit-- === 0) throw new Error(`${proccode} が終わらない`);
        }
        return result;
    };
    const realRandom = Math.random;
    const withRandom = fn => {
        Math.random = seededRandom(nextSeed++);
        try {
            return fn();
        } finally {
            Math.random = realRandom;
        }
    };
    withRandom(() => call('Start'));
    byName(target, '3D res').value = resolution;
    if (byName(target, '⏱ || TIMER').value !== 0 && byName(target, '⏱ || TIMER').value !== '0') throw new Error('Start が実行されていない');

    return {
        vm,
        runtime,
        target,
        thread,
        call,
        variable: name => byName(target, name),
        frame (time) {
            now = time;
            withRandom(() => call('^||Paint | All'));
        },
        state () {
            const result = {
                x: target.x,
                y: target.y,
                size: target.size,
                direction: target.direction,
                costume: target.currentCostume,
                effects: JSON.stringify(Object.values(target.effects).map(String))
            };
            for (const variable of Object.values(target.variables)) {
                result[`${variable.type || 'var'} ${variable.name} ${variable.id}`] = Array.isArray(variable.value) ?
                    variable.value.map(String) :
                    String(variable.value);
            }
            return result;
        }
    };
};

module.exports = {open, seededRandom};
