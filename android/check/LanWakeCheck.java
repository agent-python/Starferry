package app.starferry.pocket;

import java.net.DatagramPacket;
import java.net.Inet4Address;
import java.net.InetAddress;

/** In-memory only. No socket and no real wake packets. */
final class LanWakeCheck {
    private static final String mac="02:ab:Cd:45:ef:90";
    private static Inet4Address ip(String raw) throws Exception {
        return (Inet4Address)InetAddress.getByName(raw);
    }
    private static void check(boolean ok){
        if(!ok)throw new AssertionError("wake");
    }
    private static void reject(String own, int prefix, String target, String raw) throws Exception {
        try{
            new LanWake(ip(own),prefix,target,raw);
            throw new AssertionError("invalid wake accepted");
        }catch(IllegalArgumentException expected){}
    }
    static void run() throws Exception {
        LanWake wake=new LanWake(ip("192.168.3.129"),25,"192.168.3.204",mac);
        DatagramPacket p=wake.packet();
        check(p.getAddress().getHostAddress().equals("192.168.3.255"));
        check(p.getLength()==102 && p.getPort()==9 && wake.mac.equals("02:AB:CD:45:EF:90"));
        int[] octets={2,171,205,69,239,144};
        for(int i=0;i<102;i++)check((p.getData()[i]&255)==(i<6?255:octets[(i-6)%6]));
        p.getData()[6]=0;
        check(wake.packet().getData()[6]==2);
        check(new LanWake(ip("172.22.5.98"),27,"172.22.5.126",mac).broadcast.getHostAddress().equals("172.22.5.127"));
        check(new LanWake(ip("10.8.8.4"),20,"10.8.1.18",mac).broadcast.getHostAddress().equals("10.8.15.255"));
        String local="192.168.3.129",target="192.168.3.204";
        for(String bad:new String[]{null,"not-an-ip","192.168.003.1","192.168.3.256",local,"192.168.3.128",
                "192.168.3.255","192.168.3.33","100.100.3.222","127.0.0.1","203.0.113.4","::1"})
            reject(local,25,bad,mac);
        for(String bad:new String[]{null,"","ff:ff:ff:ff:ff:ff","00:00:00:00:00:00","01:10:10:22:33:44",
                "02ABCD45EF90",mac+"1","xx:00:00:00:00:00"})reject(local,25,target,bad);
        for(int n: new int[]{0,-1,1,7,8,15,31,32,33})reject(local,n,target,mac);
        for(String own:new String[]{"100.66.1.1","127.0.0.1","169.254.1.2","203.0.113.14"})
            reject(own,24,own.substring(0,own.lastIndexOf('.')+1)+"80",mac);
    }
}
