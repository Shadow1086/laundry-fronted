const newcomerTour = require('../../services/newcomer-tour');
const orderApi = require('../../api/order');
const authService = require('../../services/auth-service');
const errorUtil = require('../../utils/error');
const serviceConfigApi = require('../../api/service-config');
const locationService = require('../../services/location-service');
const doorConfirmation = require('../../services/door-confirmation');
const subscribeTemplate = require('../../constants/subscribe-template');

const CABINET_UNRESPONSIVE_MESSAGE = '当前柜机似乎有问题，请稍后再试';

function createOrderKeys() {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return {
    idempotencyKey: `miniapp-${suffix}`,
    requestId: `order-${suffix}`,
  };
}

function isOrderTimeoutError(error) {
  const message = String(error && (error.message || error.errMsg) || '');
  return /request:fail.*timeout|timeout|超时/i.test(message);
}

function isCabinetOnlineFailure(error) {
  const message = String(error && (error.message || error.errMsg) || '');
  return /柜机似乎有问题|柜机无响应|设备响应超时|柜机不在线|柜机离线/.test(message)
    || isOrderTimeoutError(error);
}

Page(newcomerTour.attachPage({
  data: {
    items: [],
    cabinetType: 'small',
    storeName: '',
    totalCount: 0,
    estimate: 0,
    submitting: false,
    cabinetIssueMessage: '',
    supportContacts: [],
    idempotencyKey: '',
    requestId: '',
    memberPriceApplied: false,
    remark: '',
    // 原始 payload 用于提交
    _payload: null,
  },

  onLoad(options) {
    if (!authService.requireLogin()) return;
    // 接收从 order-create 传来的序列化参数
    try {
      const payload = JSON.parse(decodeURIComponent(options.payload));
      const validItems = Array.isArray(payload.items)
        && payload.items.length
        && payload.items.every((item) => item.categoryId && Number(item.count) > 0);
      if (!payload.cabinetId || !validItems || !['small', 'large'].includes(payload.cabinetType)) {
        throw new Error('missing order fields');
      }
      const totalCount = payload.items.reduce((sum, item) => sum + Number(item.count), 0);
      this.setData({
        items: payload.items,
        cabinetType: payload.cabinetType,
        storeName: payload.storeName,
        estimate: payload.estimate,
        totalCount,
        memberPriceApplied: Boolean(payload.memberPriceApplied),
        ...createOrderKeys(),
        _payload: payload,
      });
    } catch (e) {
      wx.showToast({ title: '参数异常', icon: 'none' });
      wx.navigateBack();
    }
  },

  cancel() {
    wx.navigateBack();
  },

  confirmClosedBusiness() {
    return new Promise((resolve) => {
      wx.showModal({
        title: '当前已停止营业',
        content: '停业期间仍可继续下单并投放衣物，是否继续？',
        confirmText: '继续下单',
        cancelText: '暂不下单',
        success: ({ confirm }) => resolve(confirm),
        fail: () => resolve(false),
      });
    });
  },

  confirmTooFar(distanceMeters) {
    return new Promise((resolve) => {
      wx.showModal({
        title: '距离提示',
        content: `当前距离柜机约 ${Math.round(Number(distanceMeters))} 米，距离过远，请检查附近柜机并确认是否开柜。`,
        confirmText: '确认开柜',
        cancelText: '返回修改',
        success: ({ confirm }) => resolve(confirm),
        fail: () => resolve(false),
      });
    });
  },

  promptCabinetRetry(message = CABINET_UNRESPONSIVE_MESSAGE) {
    return new Promise((resolve) => {
      wx.showModal({
        title: '柜机状态异常',
        content: message,
        confirmText: '再次尝试开柜',
        cancelText: '稍后再试',
        success: ({ confirm }) => resolve(Boolean(confirm)),
        fail: () => resolve(false),
      });
    });
  },

  async loadSupportContacts() {
    if (typeof doorConfirmation.resolveSupportContacts !== 'function') return;
    if (Array.isArray(this.data.supportContacts) && this.data.supportContacts.length) return;
    try {
      const { contacts } = await doorConfirmation.resolveSupportContacts({
        storeName: this.data.storeName || (this.data._payload && this.data._payload.storeName) || '',
      });
      if (contacts.length) {
        this.setData({ supportContacts: contacts });
      }
    } catch (error) {
      // 门店电话仅用于辅助展示，不阻断主流程。
    }
  },

  dialSupportPhone(event) {
    const phone = String(event && event.currentTarget && event.currentTarget.dataset && event.currentTarget.dataset.phone || '').trim();
    if (phone && typeof doorConfirmation.dialPhone === 'function') {
      doorConfirmation.dialPhone(phone);
      return;
    }
    if (typeof doorConfirmation.callSupport === 'function') {
      doorConfirmation.callSupport({ storeName: this.data.storeName });
    }
  },

  onRemarkInput(event) {
    this.setData({ remark: String(event.detail.value || '').slice(0, 500) });
  },

  async confirmOrder() {
    if (this.data.submitting) return;
    if (!this.data._payload) { wx.showToast({ title: '订单参数无效，请返回重试', icon: 'none' }); return; }
    this.setData({ submitting: true, cabinetIssueMessage: '' });
    let orderRequestStarted = false;
    try {
      // 必须在点击事件的同步调用栈内直接触发订阅消息授权，且同一确认页重试时不重复弹窗。
      if (!this._subscribeRequested && subscribeTemplate && typeof subscribeTemplate.requestPaymentAndPickupSubscribe === 'function') {
        this._subscribeRequested = true;
        await subscribeTemplate.requestPaymentAndPickupSubscribe();
      }
      const payload = this.data._payload;
      let locationCheck = this._confirmedLocationCheck;
      if (!locationCheck) {
        locationCheck = await locationService.checkCurrentDistance({
          latitude: payload.cabinetLatitude,
          longitude: payload.cabinetLongitude,
        });
        if (!locationCheck.allowed) {
          if (locationCheck.reason !== 'too-far') {
            throw new Error('柜机位置暂不可用，无法确认距离');
          }
          if (!(await this.confirmTooFar(locationCheck.distanceMeters))) {
            this.setData({ submitting: false });
            return;
          }
        }
        this._confirmedLocationCheck = locationCheck;
      }
      if (!this._confirmedClosedBusiness) {
        let result;
        try {
          result = await serviceConfigApi.getBusinessStatus();
        } catch (error) {
          throw new Error('营业状态获取失败，请稍后重试');
        }
        const businessStatus = Number(result && typeof result === 'object'
          ? (result.businessStatus ?? result.status)
          : result);
        if (!Number.isFinite(businessStatus)) throw new Error('营业状态数据异常');
        if (businessStatus === 0) {
          if (!(await this.confirmClosedBusiness())) {
            this.setData({ submitting: false });
            return;
          }
          this._confirmedClosedBusiness = true;
        }
      }
      orderRequestStarted = true;
      const res = await orderApi.createOrder({
          requestId: this.data.requestId,
          cabinetId: payload.cabinetId,
          compartmentSize: payload.cabinetType.toUpperCase(),
          items: payload.items.map((item) => ({
            categoryId: item.categoryId,
            quantity: Number(item.count),
            remark: '',
          })),
          userLatitude: locationCheck.userLocation.latitude,
          userLongitude: locationCheck.userLocation.longitude,
          remark: String(this.data.remark || '').trim(),
      }, this.data.idempotencyKey);
      const responseData = res && res.data !== undefined ? res.data : res;
      const order = responseData && typeof responseData === 'object'
        ? (responseData.order || responseData.orderInfo || responseData.result || responseData)
        : responseData;
      const orderId = order && typeof order === 'object'
        ? (order.orderId || order.id || order.order?.orderId || order.order?.id)
        : order;
      if (!orderId) {
        this.setData({ submitting: false, cabinetIssueMessage: '' });
        wx.showToast({ title: '下单成功，请在订单列表查看', icon: 'none', duration: 2000 });
        setTimeout(() => {
          wx.redirectTo({ url: '/pages/order-list/order-list' });
        }, 1000);
        return;
      }
      this.setData({ submitting: false, cabinetIssueMessage: '' });
      const storeName = this.data.storeName || payload.storeName || '';
      wx.redirectTo({
        // 距离已在本页确认，下单探测通过后直接进入开柜页，省去中间二次确认弹窗。
        url: `/pages/command-result/command-result?mode=deposit&orderId=${encodeURIComponent(String(orderId))}&cabinetType=${this.data.cabinetType}&storeName=${encodeURIComponent(String(storeName))}&cabinetLatitude=${encodeURIComponent(String(payload.cabinetLatitude))}&cabinetLongitude=${encodeURIComponent(String(payload.cabinetLongitude))}&distanceConfirmed=1&userLatitude=${encodeURIComponent(String(locationCheck.userLocation.latitude))}&userLongitude=${encodeURIComponent(String(locationCheck.userLocation.longitude))}`,
      });
    } catch (e) {
      if (orderRequestStarted && isCabinetOnlineFailure(e)) {
        // 后端明确拒绝时订单未创建，刷新幂等键供重试；网络超时则沿用原幂等键避免重复建单。
        const nextKeys = isOrderTimeoutError(e) ? {} : createOrderKeys();
        this.setData({
          submitting: false,
          cabinetIssueMessage: CABINET_UNRESPONSIVE_MESSAGE,
          ...nextKeys,
        });
        this.loadSupportContacts();
        const shouldRetry = await this.promptCabinetRetry(CABINET_UNRESPONSIVE_MESSAGE);
        if (shouldRetry) {
          return this.confirmOrder();
        }
        return;
      }
      this.setData({ submitting: false });
      wx.showToast({ title: errorUtil.getMessage(e, '提交失败，请重试'), icon: 'none' });
    }
  },
}, 'confirm'));
