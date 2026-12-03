const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const imageUrl = require('../miniprogram/utils/image-url');
const scanContext = require('../miniprogram/utils/scan-context');

function loadPage(relativePath, dependencies, wx) {
    const filePath = path.join(__dirname, '../miniprogram', relativePath);
    const fixtures = { '../../utils/image-url': imageUrl, ...dependencies };
    const module = { exports: {} };
    let definition;
    vm.runInNewContext(fs.readFileSync(filePath, 'utf8'), {
        module,
        exports: module.exports,
        require: (name) => fixtures[name] || {},
        Page: (value) => { definition = value; },
        wx,
    });
    return definition;
}

function pageInstance(definition) {
    return {
        ...definition,
        data: { ...definition.data },
        setData(value) { Object.assign(this.data, value); },
    };
}

test('员工扫描场景码后按内部阶段进入到店确认或洗护完成', async () => {
    for (const [internalStage, expectedMode] of [
        ['GARMENT_RECEIVED', 'arrival'],
        ['PRICE_FINAL_CONFIRMED', 'washing'],
    ]) {
        const wx = { showToast() {} };
        const definition = loadPage('pages/laundry-staff/index.js', {
            '../../services/auth-service': { requireRole: () => true },
            '../../api/staff-order': { getStaffOrderById: async () => ({ id: 'order-1', internalStage, items: [] }) },
            '../../api/order': { getOrderByScanScene: async () => ({ orderId: 'order-1' }) },
            '../../constants/role': { ROLE: { STAFF: 'staff' } },
            '../../utils/scan-context': scanContext,
        }, wx);
        const page = pageInstance(definition);
        await page._activateByScanScene('scene-key');
        assert.equal(page.data.mode, expectedMode);
        assert.equal(page.data.stage, 'working');
    }
});

test('员工不为已完成或未知阶段订单展示可执行操作', async () => {
    const toasts = [];
    const wx = { showToast: (value) => toasts.push(value) };
    const definition = loadPage('pages/laundry-staff/index.js', {
        '../../services/auth-service': { requireRole: () => true },
        '../../api/staff-order': { getStaffOrderById: async () => ({ id: 'order-1', internalStage: 'WASH_FINISHED', items: [] }) },
        '../../api/order': { getOrderByScanScene: async () => ({ orderId: 'order-1' }) },
        '../../constants/role': { ROLE: { STAFF: 'staff' } },
        '../../utils/scan-context': scanContext,
    }, wx);
    const page = pageInstance(definition);
    await page._activateByScanScene('scene-key');
    assert.equal(page.data.stage, 'idle');
    assert.equal(toasts.length, 1);
});

test('区域管理员按内部阶段进入取衣或洗后返柜界面，未知阶段不打开操作页', () => {
    const toasts = [];
    const wx = { showToast: (value) => toasts.push(value) };
    const definition = loadPage('pages/area-manager/index.js', {
        '../../api/area-admin': {},
        '../../services/auth-service': {},
        '../../services/cabinet-service': {},
        '../../utils/scan-context': scanContext,
        '../../api/order': {},
        '../../constants/order-status': { CREATED: 'created', CLEANING: 'cleaning', READY: 'ready', COMPLETED: 'completed', PENDING_PICKUP: 'pending_pickup' },
        '../../constants/role': { ROLE: { MANAGER: 'manager' } },
        '../../services/printer-service': { default: {}, PRINT_CANVAS_SIZE: { width: 1, height: 1 } },
    }, wx);

    for (const [internalStage, expectedMode] of [
        ['DEPOSIT_CONFIRMED', 'pickup'],
        ['WASH_FINISHED', 'delivery'],
    ]) {
        const page = pageInstance(definition);
        page._showOrderFound({ id: 'order-1', internalStage, items: [] });
        assert.equal(page.data.mode, expectedMode);
        assert.equal(page.data.stage, 'order-found');
    }

    const invalid = pageInstance(definition);
    invalid._showOrderFound({ id: 'order-1', internalStage: 'RETURN_CONFIRMED', items: [] });
    assert.equal(invalid.data.stage, 'idle');
    assert.equal(toasts.length, 1);
});

