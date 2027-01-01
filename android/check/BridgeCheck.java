package app.starferry.pocket;

import java.io.BufferedReader;
import java.io.File;
import org.json.JSONObject;
import java.io.InputStreamReader;
import java.io.IOException;
import java.net.InetAddress;
import java.net.Socket;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/** JVM-only adapter for the loopback integration harness. Not included in the APK. */
public final class BridgeCheck {
    private static String repeat(char value, int count) {
        StringBuilder builder = new StringBuilder(count);
        for (int i=0; i<count; i++) builder.append(value);
        return builder.toString();
    }
    private static void reject(String value, String fp) {
        try {
            SignalClient.target(value, fp);
            throw new AssertionError("Accepted invalid target");
        } catch (IllegalArgumentException expected) { }
    }
    private static void routes() throws IOException {
        InetAddress mesh = InetAddress.getByName("100.65.19.7");
        InetAddress six = InetAddress.getByName("fd7a:115c:a1e0:ab12:4843:cd96:6241:1307");
        InetAddress other = InetAddress.getByName("100.65.19.8");
        InetAddress outside = InetAddress.getByName("192.0.2.30");
        InetAddress[] invalid = { outside, InetAddress.getByName("127.0.0.1"),
                InetAddress.getByName("100.128.0.1"), InetAddress.getByName("100.63.0.1"),
                InetAddress.getByName("fd7a:115c:a1e1::1") };
        AtomicBoolean stop = new AtomicBoolean();
        String dns="desk.citrus.ts.net";
        java.util.List<InetAddress> peers=java.util.Arrays.asList(outside,mesh,six);
        for(String host:new String[]{"foreign.citrus.ts.net",other.getHostAddress(),outside.getHostAddress()})
            if(PrivateSocket.dialListed(host,dns,peers,11000,(a,t)->{
                throw new AssertionError("Unexpected peer");
            })!=null)throw new AssertionError("Unlisted peer");
        int[] attempts={0};
        try(Socket mock=new Socket()){
            Socket ok=PrivateSocket.dialListed(dns,dns,peers,11000,(a,t)->{
                if(++attempts[0]==1&&a.equals(mesh)&&t==5500)throw new IOException("no v4");
                if(attempts[0]!=2||!a.equals(six)||t>11000||t<=0)throw new AssertionError("Wrong DNS route");
                return mock;
            });
            if(mock!=ok||attempts[0]!=2)throw new AssertionError("Wrong fallback");
            if(PrivateSocket.dialListed(mesh.getHostAddress(),dns,peers,11000,(a,t)->{
                if(!a.equals(mesh)||t<9000||t>11000)throw new AssertionError("Unexpected IP");
                return mock;
            })!=mock)throw new AssertionError("IP did not use listed node");
        }
        try {
            SignalClient.dial(invalid, true, stop, (address, timeout) -> {
                throw new AssertionError("Non-private route");
            });
            throw new AssertionError("Accepted incorrect DNS results");
        } catch (UnknownHostException expected) { }
        for (boolean v6 : new boolean[]{true,false}) {
            InetAddress[] resolved = v6 ? new InetAddress[]{six, outside, six, mesh} :
                    new InetAddress[]{mesh, mesh, other, six};
            int[] count = {0};
            try (Socket fake = new Socket()) {
                Socket active = SignalClient.dial(resolved, true, stop, (address, timeout) -> {
                    if (++count[0] == 1) {
                        if (!address.equals(resolved[0]) || timeout != 1500)
                            throw new AssertionError("Bad first choice");
                        throw new java.net.SocketTimeoutException();
                    }
                    if (!address.equals(v6 ? mesh : six) || timeout < 1 || timeout > 11000)
                        throw new AssertionError("Wrong alternate family");
                    return fake;
                });
                if (active != fake || count[0] != 2) throw new AssertionError("Unreachable alternate");
            }
        }
        try {
            SignalClient.dial(new InetAddress[]{six,mesh}, true, stop, (address, timeout) -> {
                if (stop.getAndSet(true)) throw new AssertionError("Tried an address after cancel");
                throw new IOException("Simulated loss");
            });
            throw new AssertionError("Ignored cancel");
        } catch (IOException expected) { }
    }
    private static void checks() {
        try { routes(); } catch (IOException bad) { throw new AssertionError(bad); }
        SignalClient.target("https://desk.citrus.ts.net:43826","");
        for(String name:new String[]{"100.64.0.1","100.127.255.255","desk.citrus.ts.net"})
            if(!SignalClient.privateHost(name)) throw new AssertionError("private endpoint");
        for(String name:new String[]{"x.ts.net","x.y.z.ts.net","a.b.ts.net.org","1.2.3.4","10.88.1.1","100.63.1.1","100.128.1.1","100.064.1.1","127.0.0.1","a.b.ts.net.","-abc.lab.ts.net","-.lab.ts.net","foobar",""})
            if(SignalClient.privateHost(name)) throw new AssertionError("unrecognized endpoint");
        javax.net.ssl.SSLHandshakeException aborted = new javax.net.ssl.SSLHandshakeException("interrupted");
        aborted.initCause(new java.io.EOFException());
        javax.net.ssl.SSLHandshakeException bad = new javax.net.ssl.SSLHandshakeException("failed trust");
        bad.initCause(new java.security.cert.CertificateException());
        if (SignalClient.trustFailure(aborted,false)
                || SignalClient.trustFailure(new javax.net.ssl.SSLException("socket lost"),true)
                || SignalClient.trustFailure(new java.net.SocketTimeoutException(),false)
                || !SignalClient.trustFailure(bad,false) || !SignalClient.trustFailure(bad,true)
                || !SignalClient.trustFailure(new javax.net.ssl.SSLPeerUnverifiedException("peer"),true)
                || !SignalClient.trustFailure(new javax.net.ssl.SSLHandshakeException("unknown"),false))
            throw new AssertionError("Incorrect TLS error classification");
        String fp = repeat('b',64);
        SignalClient.target("https://192.168.1.2:43826",fp);
        SignalClient.target("https://172.16.45.8",fp);
        SignalClient.target("https://10.0.0.2",fp);
        SignalClient.target("https://100.100.1.2",fp);
        SignalClient.target("https://relay.example.org","");
        reject("https://192.168.1.2:43826","");
        reject("https://192.168.1.2:43826",repeat('f',63));
        reject("https://192.168.1.255",fp);
        reject("https://192.168.1.266",fp);
        reject("https://192.168.01.2",fp);
        reject("https://example.org",fp);
        reject("http://relay.example.org","");
        reject("https://relay.example.org:0","");
        reject("https://relay.example.org:66535","");
        reject("https://relay.example.org/path","");
        reject("https://relay.example.org#id=1","");
        reject("https://relay.example.org?src=1","");
        reject("https://host@relay.example.org","");
        reject("https://relay.example.org:443@192.168.1.2",fp);
        reject("https://localhost","");
        reject("https://8.8.8.8","");
        reject("https://169.254.169.254",fp);
        reject("https://[::1]",fp);
    }
    private static synchronized void output(String text) {
        System.out.println(text);
        System.out.flush();
    }
    public static void main(String[] args) throws Exception {
        checks();
        if (args.length==1 && "--check".equals(args[0])) { LanWakeCheck.run(); output("checked"); return; }
        BufferedReader input = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        if (args.length==2 && "--pairs".equals(args[0])) {
            PairCheck.run(new File(args[1])); output("passed"); return;
        }
        JSONObject settings=new JSONObject(input.readLine());
        PairVault vault=PairCheck.vault(new File(settings.getString("root")),settings.getString("key"));
        if(args.length==1 && "--query".equals(args[0])){
            String operation=settings.getString("type");
            if("pair-clear".equals(operation)){vault.clear();output("0");return;}
            PairVault.Target destination=new PairVault.Target(settings.getString("origin"),settings.getString("fp"),settings.getString("target"));
            if("pair-forget".equals(operation)){vault.remove(destination);output("0");return;}
            PairVault.Entry entry=vault.read(destination,System.currentTimeMillis());
            output(String.valueOf(entry==null?0:entry.expires));return;
        }
        String origin = input.readLine();
        String pin = input.readLine();
        if (!"127.0.0.1".equals(SignalClient.target(origin,pin).getHost())) throw new IllegalArgumentException();
        final int port=SignalClient.target(origin,pin).getPort();
        boolean throughChannel=settings.optBoolean("channel",false);
        if(throughChannel)origin="https://100.96.40.11:43826";
        CountDownLatch end = new CountDownLatch(1);
        AtomicBoolean closed = new AtomicBoolean();
        SignalClient client = new SignalClient(origin,pin,vault,settings.optString("target",""),settings.optString("pair","none"),
            result->output(result?"paired":"pair-error"),new SignalClient.Listener() {
            public void opened() { output("open"); }
            public void message(String text) { output("data " + text); }
            public void closed(boolean permanent,String reason) {
                if (closed.compareAndSet(false, true)) output(permanent ? "fail" : "closed");
                end.countDown();
            }
        });
        if(throughChannel)client.usePrivate((name,timeout)->{
            if(!"100.96.40.11".equals(name)||timeout<1) throw new AssertionError();
            java.nio.channels.SocketChannel raw=java.nio.channels.SocketChannel.open();
            raw.socket().connect(new java.net.InetSocketAddress("127.0.0.1",port),timeout);
            return PrivateSocket.wrap(raw);
        });
        Thread lines = new Thread(() -> {
            try {
                String line;
                while ((line=input.readLine())!=null && line.startsWith("send ")) {
                    client.send(line.substring(5));
                }
            } catch(Exception ignored) { }
            finally {client.close();end.countDown();}
        });
        lines.setDaemon(true);
        lines.start();
        client.start();
        int seconds=Math.max(125,Math.min(14400,settings.optInt("seconds",125)));
        if (!end.await(seconds,TimeUnit.SECONDS)) { client.close(); System.exit(3); }
        client.awaitClose(2000);
        System.exit(0);
    }
}
