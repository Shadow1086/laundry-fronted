// 订单关键节点一次性订阅消息模板（微信单次授权上限 3 条）：
// 1. 待付款提醒  2. 洗衣完成提醒  3. 返柜待取衣提醒
const PAYMENT_REMINDER_TEMPLATE_ID = 'PV8zj04HOaScXWDjwMXGv_L95nPxcOWXJa_UBVSIKSU';
const WASH_COMPLETED_TEMPLATE_ID = 'l54rxFKzFGjp1DzHXKxcQe5edwgRYYWknxqTip1bKFk';
const PENDING_PICKUP_TEMPLATE_ID = '795HT6kQSJyJhyKIvLfGkH_I4ApFmhUKj2cWZ0SDH6U';

const ORDER_TEMPLATE_IDS = [
  PAYMENT_REMINDER_TEMPLATE_ID,
  WASH_COMPLETED_TEMPLATE_ID,
  PENDING_PICKUP_TEMPLATE_ID,
];

const PAYMENT_AND_PICKUP_TEMPLATE_IDS = [
  PAYMENT_REMINDER_TEMPLATE_ID,
  WASH_COMPLETED_TEMPLATE_ID,
  PENDING_PICKUP_TEMPLATE_ID,
];

// 必须在用户点击事件（tap）的同步调用栈内直接调用，否则微信会报手势校验失败。
function requestPaymentAndPickupSubscribe() {
  return new Promise((resolve) => {
    if (typeof wx === 'undefined' || typeof wx.requestSubscribeMessage !== 'function') {
      resolve(null);
      return;
    }
    wx.requestSubscribeMessage({
      tmplIds: PAYMENT_AND_PICKUP_TEMPLATE_IDS,
      success: (res) => {
        console.log('[subscribe-message] authorization result', res);
        resolve(res);
      },
      fail: (error) => {
        console.warn('[subscribe-message] authorization failed', error);
        resolve(null);
      },
    });
  });
}

module.exports = {
  ORDER_TEMPLATE_IDS,
  PAYMENT_AND_PICKUP_TEMPLATE_IDS,
  PAYMENT_REMINDER_TEMPLATE_ID,
  WASH_COMPLETED_TEMPLATE_ID,
  PENDING_PICKUP_TEMPLATE_ID,
  requestPaymentAndPickupSubscribe,
};
