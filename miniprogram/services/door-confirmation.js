const UNCONFIRMED_MESSAGE = '开锁命令已发送，但设备未确认';

function readOutcome(value) {
  if (value && value.status) return value;
  if (value && value.result && value.result.status) return value.result;
  return null;
}

function isUnconfirmed(error) {
  const outcome = readOutcome(error);
  return (outcome && outcome.status === 'UNCONFIRMED')
    || String(error && error.message || '').includes(UNCONFIRMED_MESSAGE);
}

function askDoorOpened() {
  return new Promise((resolve) => {
    wx.showModal({
      title: '系统未确认柜门开启',
      content: '开锁命令已发送，但设备未确认。请确认柜门是否已经开启。',
      confirmText: '已开启',
      cancelText: '未开启',
      success: ({ confirm }) => resolve(Boolean(confirm)),
      fail: () => resolve(false),
    });
  });
}

async function contactSupport() {
  const wantsHelp = await new Promise((resolve) => {
    wx.showModal({
      title: '仍未确认柜门开启',
      content: '请勿重复操作，可拨打客服电话寻求帮助。',
      confirmText: '联系客服',
      cancelText: '稍后处理',
      success: ({ confirm }) => resolve(Boolean(confirm)),
      fail: () => resolve(false),
    });
  });
  if (!wantsHelp) return;
  await callSupport();
}

function normalizePhoneRecord(item) {
  const phone = String(item && (item.phone || item.phoneNumber || item.telephone || item.mobile || item.number) || '').trim();
  if (!phone) return null;
  const contactType = String(item && item.contactType || '').trim().toUpperCase();
  const serviceSiteId = item && item.serviceSiteId !== undefined && item.serviceSiteId !== null
    ? String(item.serviceSiteId)
    : '';
  const serviceSiteName = String(item && (item.serviceSiteName || item.siteName || item.storeName) || '').trim();
  const description = String(item && (item.description || item.name || item.title) || '').trim();
  const label = contactType === 'PLATFORM'
    ? (description || '平台客服')
    : (serviceSiteName || description || '门店客服');
  return {
    phone,
    contactType,
    serviceSiteId,
    serviceSiteName,
    description,
    label,
  };
}

function isNameMatched(contact, targetName) {
  const normalizedTarget = String(targetName || '').trim();
  if (!normalizedTarget) return false;
  const candidates = [contact.serviceSiteName, contact.description].filter(Boolean);
  return candidates.some((name) => (
    name === normalizedTarget
    || name.includes(normalizedTarget)
    || normalizedTarget.includes(name)
  ));
}

function dedupeContacts(contacts) {
  const seen = new Set();
  const result = [];
  contacts.forEach((item) => {
    if (!item || !item.phone || seen.has(item.phone)) return;
    seen.add(item.phone);
    result.push(item);
  });
  return result;
}

async function fetchServiceContacts() {
  const serviceConfigApi = require('../api/service-config');
  if (!serviceConfigApi || typeof serviceConfigApi.getServicePhones !== 'function') return [];
  const result = await serviceConfigApi.getServicePhones();
  const records = Array.isArray(result)
    ? result
    : (result && (result.phones || result.list || result.records)) || [];
  return records.map(normalizePhoneRecord).filter(Boolean);
}

// 优先返回当前门店电话，再兜底展示平台客服/其他门店电话，避免用户面对无标签号码盲选。
async function resolveSupportContacts(options = {}) {
  const targetSiteId = options.serviceSiteId !== undefined && options.serviceSiteId !== null
    ? String(options.serviceSiteId).trim()
    : '';
  const targetSiteName = String(options.serviceSiteName || '').trim();
  const targetStoreName = String(options.storeName || '').trim();
  const directPhone = String(options.serviceSitePhone || '').trim();

  let remoteContacts = [];
  let fetchFailed = false;
  try {
    remoteContacts = await fetchServiceContacts();
  } catch (error) {
    fetchFailed = true;
  }

  const ordered = [];
  if (directPhone) {
    ordered.push({
      phone: directPhone,
      contactType: 'SITE',
      serviceSiteId: targetSiteId,
      serviceSiteName: targetSiteName || targetStoreName,
      description: '',
      label: targetSiteName || targetStoreName || '当前门店电话',
      isStoreMatch: true,
    });
  }

  const matchedSites = remoteContacts
    .filter((item) => item.contactType !== 'PLATFORM')
    .filter((item) => (
      (targetSiteId && item.serviceSiteId === targetSiteId)
      || isNameMatched(item, targetSiteName)
      || isNameMatched(item, targetStoreName)
    ))
    .map((item) => ({ ...item, isStoreMatch: true }));

  const platformContacts = remoteContacts.filter((item) => item.contactType === 'PLATFORM');
  const otherContacts = remoteContacts.filter((item) => (
    !matchedSites.some((matched) => matched.phone === item.phone)
    && !platformContacts.some((platform) => platform.phone === item.phone)
  ));

  const contacts = dedupeContacts([
    ...ordered,
    ...matchedSites,
    ...(matchedSites.length || ordered.length ? platformContacts : [...otherContacts, ...platformContacts]),
  ]);

  return {
    primary: contacts[0] || null,
    contacts,
    fetchFailed,
  };
}

function dialPhone(phone) {
  const number = String(phone || '').trim();
  if (!number) return;
  wx.makePhoneCall({
    phoneNumber: number,
    fail: (error) => {
      if (!/cancel/i.test(String(error && error.errMsg || ''))) {
        wx.showToast({ title: '拨号失败，请稍后重试', icon: 'none' });
      }
    },
  });
}

async function callSupport(options = {}) {
  const directPhone = typeof options === 'string'
    ? options.trim()
    : String(options && options.phone || '').trim();
  if (directPhone) {
    dialPhone(directPhone);
    return;
  }

  const { primary, contacts, fetchFailed } = await resolveSupportContacts(options || {});
  if (!contacts.length) {
    wx.showToast({
      title: fetchFailed ? '客服电话暂不可用，请稍后重试' : '客服电话暂未配置',
      icon: 'none',
    });
    return;
  }

  if (contacts.length === 1 || (options && options.preferPrimary && primary && primary.isStoreMatch)) {
    dialPhone(primary.phone);
    return;
  }

  const index = await new Promise((resolve) => {
    wx.showActionSheet({
      itemList: contacts.map((item) => `${item.label} ${item.phone}`),
      success: ({ tapIndex }) => resolve(tapIndex),
      fail: () => resolve(-1),
    });
  });
  if (index < 0 || !contacts[index]) return;
  dialPhone(contacts[index].phone);
}

async function runDoorConfirmation({ send, confirmOpened }) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let outcome;
    try {
      const result = await send();
      if (result === false) throw new Error('MQTT 消息发送失败，开柜指令未发送');
      outcome = readOutcome(result);
    } catch (error) {
      outcome = readOutcome(error);
      if (!isUnconfirmed(error) && !outcome) throw error;
    }

    if (!outcome || outcome.status === 'ACKNOWLEDGED') return 'acknowledged';
    if (outcome.status !== 'UNCONFIRMED') {
      if (attempt === 1) {
        await contactSupport();
        return 'support';
      }
      throw new Error(outcome.message || '开柜指令发送失败，请稍后重试');
    }
    if (await askDoorOpened()) {
      await confirmOpened(outcome);
      return 'user-confirmed';
    }
    if (attempt === 1) {
      await contactSupport();
      return 'support';
    }
  }
  return 'support';
}

module.exports = {
  callSupport,
  dialPhone,
  resolveSupportContacts,
  runDoorConfirmation,
};
