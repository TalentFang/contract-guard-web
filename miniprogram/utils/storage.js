// 安全读取本地存储：非小程序环境（如 Node 单测）退化为内存实现
const memory = {};

function hasWx() {
  return typeof wx !== 'undefined' && wx && typeof wx.getStorageSync === 'function';
}

function get(key, fallback) {
  try {
    if (hasWx()) {
      const value = wx.getStorageSync(key);
      if (value === '' || value === undefined || value === null) return fallback;
      return value;
    }
  } catch (e) {
    console.warn('[storage] get failed', key, e);
  }
  return Object.prototype.hasOwnProperty.call(memory, key) ? memory[key] : fallback;
}

function set(key, value) {
  memory[key] = value;
  try {
    if (hasWx()) wx.setStorageSync(key, value);
  } catch (e) {
    console.warn('[storage] set failed', key, e);
  }
}

function remove(key) {
  delete memory[key];
  try {
    if (hasWx() && typeof wx.removeStorageSync === 'function') wx.removeStorageSync(key);
  } catch (e) {
    console.warn('[storage] remove failed', key, e);
  }
}

function clearMemory() {
  Object.keys(memory).forEach(k => delete memory[k]);
}

module.exports = { get, set, remove, clearMemory };
