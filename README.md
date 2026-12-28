# BOSS自动投递浏览器

独立仓库：<https://github.com/shanhai-meng/boss-auto-apply>

当前版本：**v6.2.0**

## 一条命令安装或更新（macOS / Linux）

```bash
bash <(curl -fsSL 'https://aka.doubaocdn.com/s/EdKvMQygUd' || curl -fsSL 'https://raw.githubusercontent.com/shanhai-meng/boss-auto-apply/main/bootstrap.sh' || curl -fsSL 'https://cdn.jsdelivr.net/gh/shanhai-meng/boss-auto-apply@main/bootstrap.sh')
```

安装完成后会自动打开 **BOSS自动投递浏览器**（独立的浏览器配置，不影响日常浏览器），并打开BOSS 职位页。首次使用在页面里登录一次即可，之后会记住登录状态。

以后启动：双击 `~/Applications/BOSS自动投递浏览器.app`（或 `~/Applications/BOSS自动投递浏览器.command`）。

## 版本更新

扩展悬浮窗标题栏右上角有像素风 **「检测更新」** 按钮：

1. 点击 **检测更新**，从本仓库 `version.json` 读取最新版本（GitHub Raw → jsDelivr → GitHub API 兜底）。
2. 已是最新会提示 `当前已是最新版本 v6.2.0`。
3. 发现新版本时，日志显示版本号、更新说明和仓库地址，按钮变成 **「复制更新命令」**。
4. 再点一次复制更新命令，到终端粘贴执行。
5. 如果浏览器正在运行，安装脚本会提示完全退出（Mac 按 ⌘Q），重新打开「BOSS自动投递浏览器」即可加载新版本，登录状态和配置都会保留。

## 说明

- 独立安装目录：macOS 为 `~/Library/Application Support/AutoApplyBOSS`。
- 页面防呆：需要在 BOSS「职位」页（`https://www.zhipin.com/web/geek/jobs`，不锁查询参数）才能开始投递。
- 扩展源码在本仓库的 `extension/` 目录；安装包（macOS / Windows 脚本）在 Releases 之外随仓库根目录提供。
- Windows 脚本（`install.ps1` / `install.bat`）尚未在 Windows 实机验证。
