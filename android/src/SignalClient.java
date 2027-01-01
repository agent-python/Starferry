package app.starferry.pocket;

import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.net.Proxy;
import java.net.Socket;
import java.net.URI;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.List;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLException;
import javax.net.ssl.SSLPeerUnverifiedException;
import javax.net.ssl.SSLHandshakeException;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

import org.java_websocket.client.WebSocketClient;
import org.java_websocket.drafts.Draft_6455;
import org.java_websocket.handshake.ServerHandshake;

/**
 * One user-approved destination and a fixed signaling path. The client never loads
 * the remote site's scripts. The only application payload is the viewer protocol.
 */
final class SignalClient implements AutoCloseable {
    static final int LIMIT = 96 * 1024;
    private static final int TIMEOUT = 11000;
    private final URI site;
    private final String fingerprint;
    private final Listener listener;
    private final PairChannel pairing;
    private final AtomicBoolean stopped = new AtomicBoolean();
    private final CountDownLatch socketClosed = new CountDownLatch(1);
    private volatile Socket socket;
    private volatile WebSocketClient client;

    interface PrivateAccess {
        // Only the app's TLS transport may request the fixed Starferry endpoint.
        Socket connect(String peer, int timeout) throws IOException;
    }
    private PrivateAccess embedded;
    static boolean privateHost(String host) {
        if (host == null || host.length()>253) return false;
        if (host.startsWith("100.") && local(host)) return true;
        return host.matches("[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.ts\\.net");
    }
    void usePrivate(PrivateAccess path) {
        if (path==null || !privateHost(site.getHost())) return;
        if (site.getPort()!=43826) throw new IllegalArgumentException("Invalid private endpoint");
        embedded=path;
    }

    interface Listener {
        void opened();
        void message(String text);
        void closed(boolean permanent, String reason);
    }

    static boolean local(String host) {
        if (!host.matches("[0-9]{1,3}(\\.[0-9]{1,3}){3}")) return false;
        String[] parts = host.split("\\.");
        int[] ip = new int[4];
        for (int i = 0; i < 4; i++) {
            ip[i] = Integer.parseInt(parts[i]);
            if (ip[i] > 255 || !String.valueOf(ip[i]).equals(parts[i])) return false;
        }
        if (ip[3] == 255 && !(ip[0] == 100 && ip[1] >= 64 && ip[1] < 128)) return false;
        return ip[0] == 10 || ip[0] == 127 || (ip[0] == 192 && ip[1] == 168)
            || (ip[0] == 172 && ip[1] >= 16 && ip[1] <= 31)
            || (ip[0] == 100 && ip[1] >= 64 && ip[1] < 128);
    }

    static URI target(String origin, String pin) {
        if (origin == null || pin == null || origin.length() > 320) throw new IllegalArgumentException();
        URI site = URI.create(origin);
        String host = site.getHost();
        int port = site.getPort();
        if (!"https".equals(site.getScheme()) || host == null || host.length() > 253
            || site.getRawUserInfo() != null || !site.getRawPath().isEmpty()
            || site.getRawQuery() != null || site.getRawFragment() != null || port == 0 || port > 65535
            || !origin.equals("https://" + host + (port == -1 ? "" : ":" + port))) {
            throw new IllegalArgumentException("Invalid target");
        }
        if (local(host)) {
            if (!pin.matches("[0-9a-f]{64}")) throw new IllegalArgumentException("Missing LAN fingerprint");
        } else if (!pin.isEmpty() || !host.contains(".") || !host.matches("[a-z0-9.-]+")
                   || host.endsWith(".") || host.matches("[0-9.]+")) {
            throw new IllegalArgumentException("Invalid relay");
        }
        return site;
    }

    SignalClient(String origin, String pin, PairVault vault, String hostId, String action,
                 PairChannel.Result result, Listener callback) {
        pairing = new PairChannel(vault,origin,pin,hostId,action,result);
        site = target(origin, pin);
        fingerprint = pin;
        listener = callback;
    }

