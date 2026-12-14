// Node.js で描画なしに動かすための入口
const fs = require('fs');
const VirtualMachine = require('../../packages/scratch-vm');
const jsexecute = require('../../packages/scratch-vm/src/compiler/jsexecute');
const {settings} = require('../../packages/scratch-vm/src/compiler/kernels');
const harness = require('./harness');

const open = options => harness.open(
    {VirtualMachine, jsexecute, settings},
    Object.assign({data: fs.readFileSync(options.file)}, options)
);

module.exports = {open};
