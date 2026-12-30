# Code signing policy

**Status: proposed.** Windows v1.5.0 is unsigned. No Foundation approval or endorsement is implied. Only after approval and successful signature verification will the following attribution apply to designated Windows installers:

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

- Author, reviewer and release approver: [agent-python](https://github.com/agent-python), individual maintainer. External changes require maintainer review. MFA is required for GitHub and SignPath. Every signing request requires manual approval.
- Scope: the Starferry x64 MSI assembled from this repository on GitHub Actions. Do not sign upstream Electron, repackaged Electron executables, other third-party binaries or external uploads separately. An installer signature does not sign the executable inside it.
- Review the tag, commit, workflow, dependency changes, build log, checksums and contents before approval. Reject unexpected requests. Investigate suspected misuse, suspend signing and cooperate with the Foundation if necessary.
- [Privacy policy](PRIVACY.md) · [Source and license](LICENSE) · [Builds](https://github.com/agent-python/Starferry/actions/workflows/windows.yml)

## Windows 打包与审核

此流程生成纯桌面候选包，不附带另行签名的 Android APK。安装 MSI 需要管理员授权，将文件复制到 Program Files 下的 Starferry 目录。请手动打开该目录中的星渡远程.exe。安装过程不注册服务或自启动项。退出后可在 Windows 设置的“已安装的应用”中卸载。便携版退出后删除解压目录即可。个人数据清理见隐私说明。

主分支和版本标签自动执行测试、打包、校验和 WiX 构建。使用全新 Windows x64 环境，工具版本与命令见 [.github/workflows/windows.yml](.github/workflows/windows.yml)。审核安装包内容、升级和卸载后再发行。未经审核的构建不得替换现有下载。

基金会批准后，在 SignPath 绑定本仓库的 GitHub Actions 来源，只允许受保护的正式版本标签、指定工作流和单个 Starferry-版本-x64.msi，约束产品名“星渡远程”和版本，开启人工审批和时间戳。GitHub 的 signpath 环境限制为可信标签，配置仅能发起请求的 SIGNPATH_API_TOKEN 密钥，以及 SIGNPATH_ORGANIZATION_ID、SIGNPATH_PROJECT_SLUG、SIGNPATH_POLICY_SLUG、SIGNPATH_ARTIFACT_SLUG 和经独立核实的证书指纹 SIGNPATH_THUMBPRINT。最后设置 SIGNPATH_ENABLED=true。证书轮换后重新核实。

选择与 package.json 一致的 vX.Y.Z 标签手动运行并勾选 sign。只从 verified-msi 取件，复核签名和 SHA-256 后再发布并同步下载清单。失败时保留上一版。不要将令牌提交到源码库。

## 组件与许可证

本项目按 AGPL-3.0-only 分发。Windows 包保留 Electron 的 LICENSE 和 LICENSES.chromium.html，前端及 Node 运行依赖见 THIRD_PARTY_NOTICES.txt，Go 及网络组件见 resources/native/Network-NOTICES.txt。发行前须检查这些清单和锁文件、对应源码、第三方许可与再分发条件。上游组件保留原许可。