test('扫码参数直接打开订单详情时仍按角色重定向，普通详情入口不受影响', async () => {
    for (const [role, expectedRoute] of [
        ['user', '/pages/home/index'],
        ['staff', '/pages/laundry-staff/index?scanEntry=1&orderId=order-1'],
        ['manager', '/pages/area-manager/index?scanEntry=1&orderId=order-1'],
        ['admin', '/pages/admin-entry/index?scanEntry=1&orderId=order-1'],
    ]) {
        const routes = [];
        const wx = { reLaunch: (value) => routes.push(value.url), showToast() {} };
        const definition = loadPage('pages/order-detail/order-detail.js', {
            '../../services/newcomer-tour': { attachPage: (value) => value },
            '../../services/auth-service': {
                isAuthenticated: () => true,
                requireLogin: () => true,
                getRole: () => role,
            },
            '../../api/order': { getOrderById: async () => { throw new Error('test detail load'); } },
            '../../api/device-command': {},
            '../../utils/error': {},
            '../../services/door-confirmation': {},
            '../../api/staff-order': {},
            '../../api/area-admin': {},
            '../../utils/scan-context': scanContext,
            '../../utils/session': { savePendingLaunch() {} },
        }, wx);
        const page = pageInstance(definition);
        page.onLoad({ scanEntry: '1', orderId: 'order-1' });
        assert.deepEqual(routes, [expectedRoute]);
    }

    const routes = [];
    const wx = { reLaunch: (value) => routes.push(value.url), showToast() {} };
    const definition = loadPage('pages/order-detail/order-detail.js', {
        '../../services/newcomer-tour': { attachPage: (value) => value },
        '../../services/auth-service': {
            isAuthenticated: () => true,
            requireLogin: () => true,
            getRole: () => 'user',
        },
        '../../api/order': { getOrderById: async () => { throw new Error('expected test request failure'); } },
        '../../api/device-command': {},
        '../../utils/error': {},
        '../../services/door-confirmation': {},
        '../../api/staff-order': {},
        '../../api/area-admin': {},
        '../../utils/scan-context': scanContext,
        '../../utils/session': { savePendingLaunch() {} },
    }, wx);
    const page = pageInstance(definition);
    page.onLoad({ orderId: 'order-1' });
    await new Promise(setImmediate);
    assert.deepEqual(routes, []);
});

test('各订单详情入口按业务语义附加 view=customer 或 view=staff', async () => {
    const navigated = [];
    const wx = {
        navigateTo: ({ url }) => navigated.push(url),
        requestPayment: ({ success }) => success(),
        showToast() {},
    };

    const orderListDef = loadPage('pages/order-list/order-list.js', {
        '../../services/newcomer-tour': { attachPage: (value) => value },
        '../../services/auth-service': { isAuthenticated: () => true, requireLogin: () => true },
        '../../api/order': {},
        '../../utils/error': {},
    }, wx);
    pageInstance(orderListDef).goDetail({ currentTarget: { dataset: { orderId: '101' } } });

    const commandResultDef = loadPage('pages/command-result/command-result.js', {
        '../../services/auth-service': { getRole: () => 'manager', requireLogin: () => true },
        '../../constants/role': { ROLE: { MANAGER: 'manager', STAFF: 'staff', ADMIN: 'admin' } },
        '../../api/order': {},
        '../../api/device-command': {},
        '../../services/door-confirmation': {},
        '../../services/location-service': {},
        '../../services/support-service': { callSupport: async () => {} },
        '../../utils/error': {},
    }, wx);
    const commandResultPage = pageInstance(commandResultDef);
    commandResultPage.data.orderId = '102';
    commandResultPage.goOrderDetail();

    const staffDef = loadPage('pages/laundry-staff/index.js', {
        '../../services/auth-service': { requireRole: () => true },
        '../../api/staff-order': {},
        '../../api/order': {},
        '../../constants/role': { ROLE: { STAFF: 'staff' } },
        '../../utils/scan-context': scanContext,
    }, wx);
    const staffPage = pageInstance(staffDef);
    staffPage.data.mode = 'history';
    await staffPage.tapListOrder({ currentTarget: { dataset: { id: '103' } } });

    const home = pageInstance(loadPage('pages/home/index.js', {
        '../../services/newcomer-tour': { attachPage: (value) => value },
        '../../constants/role': require('../miniprogram/constants/role'),
        '../../services/cabinet-service': { getStores: () => [], loadStores: async () => [] },
        '../../services/location-service': { getCurrentLocation: async () => ({}) },
        '../../api/order': { prepayOrder: async () => ({ timeStamp: '1', nonceStr: 'fake', package: 'fake', paySign: 'fake' }) },
    }, wx));
    await home.payPendingOrder({ orderId });
    await home.promptNearbyCabinet({ orderId });

    assert.deepEqual(navigated, [
        '/pages/order-detail/order-detail?orderId=101&view=customer',
        '/pages/order-detail/order-detail?orderId=102&view=customer',
        '/pages/order-detail/order-detail?orderId=103&view=staff',
        `/pages/order-detail/order-detail?orderId=${orderId}&view=customer`,
        `/pages/order-detail/order-detail?orderId=${orderId}&view=customer`,
    ]);
});

