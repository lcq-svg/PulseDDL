# PulseDDL for macOS (M4 / Apple Silicon)

极简 AI 语音提醒与 DDL 管理桌面应用，支持 **macOS 原生通知中心联动**、**Apple 日历同步**、**六家大模型 API 切换** 与 **GitHub Releases 自动迭代更新**。

## 1. 推送到你的 GitHub 并自动生成 M4 安装包（推荐）

1. 在 GitHub 新建一个仓库（例如 `PulseDDL`）。
2. 把 `package.json` 中的 `YOUR_GITHUB_USERNAME` 改成你的 GitHub 用户名。
3. 在本文件夹打开终端运行：

```bash
git init
git add .
git commit -m "init PulseDDL macOS v1.0.0"
git branch -M main
git remote add origin https://github.com/你的用户名/PulseDDL.git
git push -u origin main
git tag v1.0.0
git push origin v1.0.0
```

推送标签 `v1.0.0` 后，GitHub Actions 会自动在 Apple Silicon (`macos-14`) 环境中构建并发布 `.dmg` 和 `.zip` 到你的 **GitHub Releases** 页面，直接下载安装即可。

## 2. 以后如何迭代自动更新（无需手动卸载重装）

修改代码后，只需升级版本号并推送新标签：

```bash
npm version patch   # 例如 1.0.0 -> 1.0.1
git push && git push --tags
```

GitHub Actions 会自动发布新版本；你电脑上的 PulseDDL 打开后会自动检测并在后台下载更新，重启即可无缝升级，数据完全保留。

## 3. 在 M4 MacBook Air 本地直接运行或打包

```bash
npm install
npm start          # 本地直接启动桌面端
npm run dist:mac   # 本地直接生成 dist/PulseDDL-1.0.0-arm64.dmg
```

## 4. 彻底干净卸载（零残留）

如果以后需要卸载，在终端执行项目自带的清理脚本即可删除程序本体及 `~/Library` 下的全部缓存与配置：

```bash
bash scripts/uninstall-mac.sh
```
