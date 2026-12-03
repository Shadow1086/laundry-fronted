const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function createConfirmPage({ createOrder, modalHandler, distanceChecks, businessStatus = 1, supportContacts = [] } = {}) {
  let definition;
  const modals = [];
  const toasts = [];
  const redirects = [];
  const dialedPhones = [];
  const createOrderCalls = [];
  const callOrder = [];
  let subscribeCalls = 0;
  let distanceCount = 0;

  const dependencies = {
    '../../services/newcomer-tour': { attachPage: (page) => page },
    '../../api/order': {
      createOrder: async (payload, idempotencyKey) => {
        callOrder.push('createOrder');
        createOrderCalls.push({ payload, idempotencyKey });
        return createOrder(payload, idempotencyKey, createOrderCalls.length);
      },
    },
    '../../services/auth-service': { requireLogin: () => true },
    '../../utils/error': { getMessage: (error, fallback) => (error && error.message) || fallback },
    '../../api/service-config': { getBusinessStatus: async () => businessStatus },
    '../../services/location-service': {
      checkCurrentDistance: async (cabinet) => {
        callOrder.push('distance');
        distanceCount += 1;
        if (distanceChecks) return distanceChecks(cabinet, distanceCount);
        return { allowed: true, userLocation: { latitude: 40, longitude: 111 } };
      },
    },
    '../../constants/subscribe-template': {
      requestPaymentAndPickupSubscribe: () => {
        callOrder.push('subscribe');
        subscribeCalls += 1;
        return Promise.resolve({});
      },
    },
    '../../services/door-confirmation': {
      resolveSupportContacts: async () => ({
        primary: supportContacts[0] || null,
        contacts: supportContacts,
      }),
      dialPhone: (phone) => dialedPhones.push(phone),
      callSupport: async () => {},
    },
  };

  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, '../miniprogram/pages/order-confirm/index.js'), 'utf8'),
    {
      require: (name) => dependencies[name] || {},
      Page: (page) => { definition = page; },
      wx: {
        showModal(options) {
          modals.push(options);
          if (modalHandler) {
            modalHandler(options, modals.length);
          } else if (options.success) {
            options.success({ confirm: false });
          }
        },
        showToast(options) { toasts.push(options); },
        redirectTo(options) { redirects.push(options); },
        navigateBack() {},
      },
      setTimeout() {},
    },
  );

  const page = {
    ...definition,
    data: {
      submitting: false,
      cabinetIssueMessage: '',
      supportContacts: [],
      storeName: '明祥园门店',
      requestId: 'order-init-1',
      idempotencyKey: 'miniapp-init-1',
      remark: '',
      cabinetType: 'small',
      _payload: {
        cabinetId: '20',
        cabinetType: 'small',
        storeName: '明祥园门店',
        cabinetLatitude: 40,
        cabinetLongitude: 111,
        items: [{ categoryId: 31, count: 1 }],
      },
    },
    setData(value) { Object.assign(this.data, value); },
  };

  return {
    page,
    modals,
    toasts,
    redirects,
    dialedPhones,
    createOrderCalls,
    callOrder,
    getSubscribeCalls: () => subscribeCalls,
    getDistanceCount: () => distanceCount,
  };
}

