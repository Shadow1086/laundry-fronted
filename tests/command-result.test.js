const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function createPage({ send, allowed = true, role = 'user' } = {}) {
    let definition;
    const calls = { sends: 0, confirms: 0, navigation: [] };
    const dependencies = {
        '../../api/device-command': {
            sendDeviceCommand: async () => {
                calls.sends += 1;
                return send ? send() : { status: 'ACKNOWLEDGED' };
            },
            confirmDepositOpened: async () => { calls.confirms += 1; },
        },
        '../../services/auth-service': { getRole: () => role },
        '../../services/location-service': {
            isValidCoordinate: () => true,
            checkCurrentDistance: async () => ({
                allowed, reason: 'too-far', distanceMeters: 400,
                userLocation: { latitude: 40, longitude: 111 },
            }),
        },
        '../../constants/role': { ROLE: { USER: 'user', MANAGER: 'manager', STAFF: 'staff', ADMIN: 'admin' } },
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/command-result/command-result.js'), 'utf8'), {
        require: (name) => dependencies[name] || {},
        Page: (value) => { definition = value; },
        wx: {
            showModal: (options) => options.success({ confirm: false }),
            showToast() {},
            reLaunch: ({ url }) => calls.navigation.push(url),
            switchTab: ({ url }) => calls.navigation.push(url),
            navigateTo: ({ url }) => calls.navigation.push(url),
        },
    });
    const page = {
        ...definition,
        data: { ...definition.data, orderId: '1001' },
        setData(value) { Object.assign(this.data, value); },
    };
    return { page, calls };
}

test('取消距离确认不发送指令，并进入有内容的待处理状态', async () => {
    const { page, calls } = createPage({ allowed: false });
    await page._openDoor();
    assert.equal(calls.sends, 0);
    assert.equal(page.data.stage, 'idle');
    assert.equal(page.data.retrying, false);
});

test('明确失败的返回值不会被当作开柜成功', async () => {
    const { page } = createPage({ send: () => ({ status: 'DEVICE_FAILED', message: '设备明确返回开锁失败' }) });
    await page._openDoor();
    assert.equal(page.data.stage, 'error-open');
    assert.equal(page.data.unconfirmed, false);
});

test('设备未确认时保留操作标识，现场确认只提交一次', async () => {
    const { page, calls } = createPage({ send: () => ({ status: 'UNCONFIRMED', cabinetOperationId: '52' }) });
    await page._openDoor();
    assert.equal(page.data.stage, 'error-open');
    assert.equal(page.data.unconfirmed, true);
    assert.equal(page.data.cabinetOperationId, '52');
    page.confirmOpened();
    page.confirmOpened();
    assert.equal(calls.confirms, 1);
    await Promise.resolve();
    assert.equal(page.data.stage, 'confirm-close');
});

test('网络结果不确定时，取消重试确认不会再次发送指令', async () => {
    const { page, calls } = createPage({ send: () => { throw { errMsg: 'request:fail timeout' }; } });
    await page._openDoor();
    assert.equal(page.data.unconfirmed, true);
    await page.retryOpen();
    assert.equal(calls.sends, 1);
});

test('请求未完成时点击重试或确认开门，不重复发送', async () => {
    let resolve;
    const { page, calls } = createPage({ send: () => new Promise((done) => { resolve = done; }) });
    const opening = page._openDoor();
    await Promise.resolve();
    await page.retryOpen();
    page.confirmOpened();
    assert.equal(calls.sends, 1);
    assert.equal(calls.confirms, 0);
    resolve({ status: 'ACKNOWLEDGED' });
    await opening;
});

test('后端重试额度已用尽时隐藏重试入口，保留客服处理', async () => {
    const { page, calls } = createPage({ send: () => ({ status: 'FAILED', message: '开柜重试次数已用尽，请联系客服' }) });
    await page._openDoor();
    assert.equal(page.data.canRetry, false);
    await page.retryOpen();
    assert.equal(calls.sends, 1);
});

test('区域管理员返回对应工作主页', () => {
    const { page, calls } = createPage({ role: 'manager' });
    page.goHome();
    assert.equal(calls.navigation[0], '/pages/area-manager/index');
});

