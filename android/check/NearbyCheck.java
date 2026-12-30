package app.starferry.pocket;

import java.net.Inet4Address;
import java.net.InetAddress;
import org.json.JSONObject;

public final class NearbyCheck {
    public static void main(String[] args) throws Exception {
        Inet4Address loop = (Inet4Address) InetAddress.getByName("127.0.0.1");
        Nearby client = new Nearby(loop,24);
        String nonce = "34".repeat(12);
        JSONObject valid = new JSONObject().put("id","123456789").put("name","电脑")
            .put("event","starferry.here/2").put("nonce",nonce).put("port",43826)
            .put("fingerprint","8a".repeat(32));
        if (client.decode(loop,valid.toString(),nonce)==null) throw new AssertionError("valid");
        if (client.decode(loop,valid.toString(),nonce+"a")!=null) throw new AssertionError("stale");
        if (client.decode(InetAddress.getByName("127.0.1.1"),valid.toString(),nonce)!=null)
            throw new AssertionError("subnet");
        Object[][] cases = {{"pin","12345678"},{"name","a\u202eb"},{"event","starferry.here/1"},
            {"fingerprint","bb"},{"port",443},{"port",65536},{"port","43826"},{"id","12345"}};
        for (Object[] item:cases) {
            JSONObject bad=new JSONObject(valid.toString()).put((String)item[0],item[1]);
            if (client.decode(loop,bad.toString(),nonce)!=null) throw new AssertionError((String)item[0]);
        }
        System.out.println(client.exchange(loop,Integer.parseInt(args[0]),510));
    }
}