test('cabinet unresponsive error prompts retry modal and redirects directly to open page on retry success', async () => {
  const ctx = createConfirmPage({
    createOrder: async (_payload, _key, attempt) => {
      if (attempt === 1) {
        const error = new Error('柜机似乎有问题，请稍后再试');
        error.code = 1003;
        error.statusCode = 400;
        throw error;
      }
      return { orderId: 301 };
    },
    modalHandler(options) {
      options.success({ confirm: true });
    },
  });

  await ctx.page.confirmOrder();

  assert.equal(ctx.getSubscribeCalls(), 1);
  assert.deepEqual(ctx.callOrder.slice(0, 3), ['subscribe', 'distance', 'createOrder']);
  assert.equal(ctx.createOrderCalls.length, 2);
  assert.equal(ctx.getDistanceCount(), 1);
  assert.notEqual(ctx.createOrderCalls[0].idempotencyKey, ctx.createOrderCalls[1].idempotencyKey);
  assert.notEqual(ctx.createOrderCalls[0].payload.requestId, ctx.createOrderCalls[1].payload.requestId);
  assert.equal(ctx.modals.length, 1);
  assert.equal(ctx.modals[0].content, '当前柜机似乎有问题，请稍后再试');
  assert.equal(ctx.modals[0].confirmText, '再次尝试开柜');
  assert.equal(ctx.page.data.cabinetIssueMessage, '');
  assert.equal(ctx.page.data.submitting, false);
  assert.equal(ctx.redirects.length, 1);
  assert.match(ctx.redirects[0].url, /\/pages\/command-result\/command-result\?mode=deposit&orderId=301/);
  assert.match(ctx.redirects[0].url, /storeName=/);
});

test('dismissing retry modal keeps inline alert with store phone and allows manual retry later', async () => {
  const ctx = createConfirmPage({
    supportContacts: [{ label: '明祥园门店', phone: '13800138001', isStoreMatch: true }],
    createOrder: async (_payload, _key, attempt) => {
      if (attempt === 1) {
        const error = new Error('当前柜机似乎有问题，请稍后再试');
        error.code = 1003;
        error.statusCode = 400;
        throw error;
      }
      return { orderId: 302 };
    },
    modalHandler(options) {
      options.success({ confirm: false });
    },
  });

  await ctx.page.confirmOrder();
  await Promise.resolve();

  assert.equal(ctx.createOrderCalls.length, 1);
  assert.equal(ctx.page.data.submitting, false);
  assert.equal(ctx.page.data.cabinetIssueMessage, '当前柜机似乎有问题，请稍后再试');
  assert.equal(ctx.page.data.supportContacts.length, 1);
  assert.equal(ctx.page.data.supportContacts[0].phone, '13800138001');
  assert.equal(ctx.toasts.length, 0);

  ctx.page.dialSupportPhone({ currentTarget: { dataset: { phone: '13800138001' } } });
  assert.deepEqual(ctx.dialedPhones, ['13800138001']);

  await ctx.page.confirmOrder();

  assert.equal(ctx.createOrderCalls.length, 2);
  assert.equal(ctx.page.data.cabinetIssueMessage, '');
  assert.equal(ctx.redirects.length, 1);
  assert.match(ctx.redirects[0].url, /orderId=302/);
});

test('request timeout shows cabinet unresponsive modal and preserves idempotency key on retry', async () => {
  const ctx = createConfirmPage({
    createOrder: async (_payload, _key, attempt) => {
      if (attempt === 1) {
        throw new Error('request:fail timeout');
      }
      return { orderId: 303 };
    },
    modalHandler(options) {
      options.success({ confirm: true });
    },
  });

  await ctx.page.confirmOrder();

  assert.equal(ctx.createOrderCalls.length, 2);
  assert.equal(ctx.createOrderCalls[0].idempotencyKey, 'miniapp-init-1');
  assert.equal(ctx.createOrderCalls[1].idempotencyKey, 'miniapp-init-1');
  assert.equal(ctx.modals[0].content, '当前柜机似乎有问题，请稍后再试');
  assert.equal(ctx.modals[0].confirmText, '再次尝试开柜');
  assert.equal(ctx.redirects.length, 1);
});

test('non-cabinet business error still uses toast instead of cabinet retry modal', async () => {
  const ctx = createConfirmPage({
    createOrder: async () => {
      const error = new Error('请先绑定手机号');
      error.code = 1003;
      error.statusCode = 400;
      throw error;
    },
  });

  await ctx.page.confirmOrder();

  assert.equal(ctx.modals.length, 0);
  assert.equal(ctx.page.data.cabinetIssueMessage, '');
  assert.equal(ctx.toasts.length, 1);
  assert.equal(ctx.toasts[0].title, '请先绑定手机号');
});
