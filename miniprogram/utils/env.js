// Mock 模式判定：优先读本地开关（首页可切），否则读 config.useMock
const config = require('../config.js');
const storage = require('./storage.js');

const MOCK_KEY = 'cg_mock_override';

function isMock() {
  const override = storage.get(MOCK_KEY, '');
  if (override === '1') return true;
  if (override === '0') return false;
  return !!config.useMock;
}

function setMock(on) {
  storage.set(MOCK_KEY, on ? '1' : '0');
}

module.exports = { isMock, setMock, MOCK_KEY };
