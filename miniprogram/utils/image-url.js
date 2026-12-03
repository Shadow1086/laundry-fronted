const env = require('../config/env');

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '0.0.0.0'];

function isLocalUrl(url) {
  const match = String(url || '').match(/^https?:\/\/([^/:?#]+)/i);
  if (!match) return false;
  return LOCAL_HOSTS.includes(match[1].toLowerCase());
}

function isLocalApiBase(apiBaseUrl) {
  return isLocalUrl(apiBaseUrl);
}

function resolveApiBaseUrl(overrideBaseUrl) {
  const base = String(overrideBaseUrl !== undefined ? overrideBaseUrl : (env && env.apiBaseUrl) || '').trim();
  return base.replace(/\/+$/, '');
}

function extractRawImageUrls(value) {
  if (Array.isArray(value)) {
    return value
      .filter((item) => typeof item === 'string')
      .map((item) => item.trim())
      .filter(Boolean);
  }
  if (typeof value === 'string') {
    return value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

// 规范化服务端图片地址并拦截历史无效地址（/test/** 或生产环境下的 localhost 地址）。
function normalizeImageUrl(raw, options) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/test/')) return '';

  const apiBaseUrl = resolveApiBaseUrl(options && options.apiBaseUrl);

  if (/^https?:\/\//i.test(trimmed)) {
    if (/^https?:\/\/[^/]+\/test\//i.test(trimmed)) {
      return '';
    }
    if (!isLocalApiBase(apiBaseUrl) && isLocalUrl(trimmed)) {
      return '';
    }
    return trimmed;
  }

  if (trimmed.startsWith('/uploads/')) {
    return apiBaseUrl ? `${apiBaseUrl}${trimmed}` : '';
  }

  return '';
}

function normalizeImageUrls(value, options) {
  const result = [];
  const seen = new Set();
  extractRawImageUrls(value).forEach((raw) => {
    const normalized = normalizeImageUrl(raw, options);
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    result.push(normalized);
  });
  return result;
}

module.exports = {
  normalizeImageUrl,
  normalizeImageUrls,
};
