# 星渡远程 · Starferry

[下载 1.5.5](https://github.com/agent-python/Starferry/releases/tag/v1.5.5) · [官网](https://starferry.bruceai.cn/) · [iOS 初次使用](ios/README.md) · [开源许可](LICENSE)

[Code signing policy](SIGNING.md) · [隐私政策 / Privacy policy](PRIVACY.md) · [Windows 自动构建](https://github.com/agent-python/Starferry/actions/workflows/windows.yml)

供双方明确授权的桌面访问、游戏串流和文件协作使用。Windows x64 客户端可以发起或接受连接。现代浏览器可以发起连接，部署自管服务后还可作为临时共享端。

[图文手册](docs/使用手册.md) · [安卓手机和电视](docs/安卓主控.md) · [Mac 与 Linux](docs/其他桌面平台.md) · [轻协助](docs/轻协助.md) · [功能与限制](docs/功能与限制.md) · [跨网部署](docs/自托管.md) · [验证与迭代](docs/迭代记录.md) · [开发路线](docs/PLAN.md)

![星渡远程 Windows 首页](docs/images/home.png)

## 1.5.5 安装与更新

- Windows 首次运行优先选 MSI。后续在应用里检查并确认安装。无 Windows 发布者签名，应用内更新另行验证官方清单签名。便携版与离线升级工具保留。
- 安卓按原渠道覆盖安装。设备页的“版本更新”支持手动检查和可关闭的自动检查。检查不会静默安装。
- iPhone 与 iPad 见 [首次使用](ios/first-use.html)，也可在应用内打开。使用自己的账户签名并定期刷新。
- 发布说明见 [构建与验证](docs/更新发布.md)。官网需要单独发布清单和资源。

## 便携版与手机操控

从官网或发行版选择相应平台的附件。已使用 1.5.2 至 1.5.4 的 Windows 电脑可下载 **Starferry-Upgrade-x64-to-1.5.5.exe**，从原来的完整文件生成新版目录。首次使用可下载完整 7z 或 ZIP。Windows 程序及升级工具均未签名，运行前请从可信来源核对 SHA-256。安卓请选择原来那款应用覆盖安装，保留应用数据。

手机默认使用“仅移动”模式、独立左右键与滚轮。可查看两端显示器、实际视频分辨率和帧率，保存单台电脑的画面与触控偏好。授权控制时，可调整对方星渡主窗口，申请 5 分钟隐私屏或重启。Windows 支持选择系统已有的独立虚拟显示器。外出时可事先授权另一台开机的家用电脑代发一次唤醒包。详见[使用手册](docs/使用手册.md)。

- 在电脑上开启「手机流量远控」。关掉手机 Wi-Fi 后入网，先测试，再申请控制。需要外出重连时，批准一个显示器并选择授权时长。
- 在手机「画面与声音」中点「出门检查」。断开一次，从首页「外出访问」重连，再检查画面并实际试用触控板。
- 安卓专网版保留原登录后，可点「连接专网并重连」。切网时请将应用留在前台。恢复原会话或找回原申请不会延长授权时间。

## 立即体验

拿到整个 `release-1.5.5` 目录时，双击 **从这里开始.html** 可选择平台、打开手册、核对包的大小和 SHA-256。已解压的程序可以直接从相应目录启动。

仅拿到 Windows 压缩包时，完整解压 `Starferry-Windows-x64-1.5.5.zip`，进入“星渡远程”文件夹，打开 **星渡远程.exe**。无需安装。请在可信来源核对发行校验值。当前为未签名的 Windows x64 构建。

Windows 完整版随附 Electron、内置专网组件、使用手册和两款安卓应用。标准版 APK 使用系统 WebView，专网版另带两个处理器架构的网络库。离线升级包能复用旧版中相同的内容，仍需给生成的完整新版预留 500 MB。请在家中更新电脑，退出旧程序会结束共享和外出授权。

- 一台设备可先打开“体验桌面”，或使用“使用指南 → 本机自检”。
- 同一局域网内，被控端开启共享并私下发送完整邀请链接。主控端选择连接方式并申请，被控端核对联系人和权限后允许。手机可以扫描邀请二维码。
- 如果批准后提示没有取得直连地址，先在两端运行“本机自检”，再确认网卡与默认网关。部分无默认路由的网段能发现设备，浏览器却无法建立视频。可把两端接到同一台可信路由器。
- Windows 被控端可以随时用悬浮条暂停、结束。系统允许注册时，`Ctrl + Shift + F12` 紧急关闭共享。
- 在家里电脑点 **手机流量远控**。安卓专网版点“启用内置专网”，安卓标准版和 iPhone 先安装 Tailscale。两端登录同一 Tailscale 账号。先关 Wi-Fi 用流量试连，离开前在电脑授权“外出访问”。安卓扫码后点**测试连接**，再申请控制。iPhone 可选**iPhone / 浏览器**，需专网 DNS 与 HTTPS，签发证书会公开完整域名。详见[图文手册](docs/使用手册.md)。若要自建服务，可使用独立的 `Starferry-Relay-1.5.5.zip` 和自己管理的可信服务。

Windows 完整包内的“安卓手机”文件夹含两种 APK。连接前在“手机流量远控”选择“定位专网版 APK”或“定位标准版 APK”，程序会检查文件后在资源管理器中选中它。请用数据线复制到自己的手机，核对来源再安装。

已批准但没收到新画面时，打开“画面与声音”。可点“切换到兼容通道”，已在该通道时可“刷新远程画面”。回到前台或换网后，看到新画面再操作。点延迟数字可查看近期诊断和自动恢复记录。兼容通道在两端支持时可使用 H.264，常规上限 1080p 30 帧。720p 60 帧为可选尝试，受采集、编解码与网络限制。

不要将临时邀请、验证码、配对凭据、注册密钥、真实桌面内容或用户文件提交到仓库。设备码只用于定位。普通连接逐次确认。主人可对同一专网手机保留限时返回权限，锁屏或关闭共享即失效。

另有独立的轻协助端。解压 `Starferry-Assist-Windows-x64-1.5.5.zip`，双击 **星渡轻协助.exe**，在浏览器中选择网卡并手动开启。只提供局域网观看和协作，不接收系统键鼠。macOS 与 Linux 预览构建未实机验证。

安卓 14 及以上的 ARM64 或 x86_64 手机，可用内置专网的 `Starferry-Android-Private-1.5.5-preview.1.apk`。安卓 9 及以上的手机、平板和 Android TV 可用标准版 `Starferry-Android-1.5.5-preview.1.apk`。两款应用的数据和授权相互独立。支持局域网查找、核对证书指纹和遥控器操作，使用预览签名。为其他桌面平台另外构建时，完整桌面预览包在“其他平台预览”目录，名称包含 Desktop。Linux 需要桌面密钥环和沙箱。Mac 使用开发临时签名，未进行 Apple 公证。

## 本地构建

客户端打包目标为 Windows x64，使用 Node.js 22.16 及以上、npm、.NET Framework 4 系统编译器和 npm 下载的 Electron 运行时和 Go 1.27.4 以上工具链。开发时可以用 STAR_GO 指向本机 Go 可执行文件。请在干净的工作目录中执行。

```powershell
npm ci
npx --no-install install-electron
npm run typecheck
npm test
npm run build:network
npm run dev
```

若本机 npm 安装策略跳过 Electron 二进制下载，可使用项目所锁定的 Electron 安装脚本补齐后再构建。发布时使用下面的命令。开发入口和生产入口分开构建，生产包不启用测试模式。

```powershell
npm run package
npm run verify
```

`release-1.5.5` 下生成完整应用、信令服务、离线使用手册、发布压缩包、源码快照和 SHA-256 清单。服务包已打入所需 Node 依赖，无需把整个客户端或开发环境上传到服务器。部署请按 [自托管说明](docs/自托管.md) 准备证书、域名、注册密钥和可选 TURN。不要把局域网监听端口直接公开。

可选生成离线升级包与完整 7z。先构建含两款 APK 的 Windows 完整版，保留三份原始 Windows ZIP，分别放在 `release-1.5.2`、`release-android-1.5.2-preview.2` 和 `release-1.5.3`。在装有 Python 3.10+、py7zr 和 .NET Framework 编译器的 Windows 电脑运行 `python scripts/windows_update.py --publish`。旧目录位于其他位置时用 `--previous` 指定上级目录。脚本会从每份旧包重建新版，逐个校验解压后的文件。运行结束后重新生成离线入口并核验发行清单。

生成所有目标包后，可执行 `npm run library`，根据发行清单生成离线入口并自动检查页面。生成主包、更新预览包或更换文件之后需重新执行。追加验证报告时，更新 `docs/迭代记录.md`，运行 `node scripts/library.mjs --refresh-review`、`node scripts/library-check.mjs --existing`、`node scripts/handbook-check.mjs --existing --review` 和 `npm run verify`。这一步只会刷新验证报告、源码快照、发行入口和清单。报告需要与实际构建对应。

## 构建轻协助

使用与桌面版相同的 Go 工具链。可设置 `STAR_GO` 指向本地 Go 可执行文件。执行 `npm run package:all` 将额外构建 Windows x64、macOS Apple Silicon 与 Intel、Linux x64 与 ARM64 轻协助端。项目先构建网页，再把允许公开的网页资源嵌入独立程序。发布压缩包包含使用说明和第三方许可证。`npm run verify` 还将检查二进制架构、ZIP 中的可执行位与 Windows 离线自检。

## 构建安卓主控预览版

在 Windows PowerShell 7 中执行 `.\android\prepare.ps1` 准备已锁定的本地工具，接着运行 `npm run package:pocket` 或 `npm run package:complete`。后者还依赖构建轻协助所需的 Go。预览包用单独的本地密钥签名。无需在系统中安装 Android Studio。说明见 [安卓主控](docs/安卓主控.md)。联调使用模拟安卓界面服务、实际 APK 内置页面和 Java 信令，未做真机认证。

专网版用 `.\android\prepare.ps1 -IncludePrivate` 准备额外的锁定依赖。单独构建和测试用 `npm run package:private` 与 `npm run test:private`。需要同时打包标准版、专网版、Windows、轻协助和源码时，另备 Go，运行 `npm run package:mobile`。集成回归可选 `--with-private`。

## 验证

### 临时文件

打包、验包和桌面测试脚本通过 `scripts/scratch.mjs` 的 `makeScratch(label)` 创建临时目录。进程正常结束、报错退出或收到可处理的中断时，只清理本进程登记的目录。正式发布包、`test-results`、外部传入的用户目录以及共享工具和缓存不参与清理。强制结束进程、断电或文件被占用时可能有残留。

需要排查问题时可在 PowerShell 中用以下命令保留本次验包的临时目录。脚本会打印保留路径，排查后请按需清理，勿公开测试配置或凭据。

```powershell
$env:STARFERRY_KEEP_TEMP = '1'
try { npm run verify } finally { Remove-Item Env:STARFERRY_KEEP_TEMP }
```

集成检查使用隔离用户目录、本机回环 HTTPS/WSS、模拟画面和输入组件的 `--dry-run`。实际桌面采集检查仅选择测试应用自己的窗口。语音和传输使用生成的测试数据。脚本不会注册常驻服务、改防火墙、安装驱动、替用户部署访问入口或向真实桌面发送按键。

```powershell
npx playwright install chromium --only-shell
npm run test:regression -- --with-bridges
npm run test:regression -- --only=build,unit,guide,desktop-web,web-host,relay
npm run test:quality
npm run test:soak -- 30 quick-check --extended
```

`npm run test:regression` 自动构建开发版本。单独运行集成检查前先执行 `npm run build`。用 `--with-assist` 加入轻协助回环测试和 macOS、Linux 输入组件的构建测试，`--with-pocket` 加入 Android 构建、签名校验、信令和主控界面测试，`--bench` 加入视频实测，`--large` 加入 384 MiB 断点续传测试。报告保存在 `test-results/suite-时间戳`。诊断截图、临时证书、测试用户数据和测试文件均不进入发行包。不要在回归运行中改写 `build/web`。

长测命令的 `--extended` 还会反复打断主控信令，核对恢复前后会话标识和权限，并在两个模拟屏幕间切换、请求源端选区、验证下载尺寸。

额外的仅中继测试需准备可执行的 Caddy 和与 `tests/turn-fixture/go.mod` 匹配的 Go 工具链。只在回环地址运行测试，测试夹具限制对端及生存时间，不能作为公网服务。`--with-turn` 包含真实回环中继检查和弱网恢复检查。后者只对测试中继发往回环地址的 UDP 数据包施加延迟和丢包，观察浏览器实际统计与发送端参数。不会改变本机网络设置。

```powershell
Push-Location tests/turn-fixture
go build -o ../../build/turn-fixture.exe .
Pop-Location
$env:CADDY_PATH = 'C:\tools\caddy.exe'
npm run test:regression -- --with-turn --bench --large
```

可用 `node --import tsx scripts/relay-check.mjs --proxy --turn --minutes=165 --label=my-turn` 运行凭证刷新压力测试。网页共享时限可用 `node --import tsx scripts/web-lifetime.mjs --ttl my-web` 观察真实两小时到期行为。耗时检查采用冻结的构建副本。不要把回环延迟、模拟手柄、仿真浏览器尺寸或合成视频的性能当作实际设备兼容性保证。

## 代码结构

| 目录 | 职责 |
| --- | --- |
| `src/shared` | 协议与输入校验、权限模型、地址、设备簿、启动入口 |
| `src/service` | 本机 HTTPS 共享、配对房间、跨网 WSS、临时网页端和 TURN 凭证 |
| `src/desktop` | Electron 主进程和隔离桥、采集、输入、存储、接收文件和录像 |
| `src/client` | WebRTC 音视频、数据通道、输入映射、文件队列、自检和模拟桌面 |
| `src/ui` | React 桌面、移动端、大屏、权限申请、会话工具和离线指南 |
| `portable` | 独立的轻协助启动器、回环管理页、子网 HTTPS 与授权房间 |
| `android` | 安卓主控预览版、受限 WebView 桥、文档保存、签名与信令检查 |
| `native` | Windows 输入组件及 macOS 与 Linux 的实验性输入组件。只接收校验后的有限事件 |
| `public` | 图标、悬浮条、本机遮挡和分窗页面 |
| `scripts`、`tests` | 构建发行、回归、媒体测量、端到端与时长测试 |
| `deploy`、`docs` | 部署样例、图文资料与离线手册生成资源 |

## 安全与依赖

客户端用 Electron sandbox、contextIsolation、受限 IPC 和本机加密存储。服务端使用临时邀请、明确授权、同源校验、限流和会话撤销。ICE 协商和网页内容依赖可信信令管理员。局域网自签名证书需通过可信方式核对。客户端对其他程序的截屏行为没有控制权。

本项目独立实现，未使用网易的客户端代码、服务、账号或素材。核心依赖为 Electron、React、TypeScript、WebRTC、ws、Zod、Lucide、qrcode、jsQR、client-zip、fflate、selfsigned、https-proxy-agent 和 @noble/hashes。相关第三方许可证随发行文件提供。
