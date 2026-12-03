const deviceCommandApi = require('../../api/device-command');
const orderApi = require('../../api/order');
const authService = require('../../services/auth-service');
const locationService = require('../../services/location-service');
const doorConfirmation = require('../../services/door-confirmation');
const errorUtil = require('../../utils/error');
const { ROLE } = require('../../constants/role');

function friendlyFailureMessage(status, message, networkFailure) {
  if (networkFailure) return '网络连接中断，暂未收到柜机开锁回执。';
  if (status === 'UNCONFIRMED' || message.includes('开锁命令已发送，但设备未确认')) {
    return '开锁指令已发送，但暂未收到柜机回执。';
  }
  if (/次数已用尽/.test(message)) {
    return '该格口多次开锁均未成功，未存入衣物不会产生费用。';
  }
  if (status === 'DEVICE_FAILED' || /设备明确返回开锁失败/.test(message)) {
    return '柜机暂时未能打开格口，您可以再试一次。';
  }
  if (/MQTT/i.test(message)) {
    return '开柜指令暂未送达柜机，请稍后再试一次。';
  }
  return message;
}

function failureState(error, mode = 'deposit') {
  const result = error && error.result;
  const status = String(result && result.status || '').toUpperCase();
  const rawMessage = String(error && (error.message || error.errMsg) || '暂时无法开柜，请稍后重试');
  const networkFailure = /request:fail|timeout|network|网络|超时/i.test(rawMessage);
  const unconfirmed = status === 'UNCONFIRMED'
    || (!status && (networkFailure || rawMessage.includes('开锁命令已发送，但设备未确认')));
  const retryExhausted = /次数已用尽/.test(rawMessage);
  const nonRetryable = /订单不存在|已取消|已完成|无权|权限|登录|订单状态|不允许|缺少订单|请从订单详情/.test(rawMessage);
  const canRetry = !retryExhausted && !nonRetryable;
  const failureKind = unconfirmed
    ? 'unconfirmed'
    : (retryExhausted ? 'exhausted' : (nonRetryable ? 'blocked' : 'retryable'));
  const errorTitle = unconfirmed
    ? '请先检查柜门是否已弹开'
    : (retryExhausted ? '多次开柜仍未成功' : (nonRetryable ? '当前无法开柜' : '本次开柜未成功'));
  const errorNote = unconfirmed
    ? '请先观察眼前柜门。若柜门已弹开，请直接点击“柜门已打开，继续”；确认未开再重试。'
    : (retryExhausted
      ? '该格口可能存在故障，建议拨打下方门店电话处理，或取消本次订单后更换柜机。'
      : (nonRetryable
        ? '请查看订单当前状态，或联系下方门店电话协助处理。'
        : '订单已创建，未存入衣物不会扣费。您可以再试一次，或取消当前订单。'));
  const canCancelOrder = mode === 'deposit' && (failureKind === 'retryable' || failureKind === 'exhausted');

  return {
    stage: 'error-open',
    failureKind,
    errorTitle,
    errorMsg: friendlyFailureMessage(status, rawMessage, networkFailure),
    errorNote,
    unconfirmed,
    canRetry,
    canCancelOrder,
    cabinetOperationId: result && (result.cabinetOperationId || result.operationId) || '',
  };
}

