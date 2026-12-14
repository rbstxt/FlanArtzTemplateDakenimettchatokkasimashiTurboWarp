// 静的ファイルだけのサイト。中身は tools/build-site.sh が build/ に作る。
export default {
    worker: {
        name: 'flanartztemplatedakenimettchatokkasimashiturbowarp',
        compatibilityDate: '2026-12-01',
        assets: {
            // /プロジェクトID はどれも index.html が処理する
            notFoundHandling: 'single-page-application'
        },
        domains: ['flanartztemplatedakenimettchatokkasimashiturbowarp.1zworks.com']
    }
};
