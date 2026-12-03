const { request } = require('../utils/request');
const env = require('../config/env');

function getMe() {
  return request({ url: `${env.apiBaseUrl}/api/miniapp/user/me`, method: 'GET' });
}

function updateMe(payload) {
  return request({ url: `${env.apiBaseUrl}/api/miniapp/user/me`, method: 'PATCH', data: payload });
}

function updateNewAccountNickname(nickname) {
  return request({
    url: `${env.apiBaseUrl}/api/miniapp/user/me/nickName`,
    method: 'PATCH',
    data: JSON.stringify(String(nickname || '').trim()),
    header: { 'content-type': 'application/json' },
  });
}

module.exports = { getMe, updateMe, updateNewAccountNickname };