function createEnhancedPage({
    send,
    orderDetail,
    supportContacts = [],
    cancelOrder,
    confirmModal = true,
} = {}) {
    let definition;
    const calls = { sends: 0, cancelled: [], dialed: [] };
    const dependencies = {
        '../../api/device-command': {
            sendDeviceCommand: async () => {
                calls.sends += 1;
                return send ? send() : { status: 'ACKNOWLEDGED' };
            },
            confirmDepositOpened: async () => {},
        },
        '../../api/order': {
            getOrderById: async () => orderDetail || null,
            cancelOrder: async (payload, key) => {
                calls.cancelled.push({ payload, key });
                if (cancelOrder) return cancelOrder(payload, key);
                return {};
            },
        },
        '../../services/auth-service': {
            getRole: () => 'user',
            getCurrentUser: () => ({ id: 99 }),
        },
        '../../services/location-service': {
            isValidCoordinate: () => true,
            checkCurrentDistance: async () => ({
                allowed: true,
                userLocation: { latitude: 40, longitude: 111 },
            }),
        },
        '../../services/door-confirmation': {
            resolveSupportContacts: async ({ serviceSiteName, serviceSitePhone }) => {
                const list = serviceSitePhone
                    ? [{ label: serviceSiteName || '当前门店', phone: serviceSitePhone, isStoreMatch: true }, ...supportContacts]
                    : supportContacts;
                return { primary: list[0] || null, contacts: list };
            },
            dialPhone: (phone) => calls.dialed.push(phone),
            callSupport: async () => {},
        },
        '../../utils/error': { getMessage: (err, fallback) => (err && err.message) || fallback },
        '../../constants/role': { ROLE: { USER: 'user', MANAGER: 'manager', STAFF: 'staff', ADMIN: 'admin' } },
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/command-result/command-result.js'), 'utf8'), {
        require: (name) => dependencies[name] || {},
        Page: (value) => { definition = value; },
        wx: {
            showModal: (options) => options.success({ confirm: confirmModal }),
            showToast() {},
            reLaunch() {},
            switchTab() {},
            navigateTo() {},
        },
    });
    const page = {
        ...definition,
        data: { ...definition.data, orderId: '1001', mode: 'deposit' },
        setData(value) { Object.assign(this.data, value); },
    };
    return { page, calls };
}

test('明确开锁失败时展示友好提示、允许取消订单并加载门店电话', async () => {
    const { page, calls } = createEnhancedPage({
        send: () => ({ status: 'DEVICE_FAILED', message: '设备明确返回开锁失败' }),
        orderDetail: {
            orderNo: 'OR261203001',
            depositCompartmentNo: 5,
            serviceSiteName: '新城门店',
            serviceSitePhone: '13800001111',
        },
    });
    await page._openDoor();
    await Promise.resolve();
    await Promise.resolve();

    assert.equal(page.data.stage, 'error-open');
    assert.equal(page.data.failureKind, 'retryable');
    assert.equal(page.data.canRetry, true);
    assert.equal(page.data.canCancelOrder, true);
    assert.doesNotMatch(page.data.errorMsg, /MQTT|设备明确返回/);
    assert.equal(page.data.orderNo, 'OR261203001');
    assert.equal(page.data.compartmentNo, '5');
    assert.equal(page.data.supportContacts[0].phone, '13800001111');

    await page.cancelCurrentOrder();
    assert.equal(calls.cancelled.length, 1);
    assert.equal(calls.cancelled[0].payload.orderId, '1001');
    assert.equal(page.data.stage, 'cancelled');
});

test('已确认开锁后点击柜门未打开，不再诱导重新开柜，引导联系门店', async () => {
    const { page } = createEnhancedPage({
        send: () => ({ status: 'ACKNOWLEDGED', cabinetOperationId: '88' }),
        orderDetail: {
            orderNo: 'OR261203002',
            depositCompartmentNo: 8,
            serviceSiteName: '人民路店',
            serviceSitePhone: '13900002222',
        },
    });
    await page._openDoor();
    assert.equal(page.data.stage, 'confirm-close');

    page.doorNotOpened();
    await Promise.resolve();

    assert.equal(page.data.stage, 'error-open');
    assert.equal(page.data.failureKind, 'acknowledged-not-opened');
    assert.equal(page.data.canRetry, false);
    assert.equal(page.data.canCancelOrder, false);
});
