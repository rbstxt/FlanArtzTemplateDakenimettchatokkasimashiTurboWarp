/**
 * @fileoverview カスタムブロックの「構造」を正規化する。
 *
 * プロジェクトID・スプライト名・変数名・リスト名・引数名・定義名には一切依存しない。
 * 変数とリストは出現順の番号 (V0, L0, ...) に、引数は位置 ($0, ...) に、呼び出し先は番号 (P0, ...) に置き換える。
 * 呼び出し先の定義も再帰的に含めるので、正規形が一致する = アルゴリズム全体が同一、と見なせる。
 */

const LITERAL_FIELDS = {
    math_number: 'NUM',
    math_positive_number: 'NUM',
    math_whole_number: 'NUM',
    math_integer: 'NUM',
    math_angle: 'NUM',
    colour_picker: 'COLOUR',
    text: 'TEXT'
};

const MAX_PROCEDURES = 64;

const parseJSON = value => (Array.isArray(value) ? value : JSON.parse(value));

class Canonicalizer {
    /**
     * @param {import('../../engine/blocks')} blocks ブロックコンテナ
     */
    constructor (blocks) {
        this.blocks = blocks;
        this.lists = [];
        this.variables = [];
        this.procedures = [];
        this.argumentNames = [];
        this.out = [];
    }

    _index (table, id, name) {
        let index = table.findIndex(i => i.id === id);
        if (index === -1) {
            index = table.length;
            table.push({id, name});
        }
        return index;
    }

    _procedure (proccode) {
        let index = this.procedures.indexOf(proccode);
        if (index === -1) {
            index = this.procedures.length;
            this.procedures.push(proccode);
        }
        return index;
    }

    _fields (block) {
        const result = [];
        for (const name of Object.keys(block.fields).sort()) {
            const field = block.fields[name];
            if (name === 'LIST') {
                result.push(`L${this._index(this.lists, field.id, field.value)}`);
            } else if (name === 'VARIABLE') {
                result.push(`V${this._index(this.variables, field.id, field.value)}`);
            } else {
                result.push(`${name}:${JSON.stringify(field.value)}`);
            }
        }
        return result;
    }

    _input (block, name) {
        const input = block.inputs[name];
        const id = input && input.block;
        if (!id) return '_';
        return this._expression(id);
    }

    _expression (id) {
        const block = this.blocks.getBlock(id);
        if (!block) throw new Error('missing block');
        const opcode = block.opcode;
        if (Object.prototype.hasOwnProperty.call(LITERAL_FIELDS, opcode)) {
            return JSON.stringify(String(block.fields[LITERAL_FIELDS[opcode]].value));
        }
        if (opcode === 'argument_reporter_string_number' || opcode === 'argument_reporter_boolean') {
            const index = this.argumentNames.lastIndexOf(block.fields.VALUE.value);
            if (index === -1) throw new Error('unknown argument');
            return `$${index}`;
        }
        if (block.mutation) throw new Error('unsupported reporter');
        const parts = this._fields(block);
        for (const name of Object.keys(block.inputs).sort()) {
            parts.push(this._input(block, name));
        }
        return `${opcode}(${parts.join(' ')})`;
    }

    _stack (id) {
        while (id) {
            const block = this.blocks.getBlock(id);
            if (block.opcode === 'procedures_call') {
                const args = parseJSON(block.mutation.argumentids).map(name => this._input(block, name));
                this.out.push(`P${this._procedure(block.mutation.proccode)}(${args.join(' ')})`);
            } else {
                const parts = this._fields(block);
                const branches = [];
                for (const name of Object.keys(block.inputs).sort()) {
                    if (name.startsWith('SUBSTACK')) {
                        branches.push(name);
                    } else {
                        parts.push(this._input(block, name));
                    }
                }
                this.out.push(`${block.opcode}(${parts.join(' ')})`);
                for (const name of branches) {
                    this.out.push(`${name}{`);
                    this._stack(block.inputs[name].block);
                    this.out.push('}');
                }
            }
            id = block.next;
        }
    }

    /**
     * @param {string} proccode 起点になる定義
     * @returns {{text: string, lists: Array, variables: Array, procedures: string[]}} 正規形と、番号から実体への対応表
     */
    run (proccode) {
        this._procedure(proccode);
        for (let i = 0; i < this.procedures.length; i++) {
            if (i > MAX_PROCEDURES) throw new Error('too many procedures');
            const definitionId = this.blocks.getProcedureDefinition(this.procedures[i]);
            const definition = definitionId && this.blocks.getBlock(definitionId);
            if (!definition) throw new Error('missing definition');
            const prototype = this.blocks.getBlock(definition.inputs.custom_block.block);
            this.argumentNames = parseJSON(prototype.mutation.argumentnames);
            this.out.push(`#${i}/${this.argumentNames.length}/${String(prototype.mutation.warp)}`);
            this._stack(definition.next);
        }
        return {
            text: this.out.join('\n'),
            lists: this.lists,
            variables: this.variables,
            procedures: this.procedures
        };
    }
}

/**
 * 106bitのハッシュ (cyrb53を種違いで2回)。暗号強度は不要で、偶然の衝突を避けられればよい。
 * @param {string} text 入力
 * @returns {string} 16進文字列
 */
const hash = text => {
    const one = seed => {
        let h1 = 0xdeadbeef ^ seed;
        let h2 = 0x41c6ce57 ^ seed;
        for (let i = 0; i < text.length; i++) {
            const c = text.charCodeAt(i);
            h1 = Math.imul(h1 ^ c, 2654435761);
            h2 = Math.imul(h2 ^ c, 1597334677);
        }
        h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
        h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
        return ((4294967296 * (2097151 & h2)) + (h1 >>> 0)).toString(16).padStart(14, '0');
    };
    return `${one(1)}${one(2)}`;
};

/**
 * @param {import('../../engine/blocks')} blocks ブロックコンテナ
 * @param {string} proccode 起点になる定義
 * @returns {?object} 正規形。正規化できない構造なら null
 */
const canonicalize = (blocks, proccode) => {
    try {
        const result = new Canonicalizer(blocks).run(proccode);
        result.hash = hash(result.text);
        return result;
    } catch (e) {
        return null;
    }
};

module.exports = canonicalize;