    // A LAN invitation explicitly identifies one leaf for one numeric IP address.
    // It never alters the platform trust store or policies for DNS/relay connections.
    private SSLSocketFactory factory() throws GeneralSecurityException {
        if (fingerprint.isEmpty()) return (SSLSocketFactory) SSLSocketFactory.getDefault();
        final byte[] expected = new byte[32];
        for (int i = 0; i < expected.length; i++) {
            expected[i] = (byte) Integer.parseInt(fingerprint.substring(i*2, i*2+2), 16);
        }
        X509TrustManager pinned = new X509TrustManager() {
            public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }

            public void checkClientTrusted(X509Certificate[] chain, String auth) throws CertificateException {
                throw new CertificateException("No client certificates");
            }

            public void checkServerTrusted(X509Certificate[] chain, String auth) throws CertificateException {
                if (chain == null || chain.length != 1) throw new CertificateException("Invalid LAN chain");
                X509Certificate leaf = chain[0];
                leaf.checkValidity();
                if (leaf.getBasicConstraints() >= 0) throw new CertificateException("Expected a server leaf");
                try {
                    if (!MessageDigest.isEqual(expected, MessageDigest.getInstance("SHA-256").digest(leaf.getEncoded())))
                        throw new CertificateException("Fingerprint mismatch");
                    leaf.verify(leaf.getPublicKey());
                } catch (GeneralSecurityException issue) {
                    throw new CertificateException("LAN certificate mismatch", issue);
                }
                List<String> purposes = leaf.getExtendedKeyUsage();
                if (purposes == null || !purposes.contains("1.3.6.1.5.5.7.3.1"))
                    throw new CertificateException("Invalid server purpose");
                Collection<List<?>> names = leaf.getSubjectAlternativeNames();
                if (names != null) {
                    for (List<?> name : names) {
                        if (name.size() >= 2 && Integer.valueOf(7).equals(name.get(0))
                            && site.getHost().equals(name.get(1))) return;
                    }
                }
                throw new CertificateException("IP address mismatch");
            }
        };
        SSLContext context = SSLContext.getInstance("TLS");
        context.init(null, new TrustManager[] {pinned}, null);
        return context.getSocketFactory();
    }

    // Reset connections can arrive as SSLException on some Android versions.
    // A failed identity check is always terminal. A transport interruption
    // after verification can open a fresh, fully verified TLS connection.
    static boolean trustFailure(Throwable issue, boolean verified) {
        boolean brokenPipe = false;
        boolean handshake = false;
        Throwable item = issue;
        for (int i=0; item!=null && i<12; i++, item=item.getCause()) {
            if (item instanceof GeneralSecurityException || item instanceof SSLPeerUnverifiedException)
                return true;
            if (item instanceof SSLHandshakeException) handshake = true;
            if (item instanceof java.net.SocketException || item instanceof java.io.EOFException
                    || item instanceof java.io.InterruptedIOException) brokenPipe = true;
        }
        return (handshake || (!verified && issue instanceof SSLException)) && !brokenPipe;
    }

    private boolean mobileSite() {
        return site.getPort() == 43826 && site.getHost().endsWith(".ts.net");
    }
    static boolean privateNode(InetAddress address) {
        byte[] raw = address.getAddress();
        if (raw.length == 4) return raw[0] == 100 && (raw[1] & 0xc0) == 0x40;
        // The IPv6 ULA assigned to Tailscale peers. Never try a public
        // address if a private machine name resolves outside this network.
        return raw.length == 16 && (raw[0] & 255) == 0xfd && raw[1] == 0x7a
                && raw[2] == 0x11 && raw[3] == 0x5c && (raw[4] & 255) == 0xa1
                && (raw[5] & 255) == 0xe0;
    }
    interface Attempt {
        Socket connect(InetAddress address, int timeout) throws IOException;
    }

    // Try the first address of the other IP family next. Only a TCP failure
    // permits another attempt, never a certificate or WSS failure. Reuse the
    // original hostname for TLS and apply one total budget across addresses.
    static Socket dial(InetAddress[] resolved, boolean mobile, AtomicBoolean stop, Attempt open)
            throws IOException {
        return dial(resolved,mobile,stop,open,TIMEOUT,1500);
    }
    static Socket dial(InetAddress[] resolved, boolean mobile, AtomicBoolean stop, Attempt open,
                       int timeout, int firstBudget) throws IOException {
        if(timeout<=0 || firstBudget<=0)throw new SocketTimeoutException();
        List<InetAddress> order = new ArrayList<>();
        boolean alternate = false;
        for (InetAddress next : resolved) {
            if ((mobile && !privateNode(next)) || order.contains(next)) continue;
            if (!alternate && !order.isEmpty() &&
                    next.getAddress().length != order.get(0).getAddress().length) {
                order.add(1, next);
                alternate = true;
            } else if (order.size() < 4) order.add(next);
            if (alternate && order.size() >= 4) break;
        }
        if (order.isEmpty()) throw new UnknownHostException("No eligible address");
        long start = System.nanoTime();
        IOException last = new SocketTimeoutException();
        int count = Math.min(4, order.size());
        for (int i = 0; i < count; i++) {
            if (stop.get()) throw new IOException("Connection cancelled");
            long left = timeout - TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start);
            if (left <= 0) break;
            int budget = (int) (i + 1 == count ? left : Math.min(left, firstBudget));
            try {
                return open.connect(order.get(i), budget);
            } catch (IOException issue) {
                last = issue;
            }
        }
        throw last;
    }

    private Socket openTcp(InetAddress address, int port, int timeout) throws IOException {
        Socket next = new Socket(Proxy.NO_PROXY);
        socket = next;
        try {
            if (stopped.get()) throw new IOException("Connection cancelled");
            next.setTcpNoDelay(true);
            next.connect(new InetSocketAddress(address, port), timeout);
            return next;
        } catch (IOException | RuntimeException issue) {
            try { next.close(); } catch (IOException ignored) { }
            throw issue;
        }
    }

    private String networkProblem() {
        if(embedded!=null)return "无法通过内置专网连接。请检查登录账号、设备批准状态和电脑共享状态";
        if (mobileSite())
            return "无法连通手机专网。请检查 Tailscale 登录、专网 DNS 和电脑共享状态";
        if (site.getHost().startsWith("100.") && local(site.getHost()))
            return "无法连通手机专网。请检查手机上的 Tailscale、两端账号及电脑共享状态";
        return fingerprint.isEmpty() ? "无法连接，请检查网络和自托管服务状态"
            : "电脑不可达。请检查局域网和共享状态，手机使用流量时请改用专网邀请";
    }
    private String certificateProblem() {
        return fingerprint.isEmpty() ? "服务器证书验证失败，已停止连接" : "共享端证书或指纹不符，请核对设备并重新获取邀请";
    }

    /** Start on an I/O thread. No invitation code is sent until TLS and WSS are established. */
    @SuppressWarnings("deprecation")
    void start() {
        try {
            String host = site.getHost();
            int port = site.getPort() == -1 ? 443 : site.getPort();
            if (stopped.get()) return;
            Socket tcp = embedded == null
                    ? dial(InetAddress.getAllByName(host), mobileSite(), stopped,
                        (address, timeout) -> openTcp(address, port, timeout))
                    : embedded.connect(host, TIMEOUT);
            socket=tcp;
            if (stopped.get()) { tcp.close(); return; }
            SSLSocket tls = (SSLSocket) factory().createSocket(tcp, host, port, true);
            socket = tls;
            tls.setSoTimeout(TIMEOUT);
            SSLParameters settings = tls.getSSLParameters();
            settings.setEndpointIdentificationAlgorithm("HTTPS");
            tls.setSSLParameters(settings);
            tls.startHandshake();
            if (stopped.get()) { tls.close(); return; }
            URI destination = URI.create("wss://" + site.getRawAuthority() + "/v1/peer");
            WebSocketClient next = new WebSocketClient(destination,
                    new Draft_6455(Collections.emptyList(), LIMIT),
                    Collections.singletonMap("Origin", site.toASCIIString()), TIMEOUT) {
                @Override public void onOpen(ServerHandshake status) {
                    if (stopped.get()) { close(); return; }
                    try { tls.setSoTimeout(0); }
                    catch (IOException issue) { finish(false, networkProblem()); return; }
                    try {
                        pairing.ready();
                        if (!stopped.get()) listener.opened();
                    } catch (Exception issue) { finish(true, "配对已失效或无法读取，请改用验证码"); }
                }
                @Override public void onMessage(String text) {
                    if (stopped.get()) return;
                    if (text.getBytes(StandardCharsets.UTF_8).length > LIMIT) {
                        finish(true, "对方信令过长"); return;
                    }
                    try { listener.message(pairing.incoming(text)); }
                    catch (Exception bad) { finish(true, "对方信令与连接信息不符"); }
                }
                @Override public void onMessage(ByteBuffer raw) { finish(true, "对方信令格式不正确"); }
                @Override public void onClose(int code, String reason, boolean remote) {
                    socketClosed.countDown();
                    // Match the browser: a peer's explicit policy or protocol
                    // decision is final. A route failure or service restart
                    // remains recoverable within the original time limit.
                    boolean refused = remote && site.getPort()==43826 && privateHost(site.getHost())
                            && (code==1002 || code==1003 || code==1007 || code==1008
                            || code==1009 || code==1010 || code==1015);
                    finish(refused, refused ? "专网连接被拒绝，请检查电脑共享状态和两端版本"
                            : "连接已断开，请检查对方的共享状态");
                }
                @Override public void onError(Exception issue) {
                    boolean trust = trustFailure(issue, true);
                    finish(trust, trust ? certificateProblem() : networkProblem());
                }
            };
            next.setSocket(tls);
            next.setTcpNoDelay(true);
            next.setConnectionLostTimeout(30);
            client = next;
            if (!stopped.get()) next.connect();
            else tls.close();
        } catch (UnknownHostException issue) {
            finish(false, embedded!=null ? "专网中没有这台电脑，请检查两端账号并重新扫码" : mobileSite() ? "手机没有解析到电脑的专网地址，请连接 Tailscale 并检查专网 DNS" : networkProblem());
        } catch (SSLException | GeneralSecurityException issue) {
            boolean trust = trustFailure(issue, false);
            finish(trust, trust ? certificateProblem() : networkProblem());
        } catch (Exception issue) {
            finish(false, networkProblem());
        }
    }

    void send(String message) {
        WebSocketClient active = client;
        if (stopped.get() || active == null || !active.isOpen()) return;
        if (message == null || message.getBytes(StandardCharsets.UTF_8).length > LIMIT) {
            finish(true, "信令超出长度限制"); return;
        }
        String outgoing;
        try { outgoing = pairing.outgoing(message); }
        catch (Exception issue) { finish(true, "信令或配对状态不正确，请重新连接"); return; }
        try { active.send(outgoing); }
        catch (RuntimeException disconnected) { finish(false, networkProblem()); }
    }

    private void finish(boolean permanent, String reason) {
        if (stopped.compareAndSet(false, true)) {
            disconnect();
            listener.closed(permanent, reason);
        }
    }

    private void disconnect() {
        pairing.close();
        final WebSocketClient active = client;
        final Socket open = socket;
        final boolean draining = active != null && active.isOpen();
        if (draining) active.close();
        if (open != null) {
            Thread release = new Thread(() -> {
                // Allow a queued leave message and the closing handshake to reach the host.
                // Force a bounded close when connectivity was actually lost.
                if (draining) {
                    try { socketClosed.await(1200,TimeUnit.MILLISECONDS); }
                    catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
                }
                try { open.close(); } catch (IOException ignored) { }
                finally { socketClosed.countDown(); }
            }, "PocketDisconnect");
            release.setDaemon(true);
            release.start();
        } else socketClosed.countDown();
    }

    boolean awaitClose(long ms) throws InterruptedException {
        return socketClosed.await(ms,TimeUnit.MILLISECONDS);
    }

    @Override public void close() {
        if (stopped.compareAndSet(false, true)) disconnect();
    }
}
