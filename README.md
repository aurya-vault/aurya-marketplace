# 极光插件市场 · Aurya

[插件商店](https://plugins.aurya.cc) · [顾问 0.8.0](https://github.com/aurya-vault/aurya-marketplace/tree/advisor-v0.8.0/plugins/advisor) · [配置指南](https://github.com/aurya-vault/aurya-marketplace/blob/advisor-v0.8.0/plugins/advisor/SETUP.md)

**顾问（advisor）** 让你在需要第二意见时，用 `ask_advisor` 向另一个模型咨询。插件免费，支持自带模型端点和密钥，也可选择绑定星枢项目。自带端点不要求注册极光或 npm 账号。请安装 Git、Node.js 18 或更高版本，并使用支持插件市场的客户端。

## Codex

```sh
codex plugin marketplace add https://github.com/aurya-vault/aurya-marketplace.git
codex plugin add advisor@aurya
```

## Claude Code

```sh
claude plugin marketplace add https://github.com/aurya-vault/aurya-marketplace.git
claude plugin install advisor@aurya
```

首次添加市场后，安装其他插件只需执行对应的安装步骤。安装后新开会话。请让客户端按插件目录内的 `SETUP.md` 引导配置，或在插件目录运行 `node server/advisor.mjs --setup`。只在自己的本机配置页输入密钥，不要把密钥或带令牌的链接发给他人。

## 来源、许可与隐私

这是极光官方插件研发工作区导出的分发仓。默认分支仅维护索引与使用说明；每个版本标签只包含对应插件的运行文件、文档和许可，不包含研发历史。请按插件目录内的许可使用：[顾问采用 MIT](https://github.com/aurya-vault/aurya-marketplace/blob/advisor-v0.8.0/plugins/advisor/LICENSE)。插件授权不涵盖极光的商标或托管服务。

顾问会将问题和所选上下文发往你配置的服务，模型或托管服务可能另外收费。请避免发送敏感资料。默认只对话，启用只读模式可能读取项目文件。配置和令牌保存在本机，不要上传至此仓库或公开问题区。
