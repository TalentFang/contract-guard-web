// 部署期覆盖配置示例：复制为 miniprogram/config.override.js（该文件已 gitignore，不得提交到仓库）。
// 仅填写当前部署环境需要的字段，未填写字段沿用 config.js 默认值。
module.exports = {
  // 生产环境需使用微信后台配置过的 HTTPS 合法域名。
  // 注意：example.com 仅为占位示例，上线前必须替换为真实生产域名。
  // apiBase: 'https://api.example.com',
  // 客服微信号（按运营需要填写，避免将真实客服微信提交到公开仓库）
  // customerWechat: '',
  // purchaseNote: '本服务为虚拟数字服务，仅已解锁的完整报告数字内容不支持退款；购买前请确认需求。本服务由硅基小馆运营；如因我方原因未能交付解锁权益，请通过 904475094@qq.com 联系处理。',
  // 仅本地开发需要 wx-login 回落时开启（生产保持 false）
  // allowDevLoginFallback: false,
};
