import SwiftUI
import UIKit
import WebKit

@main
struct Starferry: App {
    var body: some Scene { WindowGroup { Home() } }
}

struct Destination: Identifiable {
    let id = UUID()
    let url: URL
    var serverOnly: String {
        guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return "" }
        parts.fragment = nil
        return parts.string ?? ""
    }
    init?(_ raw: String) {
        let value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard value.count <= 1024,
              !value.contains(where: { $0.isWhitespace || $0.isNewline }),
              !value.contains("\\"), !value.contains("%"),
              let c = URLComponents(string: value),
              c.scheme?.lowercased() == "https", let host = c.host, !host.isEmpty,
              c.user == nil, c.password == nil, c.query == nil,
              c.path.isEmpty || c.path == "/", (1...65535).contains(c.port ?? 443),
              let url = c.url else { return nil }
        if let fragment = c.fragment {
            var params = URLComponents()
            params.query = fragment
            let items = params.queryItems ?? []
            guard Set(items.map { $0.name }).count == items.count,
                  items.contains(where: { $0.name == "id" }) else { return nil }
            let patterns = ["id": "^[1-9][0-9]{8}$", "key": "^([0-9]{8}|[A-Za-z0-9_-]{32})$",
                            "fp": "^[0-9A-Fa-f]{64}$"]
            for item in items {
                guard let pattern = patterns[item.name], let text = item.value,
                      text.range(of: pattern, options: .regularExpression) != nil else { return nil }
            }
        }
        self.url = url
    }
}

enum ProfileExpiry {
    static func read(_ data: Data) -> Date? {
        guard let start = data.range(of: Data("<plist".utf8)),
              let end = data.range(of: Data("</plist>".utf8), in: start.upperBound..<data.endIndex),
              let value = try? PropertyListSerialization.propertyList(
                from: data.subdata(in: start.lowerBound..<end.upperBound), options: [], format: nil
              ) as? [String: Any] else { return nil }
        return value["ExpirationDate"] as? Date
    }
    static func current() -> Date? {
        guard let url = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
              let data = try? Data(contentsOf: url) else { return nil }
        return read(data)
    }
}

struct Home: View {
    @Environment(\.scenePhase) private var phase
    @State private var expiry = ProfileExpiry.current()
    @AppStorage("savedServerOnly") private var savedServer = ""
    @State private var remember = false
    @State private var input = ""
    @State private var destination: Destination?
    @State private var invalid = false
    var body: some View {
        NavigationStack {
            Form {
                Section("连接电脑") {
                    SecureField("HTTPS 服务器地址或完整邀请链接", text: $input)
                        .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    PasteButton(payloadType: String.self) { values in
                        input = values.first ?? ""
                        invalid = Destination(input) == nil
                    }
                    Toggle("仅记住服务器地址，不保存邀请码", isOn: $remember)
                    if let saved = Destination(savedServer), saved.url.fragment == nil {
                        Button("填入 " + saved.serverOnly) { input = saved.serverOnly; invalid = false }
                        Button("忘记此服务器", role: .destructive) { savedServer = ""; remember = false }
                    }
                    if let target = Destination(input) {
                        Text("即将访问 " + (target.url.host ?? "")).foregroundColor(.secondary)
                    }
                    Button("打开星渡主控") {
                        guard let target = Destination(input) else { invalid = true; return }
                        invalid = false
                        input = ""
                        if remember { savedServer = target.serverOnly }
                        destination = target
                    }
                    if invalid { Text("请粘贴有效的星渡 HTTPS 根地址或邀请链接。").foregroundColor(.red) }
                }
                Section("首次使用") {
                    NavigationLink("查看图文步骤、续签与排错") {
                        FirstUseGuide().navigationTitle("第一次使用").navigationBarTitleDisplayMode(.inline)
                    }
                    Text("1. 电脑打开「设置 → 网络」，保存星渡 HTTPS 信令服务地址。下载站不能代替信令服务。")
                    Text("2. 电脑首页选「自托管跨网 → 开启共享 → 复制邀请链接」，将完整邀请私下发到手机。")
                    Text("3. 先用 Safari 核对域名与证书。回到这里点粘贴，再点「打开星渡主控 → 申请连接」。")
                    Text("4. 在电脑上核对申请人和权限后允许。试完请结束会话并关闭共享。")
                }
                Section("签名与续期") {
                    if let date = expiry {
                        Text("描述文件到期时间 " + date.formatted(date: .abbreviated, time: .shortened))
                        TimelineView(.everyMinute) { instant in
                            let remaining = date.timeIntervalSince(instant.date)
                            if remaining <= 0 {
                                Text("已到期，请用原安装工具刷新。").foregroundColor(.red)
                            } else if remaining <= 172800 {
                                Text("剩余不足两天，建议现在检查续签。").foregroundColor(.orange)
                            } else {
                                Text("预计剩余 " + String(Int(remaining / 86400)) + " 天以上")
                            }
                        }
                    } else {
                        Text("无法读取有效期，请在安装工具中查看。")
                    }
                    Button("重新读取有效期") { expiry = ProfileExpiry.current() }
                    Text("按安装时使用的工具续签。后台刷新可能延迟，出门前请检查有效期。")
                    DisclosureGroup("SideStore · 外出续签") {
                        Text("连接可用的 Wi-Fi，开启 SideStore 所需的本地 VPN。在 My Apps 查看剩余天数，必要时手动刷新。")
                    }
                    DisclosureGroup("AltStore Classic · 电脑辅助") {
                        Text("与运行 AltServer 的电脑连接同一 Wi-Fi，或通过 USB 连接。在 My Apps 查看剩余天数，必要时点 Refresh All。")
                    }
                    DisclosureGroup("Sideloadly · 电脑辅助") {
                        Text("在电脑上安装时启用自动刷新，保持后台服务运行，通过 Wi-Fi 同步或 USB 连接手机。")
                    }
                }
            }.navigationTitle("星渡远程")
            .onChange(of: phase) { if $0 == .active { expiry = ProfileExpiry.current() } }
        }.fullScreenCover(item: $destination) { target in
            Viewer(target: target)
        }
    }
}