// 待确认结果不能作为开柜成功；仅已确认的指令或用户现场确认后进入后续流程。
Page({
  data: {
    stage: 'opening',
    failureKind: '',
    cabinetType: 'small',
    mode: 'deposit',
    orderId: '',
    orderNo: '',
    compartmentNo: '',
    storeName: '',
    serviceSiteName: '',
    serviceSitePhone: '',
    supportContacts: [],
    supportLoading: false,
    errorMsg: '',
    errorTitle: '暂时无法开柜',
    errorNote: '',
    canRetry: true,
    canCancelOrder: false,
    unconfirmed: false,
    cabinetOperationId: '',
    confirmingOpened: false,
    doorOpenedConfirmed: false,
    retrying: false,
    cancelling: false,
    confirming: false,
    contacting: false,
    cabinetLatitude: '',
    cabinetLongitude: '',
    userLatitude: '',
    userLongitude: '',
    distanceConfirmed: false,
    skipDistanceCheck: false,
  },

  onLoad(options = {}) {
    // onLoad 会直接下发开柜指令，未登录必须先拦住。
    if (!authService.requireLogin()) return;
    if (!options.orderId || ['undefined', 'null'].includes(String(options.orderId))) {
      wx.showToast({ title: '缺少订单信息', icon: 'none' });
      this.setData(failureState(new Error('缺少订单信息，请返回订单列表重新进入'), 'deposit'));
      this._loadOrderAndSupport();
      return;
    }
    const cabinetType = String(options.cabinetType || 'small').toLowerCase();
    const mode = options.mode === 'pickup' ? 'pickup' : 'deposit';
    const decodeParam = (value) => {
      if (!value) return '';
      try { return decodeURIComponent(String(value)); } catch (e) { return String(value); }
    };
    this.setData({
      orderId: options.orderId,
      cabinetType: ['small', 'large'].includes(cabinetType) ? cabinetType : 'small',
      mode,
      storeName: decodeParam(options.storeName),
      serviceSiteName: decodeParam(options.serviceSiteName),
      serviceSitePhone: decodeParam(options.serviceSitePhone),
      cabinetLatitude: options.cabinetLatitude || '',
      cabinetLongitude: options.cabinetLongitude || '',
      userLatitude: options.userLatitude || '',
      userLongitude: options.userLongitude || '',
      distanceConfirmed: options.distanceConfirmed === '1',
      skipDistanceCheck: options.skipDistanceCheck === '1',
    });
    this._openDoor();
  },

  async _loadOrderAndSupport() {
    if (this._supportLoading) return;
    this._supportLoading = true;
    this.setData({ supportLoading: true });
    let serviceSiteName = this.data.serviceSiteName || '';
    let serviceSitePhone = this.data.serviceSitePhone || '';
    let storeName = this.data.storeName || '';
    let orderNo = this.data.orderNo || '';
    let compartmentNo = this.data.compartmentNo || '';
    try {
      if (this.data.orderId && orderApi && typeof orderApi.getOrderById === 'function') {
        try {
          const detail = await orderApi.getOrderById(this.data.orderId);
          if (detail && typeof detail === 'object') {
            orderNo = detail.orderNo || orderNo;
            if (detail.depositCompartmentNo !== undefined && detail.depositCompartmentNo !== null) {
              compartmentNo = String(detail.depositCompartmentNo);
            }
            storeName = detail.cabinetName || detail.storeName || storeName;
            serviceSiteName = detail.serviceSiteName || serviceSiteName;
            serviceSitePhone = detail.serviceSitePhone || serviceSitePhone;
          }
        } catch (error) {
          // 订单详情加载失败不影响兜底拉取公共客服电话。
        }
      }
      let contacts = [];
      if (doorConfirmation && typeof doorConfirmation.resolveSupportContacts === 'function') {
        const resolved = await doorConfirmation.resolveSupportContacts({
          serviceSiteName,
          serviceSitePhone,
          storeName,
        });
        contacts = resolved.contacts || [];
      } else if (serviceSitePhone) {
        contacts = [{
          phone: serviceSitePhone,
          label: serviceSiteName || storeName || '当前门店电话',
          isStoreMatch: true,
        }];
      }
      this.setData({
        orderNo,
        compartmentNo,
        storeName,
        serviceSiteName,
        serviceSitePhone,
        supportContacts: contacts,
      });
    } finally {
      this._supportLoading = false;
      this.setData({ supportLoading: false });
    }
  },

  async _openDoor() {
    if (this._opening || this.data.confirmingOpened || this.data.cancelling) return;
    this._opening = true;
    this.setData({
      stage: 'opening',
      failureKind: '',
      retrying: true,
      errorMsg: '',
      errorNote: '',
      unconfirmed: false,
      canCancelOrder: false,
      cabinetOperationId: '',
      doorOpenedConfirmed: false,
    });
    try {
      if (this.data.mode === 'pickup') throw new Error('请从订单详情发起取衣开柜');
      let locationCheck = null;
      if (!this.data.skipDistanceCheck) {
        const hasConfirmedLocation = this.data.distanceConfirmed
          && locationService.isValidCoordinate(this.data.userLatitude, this.data.userLongitude);
        locationCheck = hasConfirmedLocation
          ? {
            allowed: true,
            userLocation: {
              latitude: Number(this.data.userLatitude),
              longitude: Number(this.data.userLongitude),
            },
          }
          : await locationService.checkCurrentDistance({
            latitude: this.data.cabinetLatitude,
            longitude: this.data.cabinetLongitude,
          });
        if (!locationCheck.allowed) {
          if (locationCheck.reason !== 'too-far') {
            throw new Error('柜机位置暂不可用，无法确认距离');
          }
          const shouldOpen = await new Promise((resolve) => {
            wx.showModal({
              title: '距离提示',
              content: `当前距离柜机约 ${Math.round(Number(locationCheck.distanceMeters))} 米，距离过远，请检查附近柜机并确认是否开柜。`,
              confirmText: '确认开柜',
              cancelText: '返回',
              success: ({ confirm }) => resolve(confirm),
              fail: () => resolve(false),
            });
          });
          if (!shouldOpen) {
            this.setData({
              stage: 'idle',
              failureKind: 'idle',
              errorTitle: '本次未发起开柜',
              errorMsg: '请到达订单对应柜机后，再尝试开柜。',
              errorNote: '订单已保留，您到达柜机旁后可直接点击“重新开柜”，也可先取消订单。',
              canRetry: true,
              canCancelOrder: this.data.mode === 'deposit',
            });
            this._loadOrderAndSupport();
            return;
          }
        }
        // 本次开柜流程已经完成距离确认，失败重试时沿用本次定位结果。
        this.setData({
          distanceConfirmed: true,
          userLatitude: locationCheck.userLocation.latitude,
          userLongitude: locationCheck.userLocation.longitude,
        });
      }
      const commandPayload = {
        orderId: this.data.orderId,
        action: 'open',
        cabinetType: this.data.cabinetType,
      };
      if (locationCheck && locationCheck.userLocation) {
        commandPayload.userLatitude = locationCheck.userLocation.latitude;
        commandPayload.userLongitude = locationCheck.userLocation.longitude;
      }
      const result = await deviceCommandApi.sendDeviceCommand(commandPayload);
      if (!result || result.status !== 'ACKNOWLEDGED') {
        const error = new Error(result && result.message || '暂未获取设备开柜确认，请检查柜门或联系客服');
        error.result = result || { status: 'UNCONFIRMED' };
        throw error;
      }
      this.setData({ stage: 'confirm-close', cabinetOperationId: result.cabinetOperationId || '' });
      this._loadOrderAndSupport();
    } catch (e) {
      this.setData(failureState(e, this.data.mode));
      this._loadOrderAndSupport();
    } finally {
      this._opening = false;
      this.setData({ retrying: false });
    }
  },

  async retryOpen() {
    if (!this.data.orderId || !this.data.canRetry || this._opening || this._retryPrompt || this.data.confirmingOpened || this.data.cancelling) return;
    if (this.data.unconfirmed) {
      this._retryPrompt = true;
      const confirmed = await new Promise((resolve) => wx.showModal({
        title: '确认柜门未打开',
        content: '请先检查眼前柜门。只有柜门确实未弹开时，才需要再次发送开柜指令。',
        confirmText: '未打开，重试',
        cancelText: '返回检查',
        success: ({ confirm }) => resolve(Boolean(confirm)),
        fail: () => resolve(false),
      }));
      this._retryPrompt = false;
      if (!confirmed) return;
    }
    await this._openDoor();
  },

  confirmOpened() {
    if (this._opening || this._retryPrompt || this.data.confirmingOpened || !this.data.unconfirmed || !this.data.cabinetOperationId) return;
    this.setData({ confirmingOpened: true });
    deviceCommandApi.confirmDepositOpened(this.data.orderId, this.data.cabinetOperationId)
      .then(() => {
        this.setData({ stage: 'confirm-close', confirmingOpened: false, unconfirmed: false, doorOpenedConfirmed: true });
        this._loadOrderAndSupport();
      })
      .catch((error) => {
        this.setData({ confirmingOpened: false });
        wx.showToast({ title: error.message || '确认失败，请重试', icon: 'none' });
      });
  },

  doorNotOpened() {
    if (this.data.stage !== 'confirm-close' || this.data.confirming) return;
    // 后端在收到开锁 ACK 后已推进订单状态，不能再诱导用户重试开柜（再次调用必报错）。
    this.setData({
      stage: 'error-open',
      failureKind: 'acknowledged-not-opened',
      errorTitle: '请联系门店核对柜门',
      errorMsg: '系统已收到开锁成功信号，无法再次远程重开。',
      errorNote: '请先核对眼前格口号；若柜门确实未弹开，请直接拨打下方门店电话远程协助处理。',
      unconfirmed: false,
      canRetry: false,
      canCancelOrder: false,
    });
    this._loadOrderAndSupport();
  },

  async cancelCurrentOrder() {
    if (!this.data.orderId || !this.data.canCancelOrder || this._opening || this.data.cancelling || this.data.confirmingOpened) return;
    const confirmed = await new Promise((resolve) => wx.showModal({
      title: '确认取消订单',
      content: '取消后本次订单将失效，未存入衣物不会产生费用。确定取消吗？',
      confirmText: '确认取消',
      confirmColor: '#a33b45',
      cancelText: '暂不取消',
      success: ({ confirm }) => resolve(Boolean(confirm)),
      fail: () => resolve(false),
    }));
    if (!confirmed) return;

    const user = typeof authService.getCurrentUser === 'function' ? (authService.getCurrentUser() || {}) : {};
    const userId = user.id || user.accountId || user.userId;
    if (!userId) {
      wx.showToast({ title: '用户信息不完整，请前往订单详情取消', icon: 'none' });
      return;
    }
    if (!orderApi || typeof orderApi.cancelOrder !== 'function') {
      wx.showToast({ title: '取消功能暂不可用，请前往订单详情操作', icon: 'none' });
      return;
    }

    this.setData({ cancelling: true });
    const requestId = `cancel-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    try {
      await orderApi.cancelOrder({
        orderId: this.data.orderId,
        userId,
        reason: '开柜失败用户主动取消',
        requestId,
      }, requestId);
      wx.showToast({ title: '订单已取消', icon: 'success' });
      this.setData({
        stage: 'cancelled',
        cancelling: false,
        canRetry: false,
        canCancelOrder: false,
      });
    } catch (error) {
      this.setData({ cancelling: false });
      const getMessage = errorUtil && typeof errorUtil.getMessage === 'function'
        ? errorUtil.getMessage
        : (err, fallback) => (err && err.message) || fallback;
      wx.showToast({ title: getMessage(error, '取消失败，请前往订单详情重试'), icon: 'none' });
    }
  },

  confirmClose() {
    if (this.data.stage !== 'confirm-close' || this.data.confirming) return;
    this.setData({ stage: 'done', confirming: false });
  },

  doorNotClosed() {
    // 门没有成功关上 → 退回到 confirm-close 再给一次机会
    wx.showModal({
      title: '请关闭柜门',
      content: `请确认衣物已${this.data.mode === 'pickup' ? '取出' : '放入'}并将柜门关好后，再点击“已关闭”。`,
      showCancel: false,
      confirmText: '好的',
    });
  },

  dialSupportPhone(event) {
    const phone = String(event && event.currentTarget && event.currentTarget.dataset && event.currentTarget.dataset.phone || '').trim();
    if (phone && doorConfirmation && typeof doorConfirmation.dialPhone === 'function') {
      doorConfirmation.dialPhone(phone);
      return;
    }
    this.goContactService();
  },

  async goContactService() {
    if (this.data.contacting) return;
    this.setData({ contacting: true });
    try {
      const primary = Array.isArray(this.data.supportContacts) && this.data.supportContacts[0];
      if (primary && primary.isStoreMatch && doorConfirmation && typeof doorConfirmation.dialPhone === 'function') {
        doorConfirmation.dialPhone(primary.phone);
        return;
      }
      if (doorConfirmation && typeof doorConfirmation.callSupport === 'function') {
        await doorConfirmation.callSupport({
          serviceSiteName: this.data.serviceSiteName,
          serviceSitePhone: this.data.serviceSitePhone,
          storeName: this.data.storeName,
          preferPrimary: true,
        });
      }
    } finally {
      this.setData({ contacting: false });
    }
  },

  goReorder() {
    wx.reLaunch({ url: '/pages/order-create/index' });
  },

  goOrderDetail() {
    if (!this.data.orderId) return this.goOrders();
    wx.navigateTo({ url: `/pages/order-detail/order-detail?orderId=${encodeURIComponent(this.data.orderId)}&view=customer` });
  },

  goHome() {
    const role = authService.getRole();
    const workHome = {
      [ROLE.MANAGER]: '/pages/area-manager/index',
      [ROLE.STAFF]: '/pages/laundry-staff/index',
      [ROLE.ADMIN]: '/pages/admin-entry/index',
    }[role];
    if (workHome) return wx.reLaunch({ url: workHome });
    wx.switchTab({ url: '/pages/home/index' });
  },

  goOrders() {
    if (authService.getRole() !== ROLE.USER) return this.goHome();
    wx.navigateTo({ url: '/pages/order-list/order-list' });
  },
});
