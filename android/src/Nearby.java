package app.starferry.pocket;

import java.io.IOException;
import java.net.DatagramPacket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.MulticastSocket;
import java.net.NetworkInterface;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.LinkedHashMap;
import org.json.JSONArray;
import org.json.JSONObject;

/** One user-initiated discovery on the active LAN. Only an explicit comparison
 * with the computer's displayed digest may promote a result into a destination.
 * No verification code, secret, address list or device name goes in the query. */
final class Nearby {
    private final Inet4Address local;
    private final int prefix;

    Nearby(Inet4Address local, int prefix) {
        if (!SignalClient.local(local.getHostAddress()) || prefix < 1 || prefix > 32)
            throw new IllegalArgumentException("invalid local network");
        this.local = local;
        this.prefix = prefix;
    }

    private boolean sameSubnet(InetAddress remote) {
        if (!(remote instanceof Inet4Address) || !SignalClient.local(remote.getHostAddress())) return false;
        byte[] own = local.getAddress(), other = remote.getAddress();
        for (int i = 0; i < prefix; i++) {
            int mask = 128 >>> (i % 8);
            if (((own[i / 8] ^ other[i / 8]) & mask) != 0) return false;
        }
        return true;
    }

    JSONObject decode(InetAddress from, String text, String nonce) {
        try {
            if (!sameSubnet(from) || text.length() > 640) return null;
            JSONObject message = new JSONObject(text);
            if (message.length() != 6 || !"starferry.here/2".equals(message.get("event")) ||
                !nonce.equals(message.get("nonce")) || !(message.get("port") instanceof Integer)) return null;
            int port = message.getInt("port");
            String id = (String) message.get("id");
            String name = ((String) message.get("name")).trim();
            String fingerprint = (String) message.get("fingerprint");
            if (port < 1024 || port > 65535 || !id.matches("[1-9][0-9]{8}") ||
                !name.matches("[^\\x00-\\x1f\\x7f\\u202a-\\u202e\\u2066-\\u2069]{1,40}") ||
                !fingerprint.matches("[0-9a-fA-F]{64}")) return null;
            return new JSONObject().put("origin", "https://" + from.getHostAddress() + ":" + port)
                .put("id", id).put("name", name).put("fingerprint", fingerprint);
        } catch (Exception invalid) { return null; }
    }

    JSONArray find() throws Exception {
        return exchange(InetAddress.getByAddress(new byte[]{(byte)239, (byte)255, 43, 82}), 43829, 1750);
    }

    // The JVM fixture passes an ephemeral loopback port. No caller can choose
    // a remote endpoint via the activity or the WebView.
    JSONArray exchange(InetAddress target, int port, int waitMs) throws Exception {
        if (target.isLoopbackAddress() != local.isLoopbackAddress() ||
            (!target.isLoopbackAddress() && (!target.getHostAddress().equals("239.255.43.82") || port != 43829)))
            throw new IOException("destination");
        byte[] token = new byte[12];
        new SecureRandom().nextBytes(token);
        StringBuilder generated = new StringBuilder(24);
        for (byte b: token) generated.append(Integer.toHexString((b & 255) + 256).substring(1));
        String nonce = generated.toString();
        byte[] bytes = new JSONObject().put("event","starferry.find/2").put("nonce",nonce)
            .toString().getBytes(StandardCharsets.UTF_8);
        LinkedHashMap<String,JSONObject> found = new LinkedHashMap<>();
        java.util.HashSet<String> conflicts = new java.util.HashSet<>();
        try (MulticastSocket socket = new MulticastSocket(null)) {
            socket.setReuseAddress(false);
            socket.bind(new InetSocketAddress(local, 0));
            if (!target.isLoopbackAddress()) {
                NetworkInterface network = NetworkInterface.getByInetAddress(local);
                if (network == null || !network.isUp()) throw new IOException("No network");
                socket.setNetworkInterface(network);
                socket.setTimeToLive(1);
            }
            DatagramPacket query = new DatagramPacket(bytes, bytes.length, target, port);
            long start = System.nanoTime();
            int sent = 0;
            byte[] buffer = new byte[641];
            for (int count = 0; count < 220 && found.size() < 40; count++) {
                int elapsed = (int)((System.nanoTime() - start)/1000000L);
                if (elapsed >= waitMs || Thread.currentThread().isInterrupted()) break;
                if (sent == 0 || (sent == 1 && elapsed >= waitMs / 2)) {
                    socket.send(query);
                    sent++;
                }
                int until = sent == 1 ? waitMs / 2 : waitMs;
                socket.setSoTimeout(Math.max(1, until - elapsed));
                DatagramPacket packet = new DatagramPacket(buffer, buffer.length);
                try { socket.receive(packet); } catch (SocketTimeoutException timeout) { continue; }
                if (packet.getLength() > 640 || packet.getPort() != port) continue;
                String text = new String(buffer, 0, packet.getLength(), StandardCharsets.UTF_8);
                JSONObject result = decode(packet.getAddress(), text, nonce);
                if (result == null) continue;
                String origin = result.getString("origin");
                if (conflicts.contains(origin)) continue;
                JSONObject previous = found.get(origin);
                if (previous != null && (!previous.getString("id").equals(result.getString("id")) ||
                    !previous.getString("fingerprint").equals(result.getString("fingerprint")))) {
                    conflicts.add(origin);
                    found.remove(origin);
                    continue;
                }
                found.put(origin, result);
            }
        }
        return new JSONArray(found.values());
    }
}
