// 使い方: webpack --config tools/browser/webpack.config.js
//   OUT=出力先  STOCK=素のscratch-vm/scratch-renderを置いたディレクトリ (省略するとこのフォークだけ)
const path = require('path');

const root = path.resolve(__dirname, '../..');
const build = (name, packages) => ({
    mode: 'production',
    devtool: false,
    optimization: {minimize: false},
    entry: {[name]: path.join(__dirname, 'bundle.js')},
    output: {
        path: process.env.OUT || path.join(root, 'build-test'),
        filename: '[name].js',
        library: name,
        libraryTarget: 'window'
    },
    resolve: {
        symlinks: false,
        // scratch-parser などは自分の node_modules にある版を必要とするので、まず通常の探索をする
        modules: ['node_modules', path.join(root, 'node_modules')],
        alias: {
            'scratch-vm': path.join(packages, 'scratch-vm'),
            'scratch-render': path.join(packages, 'scratch-render'),
            'text-encoding$': path.join(root, 'src/lib/tw-text-encoder'),
            'scratch-render-fonts$': path.join(root, 'src/lib/tw-scratch-render-fonts')
        }
    },
    module: {
        rules: [{
            test: /\.js$/,
            loader: 'babel-loader',
            include: /scratch-(vm|render)[\\/]src/,
            options: {babelrc: false, presets: [['@babel/preset-env', {targets: {chrome: 70}}]]}
        }, {
            test: /\.(woff2|ttf|png|svg|wav|mp3|gif|jpg)$/,
            loader: 'url-loader'
        }]
    },
    resolveLoader: {modules: [path.join(root, 'node_modules')]},
    performance: {hints: false}
});

module.exports = [build('Fork', path.join(root, 'packages'))];
if (process.env.STOCK) module.exports.push(build('Stock', path.resolve(process.env.STOCK)));
