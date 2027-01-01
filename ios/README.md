# 星渡远程 iOS 主控预览版

支持目标为 iOS / iPadOS 16 及以上真机。SwiftUI 提供连接入口，WKWebView 加载你自己部署的星渡网页主控。需要带配套网页、证书受系统信任的 HTTPS 服务。不能直接接入默认自签证书的局域网共享。请只打开你管理或信任的域名。邀请中的 fp 不会替代系统证书验证。

## 第一次使用

先看 [iPhone 与 iPad 首次使用教程](first-use.html)。下载这个独立的 HTML 文件后可以离线打开。应用内也可从「首次使用 → 查看图文步骤、续签与排错」进入。教程包含三种签名工具、手机系统确认、远程连接和出门前的检查表。

建议先在电脑「设置 → 网络」填入能访问网页主控的 HTTPS 信令服务地址。回到首页选「自托管跨网 → 开启共享 → 复制邀请链接」，将完整邀请私下发送给自己。手机用 Safari 核对域名并试连，电脑端确认授权。试连成功后可按需安装 IPA。下载官网、默认自签证书局域网共享与安卓内置专网入口不可直接当作这个网页主控地址。

## 获取 IPA

- 下载 GitHub Release 中的 [Starferry-unsigned.ipa](https://github.com/agent-python/Starferry/releases/download/v1.5.5/Starferry-unsigned.ipa)。发布 vX.Y.Z 时 GitHub Actions 会在 macOS 上自动编译、校验并上传未签名 IPA。构建不需要 Apple 账号或证书。安装前请阅读[首次使用教程](https://starferry.bruceai.cn/ios-guide.html)。
- Mac 用户安装完整 Xcode 和 iPhoneOS SDK，在仓库根目录运行 bash ios/build.sh。脚本先运行邀请解析测试，再编译 arm64 并生成 build/ios/Starferry-unsigned.ipa。
- 这是个人设备测试用的未签名包，需要下一步签名。不要将账号密码或邀请提交到仓库。

## 选择一种安装和续签方式

三种工具均使用同一个未签名 IPA。由安装工具管理续签，星渡不读取 Apple 账号。请选择一种，避免多款工具同时管理同一个应用。以下路径尚待真机验证。

### SideStore（适合外出）

1. 按 [初始配置](https://docs.sidestore.io/docs/installation/prerequisites) 和 [安装指南](https://docs.sidestore.io/docs/installation/install) 用电脑完成首次安装和配对，妥善保管配对文件。先刷新 SideStore 自身。
2. 连接 Wi-Fi，开启 SideStore 所需的本地 VPN。在 My Apps 点 + 选择 IPA。检查首次手动刷新是否成功。
3. 后续刷新无需回家连接电脑，仍需 Wi-Fi 和本地 VPN。允许后台刷新，并在到期前检查 SideStore 和星渡的剩余时间。可选用[自建 Anisette 服务](https://docs.sidestore.io/docs/advanced/anisette)，无需为此专门部署阿里云。

### Sideloadly（Windows 或 Mac）

在 [Sideloadly](https://sideloadly.io/faq) 导入 IPA，选择设备，启用自动刷新并安装。保留后台服务，使用 USB 或已配置 Wi-Fi 同步的电脑。到期前确认设备已被识别并刷新成功。

### AltStore Classic（以 Windows 为例）

1. 按 [AltStore Classic 官方 Windows 步骤](https://faq.altstore.io/altstore-classic/how-to-install-altstore-windows) 安装 AltServer，USB 连接、信任设备、启用 Wi-Fi 同步并安装 AltStore Classic。按系统提示信任开发者并开启开发者模式。
2. 把解压后的 IPA 保存到手机的“文件”。在 AltStore Classic → My Apps → + 中选中它，按提示完成个人签名。
3. 让 AltServer 随 Windows 登录启动，允许 AltStore 后台刷新，定期保持同一 Wi-Fi 或通过 USB 连接电脑。首次建议手动点 Refresh All 确认剩余时间更新。出远门前检查两款应用的剩余时间。后台调度无法保证，超过 7 天未成功续签可能无法启动。AltStore 若已过期，通过 AltServer 覆盖重装 AltStore，再刷新星渡。
4. 阿里云上的星渡信令服务无法代替 AltServer。

## 可选的软件源与到期检查

官方软件源为 https://starferry.bruceai.cn/source.json 。GitHub Release 中的 source.json 只指向对应标签。维护者可在 Actions 中手动输入已有的发行版标签重新运行构建，工作流不会覆盖已有同名附件。独立托管时可在本地 Mac 构建后运行 `python3 ios/feed.py https://download.example.org/ios/`，使用实际域名，不能包含账号、邀请或密钥。

独立托管时请解压构建产物，把 Starferry-unsigned.ipa、Icon.png、source.json 放在同一个 HTTPS 目录。用 AltStore Classic 或 SideStore 的 Sources 添加该目录下的 source.json 地址，检查版本、下载和权限。Sideloadly 直接使用 IPA。发布新版前递增 Info.plist 的版本号和构建号。生成器只保留当前版本。软件源用于发现和下载版本，续签由安装工具独立完成。

星渡回到前台时尝试读取本机描述文件的到期时间，剩余两天内在首页提示。此信息仅供参考，不验证签名，也不发送后台通知。刷新后重新打开星渡，与安装工具中的有效期对照。若系统格式不支持，请以安装工具为准。

## 验收

先用 Safari 核对自托管网页可用。电脑开启跨网络共享，手机粘贴完整邀请，核对域名后申请连接，电脑批准。分别检查画面、触控、横屏和退出。退出后网页临时存储清空。切后台、锁屏可能中断连接。本版仅为主控，未验证真机音视频、文件下载和后台续签。
