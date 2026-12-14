/**
 * @fileoverview 中身を必要になるまで作らないリスト。
 *
 * カーネルは計算結果を型付き配列などの「仮想表現」で持ち、Scratchリストには復元関数だけを登録する。
 * カーネル以外の誰か (普通のブロック、モニター、保存、クローン作成...) が value を読むと、その場で
 * 元のスクリプトが作ったはずの内容を復元する。したがって外から見たリストの中身は常に元と同じになる。
 */

const install = variable => {
    if (variable._lazyInstalled) return;
    const initial = variable.value;
    Object.defineProperties(variable, {
        _lazyInstalled: {value: true},
        _virtual: {value: null, writable: true},
        _materialize: {value: null, writable: true},
        _plain: {value: initial, writable: true},
        value: {
            configurable: true,
            enumerable: true,
            get () {
                if (this._materialize !== null) {
                    const materialize = this._materialize;
                    this._materialize = null;
                    this._virtual = null;
                    this._plain = materialize();
                }
                return this._plain;
            },
            set (value) {
                this._materialize = null;
                this._virtual = null;
                this._plain = value;
            }
        }
    });
};

/**
 * @param {import('../../engine/variable')} variable リスト変数
 * @param {object} virtual カーネル間で受け渡す仮想表現
 * @param {function(): Array} materialize 元と同じ内容のリストを作る関数
 */
const setLazy = (variable, virtual, materialize) => {
    install(variable);
    variable._plain = null;
    variable._virtual = virtual;
    variable._materialize = materialize;
    variable._monitorUpToDate = false;
};

/**
 * @param {import('../../engine/variable')} variable リスト変数
 * @returns {?object} 仮想表現。復元済み、または普通のリストなら null
 */
const getVirtual = variable => (variable._lazyInstalled === true ? variable._virtual : null);

module.exports = {
    setLazy,
    getVirtual
};