// The guide is shipped in the application. It never shares web session storage with the controller.
struct FirstUseGuide: UIViewRepresentable {
    func makeCoordinator() -> GuideDelegate { GuideDelegate() }
    func makeUIView(context: Context) -> WKWebView {
        let options = WKWebViewConfiguration()
        options.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: .zero, configuration: options)
        view.navigationDelegate = context.coordinator
        if let file = Bundle.main.url(forResource: "first-use", withExtension: "html") {
            view.loadFileURL(file, allowingReadAccessTo: file)
        }
        return view
    }
    func updateUIView(_ view: WKWebView, context: Context) {}
    final class GuideDelegate: NSObject, WKNavigationDelegate {
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let url = action.request.url else { decisionHandler(.cancel); return }
            if url.isFileURL, url.lastPathComponent == "first-use.html" {
                decisionHandler(.allow)
                return
            }
            let sources = ["docs.sidestore.io", "faq.altstore.io", "sideloadly.io", "github.com"]
            if action.navigationType == .linkActivated, url.scheme == "https",
               let host = url.host, sources.contains(host), url.user == nil, url.password == nil {
                UIApplication.shared.open(url)
            }
            decisionHandler(.cancel)
        }
    }
}

struct Viewer: View {
    let target: Destination
    @Environment(\.dismiss) private var dismiss
    @State private var failed = false
    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Label(target.url.host ?? "", systemImage: "lock").lineLimit(1)
                Spacer()
                Button("退出") { dismiss() }
            }.padding(10)
            Divider()
            if failed {
                Spacer()
                Text("无法加载。先用 Safari 打开完整邀请，核对域名和 HTTPS 证书。如果只看到下载站，请向电脑端索取新的自托管跨网邀请。").padding()
                Button("重试") { failed = false }
                Spacer()
            } else {
                Controller(url: target.url, failed: $failed)
            }
        }.interactiveDismissDisabled()
    }
}

struct Controller: UIViewRepresentable {
    let url: URL
    @Binding var failed: Bool
    func makeCoordinator() -> Delegate { Delegate(self) }
    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        view.load(URLRequest(url: url))
        return view
    }
    func updateUIView(_ view: WKWebView, context: Context) {}
    static func dismantleUIView(_ view: WKWebView, coordinator: Delegate) {
        view.navigationDelegate = nil
        view.stopLoading()
        view.loadHTMLString("", baseURL: nil)
    }
    final class Delegate: NSObject, WKNavigationDelegate {
        let owner: Controller
        init(_ owner: Controller) { self.owner = owner }
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let u = action.request.url, u.scheme?.lowercased() == "https",
                  u.host?.lowercased() == owner.url.host?.lowercased(),
                  (u.port ?? 443) == (owner.url.port ?? 443), u.user == nil, u.password == nil,
                  action.targetFrame?.isMainFrame == true else {
                decisionHandler(.cancel)
                if action.targetFrame?.isMainFrame == true { owner.failed = true }
                return
            }
            decisionHandler(.allow)
        }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            if (error as NSError).code != NSURLErrorCancelled { owner.failed = true }
        }
        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            if (error as NSError).code != NSURLErrorCancelled { owner.failed = true }
        }
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { owner.failed = true }
    }
}
