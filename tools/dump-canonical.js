// 使い方: node tools/dump-canonical.js <project.sb3> [出力ディレクトリ]
// プロジェクト内の全カスタムブロックの正規形ハッシュと、番号→名前の対応を表示する（プロジェクトは実行しない）。
const fs = require('fs');
const path = require('path');
const VirtualMachine = require('../packages/scratch-vm');
const canonicalize = require('../packages/scratch-vm/src/compiler/kernels/canonical');

const [,, file, outDir] = process.argv;

const main = async () => {
    const vm = new VirtualMachine();
    await vm.loadProject(fs.readFileSync(file));
    for (const target of vm.runtime.targets) {
        for (const id of Object.keys(target.blocks._blocks)) {
            const block = target.blocks._blocks[id];
            if (block.opcode !== 'procedures_prototype') continue;
            const proccode = block.mutation.proccode;
            const result = canonicalize(target.blocks, proccode);
            if (!result) {
                console.log('(対象外)', proccode);
                continue;
            }
            console.log(result.hash, result.text.length, target.getName(), '|', proccode);
            if (outDir) {
                const names = [
                    ...result.lists.map((l, i) => `L${i} = ${l.name}`),
                    ...result.variables.map((l, i) => `V${i} = ${l.name}`),
                    ...result.procedures.map((l, i) => `P${i} = ${l}`)
                ].join('\n');
                fs.writeFileSync(path.join(outDir, `${result.hash}.txt`), `${names}\n\n${result.text}`);
            }
        }
    }
    process.exit(0);
};

main();
