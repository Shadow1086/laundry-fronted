const assert = require('node:assert/strict');
const test = require('node:test');
const scanContext = require('../miniprogram/utils/scan-context');

const key = 'abcdefghijklmnopqrstuvwx';

test('柜机小程序码支持 App 启动参数和 Page 参数', () => {
    for (const options of [
        { scene: 1047, query: { scene: `cabinet%3A${key}` } },
        { scene: `cabinet:${key}` },
        { cabinetSceneKey: key },
    ]) {
        const context = scanContext.parse(options);
        assert.equal(context.type, 'cabinet-scene');
        assert.equal(context.value, key);
    }
});

test('小程序内扫描优先解析 path 中的柜机场景', () => {
    const context = scanContext.parseScanResult({
        path: `pages/order-create/index?scene=cabinet%3A${key}`,
        result: '',
    });
    assert.equal(context.type, 'cabinet-scene');
    assert.equal(context.value, key);
});

test('兼容历史普通柜机二维码', () => {
    const context = scanContext.parseScanResult({ result: `cabinet://scan/${key}` });
    assert.equal(context.type, 'cabinet-scene');
    assert.equal(context.value, key);
});

test('订单小程序码仍进入订单场景，普通启动不误识别', () => {
    assert.equal(scanContext.parse({ scene: 1047, query: { scene: key } }).type, 'order-scene');
    assert.equal(scanContext.parse({ scene: 1001, query: {} }).type, '');
    assert.equal(scanContext.parse({ scene: 1001 }).type, '');
});

test('订单标签的登录恢复按角色进入对应管理工作页，普通用户回首页', () => {
    const url = `/pages/order-detail/order-detail?scanSceneKey=${key}`;
    assert.equal(scanContext.resolvePendingLaunch(`${url}&scanEntry=1`, 'user'), '/pages/home/index');
    assert.equal(scanContext.resolvePendingLaunch(`${url}&scanEntry=1`, 'staff'), `/pages/laundry-staff/index?scanEntry=1&scanSceneKey=${key}`);
    assert.equal(scanContext.resolvePendingLaunch(`${url}&scanEntry=1`, 'manager'), `/pages/area-manager/index?scanEntry=1&scanSceneKey=${key}`);
    assert.equal(scanContext.resolvePendingLaunch(`${url}&scanEntry=1`, 'admin'), `/pages/admin-entry/index?scanEntry=1&scanSceneKey=${key}`);
    assert.equal(scanContext.resolvePendingLaunch(`${url}&scanEntry=1`, ''), '/pages/home/index');
    assert.equal(scanContext.resolvePendingLaunch('/pages/order-detail/order-detail?orderId=1001', 'user'),
        '/pages/order-detail/order-detail?orderId=1001');
    assert.equal(scanContext.resolvePendingLaunch('/pages/order-create/index', 'user'), '/pages/order-create/index');
});

test('带 scanEntry 的普通订单码也进入管理工作页，普通订单链接保持详情页', () => {
    assert.equal(scanContext.resolvePendingLaunch('/pages/order-detail/order-detail?scanEntry=1&orderId=1001', 'staff'),
        '/pages/laundry-staff/index?scanEntry=1&orderId=1001');
    assert.equal(scanContext.resolvePendingLaunch('/pages/order-detail/order-detail?scanEntry=1&orderId=1001', 'manager'),
        '/pages/area-manager/index?scanEntry=1&orderId=1001');
    assert.equal(scanContext.resolvePendingLaunch('/pages/order-detail/order-detail?orderId=1001', 'staff'),
        '/pages/order-detail/order-detail?orderId=1001');
    assert.equal(scanContext.resolvePendingLaunch('/pages/order-detail/order-detail?orderId=1001&view=customer', 'manager'),
        '/pages/order-detail/order-detail?orderId=1001&view=customer');
    assert.equal(scanContext.resolvePendingLaunch('/pages/order-detail/order-detail?orderId=1001&view=staff', 'staff'),
        '/pages/order-detail/order-detail?orderId=1001&view=staff');
});

function launchApp(options, authenticated) {
    let app;
    const routes = [];
    const pending = [];
    const dependencies = {
        './utils/scan-context': scanContext,
        './constants/role': require('../miniprogram/constants/role'),
        './utils/session': {
            consumePendingLaunch() {}, consumePendingCabinetScene() {}, currentRoute: () => '',
            savePendingLaunch: (url) => pending.push(url),
        },
        './services/auth-service': { isAuthenticated: () => authenticated, getRole: () => 'manager', redirectToLogin() {} },
    };
    require('node:vm').runInNewContext(require('node:fs').readFileSync(require.resolve('../miniprogram/app'), 'utf8'), {
        App: (definition) => { app = definition; }, require: (name) => dependencies[name],
        wx: { getLaunchOptionsSync: () => options, reLaunch: ({ url }) => routes.push(url) },
    });
    app._guardColdStart();
    return { app, routes, pending };
}

test('冷启动普通详情保留旧链接和视图，登录后可原样恢复', () => {
    const path = 'pages/order-detail/order-detail';
    for (const query of [{ orderId: '9007199254740993' }, { orderId: '9007199254740993', view: 'customer' }]) {
        const options = { scene: 1001, path, query };
        const { app, routes } = launchApp(options, true);
        app.onShow(options);
        app.onShow(options);
        assert.deepEqual(routes, []);
        const { pending } = launchApp(options, false);
        assert.deepEqual(pending, [scanContext.buildLaunchUrl({ path, query })]);
    }
});

test('真实扫码启动或唤起带订单号的详情时仍去工作页', () => {
    const query = { orderId: '9007199254740993' };
    const options = { scene: 1047, path: 'pages/order-detail/order-detail', query };
    const { app, routes } = launchApp(options, true);
    app.onShow(options);
    app.onShow(options);
    assert.deepEqual(routes, Array(2).fill('/pages/area-manager/index?scanEntry=1&orderId=' + query.orderId));
});

test('兼容从旧扫码入口传订单号和通过 q 传入的订单二维码', () => {
    const orderId = '9007199254740993';
    for (const options of [
        { path: 'pages/home/index', query: { orderId } },
        { path: 'pages/order-detail/order-detail', query: { q: 'https://test.invalid/?orderId=' + orderId } },
    ]) {
        assert.deepEqual(launchApp(options, true).routes, ['/pages/area-manager/index?scanEntry=1&orderId=' + orderId]);
    }
});