const orderId = '9007199254740993';

function detailPage(role, { denied = false, authenticated = true } = {}) {
    const calls = [];
    const routes = [];
    const fetchOrder = (source) => async (id) => {
        calls.push([source, id]);
        if (denied) throw new Error('无权查看该订单');
        return { orderId: id, orderNo: source, orderStatus: 'WASHING', items: [{ name: '外套' }] };
    };
    const page = pageInstance(loadPage('pages/order-detail/order-detail.js', {
        '../../services/newcomer-tour': { attachPage: (value) => value },
        '../../services/auth-service': {
            isAuthenticated: () => authenticated, requireLogin: () => authenticated, getRole: () => role,
        },
        '../../api/order': { getOrderById: fetchOrder('customer') },
        '../../api/staff-order': { getStaffOrderById: fetchOrder('staff') },
        '../../api/area-admin': { getAreaAdminOrderById: fetchOrder('manager') },
        '../../utils/scan-context': scanContext,
        '../../utils/session': { savePendingLaunch: (url) => routes.push(url) },
    }, { showToast() {}, reLaunch: ({ url }) => routes.push(url) }));
    return { page, calls, routes };
}

test('区域管理员个人订单和旧链接展示本人订单，返回详情仍使用个人接口', async () => {
    for (const role of ['manager', 'staff', 'admin', 'user']) {
        for (const options of [{ orderId, view: 'customer' }, { orderId }]) {
            const { page, calls } = detailPage(role);
            page.onLoad(options);
            page.onShow();
            await new Promise(setImmediate);
            assert.equal(page.data.order.orderNo, 'customer');
            assert.equal(page.data.order.orderId, orderId);
            assert.equal(page.data.statusInfo.label, '洗护中');
            page.onShow();
            await new Promise(setImmediate);
            assert.deepEqual(calls, [['customer', orderId], ['customer', orderId]]);
        }
    }
});

test('员工历史订单保留详情视图并从员工接口刷新', async () => {
    const { page, calls } = detailPage('staff');
    page.onLoad({ orderId, view: 'staff' });
    page.onShow();
    await new Promise(setImmediate);
    assert.equal(page.data.order.orderNo, 'staff');
    assert.equal(page.data.order.items[0].name, '外套');
    page.onShow();
    await new Promise(setImmediate);
    assert.deepEqual(calls, [['staff', orderId], ['staff', orderId]]);
});

test('未授权员工入口和未知视图显示错误，且不读取订单', async () => {
    for (const [role, view] of [['user', 'staff'], ['manager', 'staff'], ['admin', 'staff'],
        ['staff', 'manager'], ['staff', ''], ['manager', 'CUSTOMER']]) {
        const { page, calls } = detailPage(role);
        page.onLoad({ orderId, view });
        await new Promise(setImmediate);
        assert.equal(page.data.loading, false);
        assert.ok(page.data.loadError);
        assert.equal(page.data.order, null);
        assert.deepEqual(calls, []);
    }
});

test('个人详情权限错误直接展示且不回退到操作接口', async () => {
    const { page, calls } = detailPage('manager', { denied: true });
    page.onLoad({ orderId, view: 'customer' });
    await new Promise(setImmediate);
    assert.equal(page.data.loadError, '无权查看该订单');
    assert.equal(page.data.order, null);
    assert.deepEqual(calls, [['customer', orderId]]);
});

test('登录后以原始订单视图恢复，保留空视图的错误', async () => {
    for (const view of ['customer', 'staff', '']) {
        const { page, routes } = detailPage('staff', { authenticated: false });
        page.onLoad({ orderId, view });
        const target = new URL(scanContext.resolvePendingLaunch(routes[0], 'staff'), 'https://test.invalid');
        assert.equal(target.searchParams.get('view'), view);
        const restored = detailPage('staff');
        restored.page.onLoad(Object.fromEntries(target.searchParams));
        await new Promise(setImmediate);
        if (view) assert.equal(restored.page.data.order.orderNo, view);
        else assert.ok(restored.page.data.loadError);
    }
});

test('带视图的扫码入口和订单场景优先进入工作页', () => {
    const key = 'abcdefghijklmnopqrstuvwx';
    for (const [query, suffix] of [
        [{ scanEntry: '1', orderId }, 'orderId=' + orderId],
        [{ scene: key }, 'scanSceneKey=' + key],
        [{ scene: key, orderId }, 'scanSceneKey=' + key],
    ]) {
        const { page, routes, calls } = detailPage('admin');
        page.onLoad({ ...query, view: 'customer' });
        assert.deepEqual(routes, ['/pages/admin-entry/index?scanEntry=1&' + suffix]);
        assert.deepEqual(calls, []);
    }
});
