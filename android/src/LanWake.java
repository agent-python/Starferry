package app.starferry.pocket;

import java.net.DatagramPacket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.nio.ByteBuffer;
import java.util.Locale;

/** Only a single fixed WOL datagram on the current private IPv4 subnet.
 * No DNS, arbitrary endpoint, port, payload or network prefix from the WebView. */
final class LanWake {
    final Inet4Address local;
    final Inet4Address broadcast;
    final String address;
    final String mac;
    private final byte[] magic;

    private static int ipv4(String address) {
        if(address == null || !address.matches("[0-9]{1,3}(\\.[0-9]{1,3}){3}"))
            throw new IllegalArgumentException("IPv4");
        int out=0;
        for(String s:address.split("\\.")){
            int octet=Integer.parseInt(s);
            if(octet>255 || !String.valueOf(octet).equals(s))throw new IllegalArgumentException("IPv4");
            out=(out<<8)|octet;
        }
        return out;
    }

    LanWake(Inet4Address local,int prefix,String target,String mac) throws Exception {
        int own=ByteBuffer.wrap(local.getAddress()).getInt();
        int other=ipv4(target);
        if(prefix<8 || prefix>30 || !local.isSiteLocalAddress())
            throw new IllegalArgumentException("LAN");
        int mask=-1<<(32-prefix), base=own&mask, last=base|~mask;
        if((other&mask)!=base || own==other || other==base || other==last || own==base || own==last)
            throw new IllegalArgumentException("subnet");
        Inet4Address ip=(Inet4Address)InetAddress.getByAddress(ByteBuffer.allocate(4).putInt(last).array());
        if(!ip.isSiteLocalAddress() || !InetAddress.getByAddress(ByteBuffer.allocate(4).putInt(base).array()).isSiteLocalAddress())
            throw new IllegalArgumentException("broadcast");
        if(mac==null || !mac.matches("[a-fA-F0-9]{2}(:[a-fA-F0-9]{2}){5}") ||
            mac.equals("00:00:00:00:00:00") || (Integer.parseInt(mac.substring(0,2),16)&1)!=0)
            throw new IllegalArgumentException("MAC");
        this.local=local;
        this.address=target;
        this.broadcast=ip;
        this.mac=mac.toUpperCase(Locale.ROOT);
        magic=new byte[102];
        String[] bytes=this.mac.split(":");
        for(int i=0;i<6;i++){
            magic[i]=(byte)0xff;
            byte octet=(byte)Integer.parseInt(bytes[i],16);
            for(int j=0;j<16;j++)magic[6+j*6+i]=octet;
        }
    }

    DatagramPacket packet(){
        return new DatagramPacket(magic.clone(),magic.length,broadcast,9);
    }
}
