# 星渡远程开发记录

本项目从空仓库创建。目标是让 Windows 电脑和手机、平板、电脑在双方知情同意的情况下进行远程协作和游戏串流。名称、图标、协议、界面和软件独立实现，与网易没有隶属关系。

参考 [网易产品介绍和更新说明](https://apps.apple.com/cn/app/id1642306791) 的场景分类。验收以实际可运行的路径为准。设备、网络、系统驱动和外部服务的依赖会单独标记。

## 路线

1. 桌面程序、本机离线体验、可禁用的共享服务和单次邀请。只对明确选择的网卡提供接入。每次都要本机确认。
2. WebRTC 音视频和控制通道。画质、编码、实时指标、多屏、静音、全屏、小窗、按键和多点触控。
3. 有权限约束的剪贴板、文件收发、聊天、标注和主控端录制。支持按会话撤权、结束即清理。
4. 设备管理、收藏、唤醒、历史、安全锁、自托管跨网信令与 ICE 配置。无第三方账号和默认云服务。
5. Windows 免安装包、自动化验收、长连接测试、性能和安全复核。测试仅使用回环网络、合成画面和隔离的应用数据。

## 技术依据

- [Electron 安全建议](https://www.electronjs.org/docs/latest/tutorial/security) 和 [会话权限、屏幕捕获接口](https://www.electronjs.org/docs/latest/api/session)
- [WebRTC 发流参数](https://developer.mozilla.org/en-US/docs/Web/API/RTCRtpSender/setParameters)
- [Windows SendInput 及其权限限制](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendinput)

测试不安装驱动、不改防火墙、不设置开机启动、不进行公网部署、不在用户实际桌面注入按键。产品默认禁止无人确认连接，用户可随时暂停或终止共享。
