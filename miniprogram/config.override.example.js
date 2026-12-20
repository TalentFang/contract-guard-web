// 部署期覆盖配置示例：复制为 miniprogram/config.override.js（该文件已 gitignore，不得提交到仓库）。
// 仅填写当前部署环境需要的字段，未填写字段沿用 config.js 默认值。
module.exports = {
  // 生产环境必须使用微信后台配置过的 HTTPS 合法域名（生产默认占位地址为 https://api.example.com，非 localhost）
  // apiBase: 'https://api.expedite.cn',
  // 生产环境 dev 登录兜底默认 false，切勿在生产开启
  // allowDevLoginFallback: false,
  // 客服微信号（按运营需要填写，避免将真实客服微信提交到公开仓库）
  // customerWechat: '',
  // purchaseNote: '添加客服微信，说明「合同审查」并获取兑换码；本小程序不直接收款、不保存支付信息。',
};
