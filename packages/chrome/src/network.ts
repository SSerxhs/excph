import type { OjId } from '@cph/protocol';

const DOMESTIC_OJS = new Set<OjId>([
    'nowcoder',
    'luogu',
    'pta',
    'libreoj',
    'hdu',
    'hydro',
    'jisuanke',
]);

const DIRECT_HOSTS: Partial<Record<OjId, string>> = {
    nowcoder: 'ac.nowcoder.com',
    luogu: '*.luogu.com.cn',
    pta: 'pintia.cn',
    libreoj: 'loj.ac',
    hdu: 'acm.hdu.edu.cn',
    hydro: 'hydro.ac',
    jisuanke: 'www.jisuanke.com',
};

const PROXY_RELATED_ERRORS = new Set([
    'net::ERR_PROXY_CONNECTION_FAILED',
    'net::ERR_TUNNEL_CONNECTION_FAILED',
    'net::ERR_NO_SUPPORTED_PROXIES',
    'net::ERR_MANDATORY_PROXY_CONFIGURATION_FAILED',
    'net::ERR_PROXY_CERTIFICATE_INVALID',
]);

export type DomesticOjNetworkIssue = {
    code: 'domestic_oj_proxy_error' | 'domestic_oj_network_unreachable';
    message: string;
};

/** Chrome tabs inherit the browser/system proxy; do not change it globally. */
export const classifyDomesticOjNavigationError = (
    oj: OjId,
    chromeError: string,
): DomesticOjNetworkIssue | null => {
    if (!DOMESTIC_OJS.has(oj)) return null;
    const host = DIRECT_HOSTS[oj] ?? '该 OJ 域名';

    if (PROXY_RELATED_ERRORS.has(chromeError)) {
        return {
            code: 'domestic_oj_proxy_error',
            message: `该 OJ 无法通过当前代理访问。请在代理工具中将 ${host} 设为直连，然后刷新此页面继续。`,
        };
    }

    return {
        code: 'domestic_oj_network_unreachable',
        message: `国内 OJ 页面加载失败（${chromeError}）。请检查网络，并尝试将 ${host} 设为直连后刷新页面。`,
    };
};
