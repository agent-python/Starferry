package app.starferry.pocket;

import android.app.AlertDialog;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetSocketAddress;
import java.util.concurrent.Executor;

/** Visible one-use local permission. No saved approval and no network traffic
 * until the Android user presses the native confirmation button. */
final class PocketWake {
    private static final String NETWORK="请连接电脑所在的 Wi-Fi 或有线网络，检查本地网络权限。流量和专网不能直接广播唤醒。";
    private final PocketActivity activity;
    private final Handler ui=new Handler(Looper.getMainLooper());
    private final Executor worker;
    private volatile String request;
    private AlertDialog dialog;
    private long next;
    private final Runnable timeout=()->cancel();

    PocketWake(PocketActivity activity,Executor worker){
        this.activity=activity;
        this.worker=worker;
    }

    private static LanWake route(ConnectivityManager manager,Network net,String ip,String mac) {
        if(net==null || !net.equals(manager.getActiveNetwork()))return null;
        NetworkCapabilities caps=manager.getNetworkCapabilities(net);
        LinkProperties links=manager.getLinkProperties(net);
        if(caps==null || links==null || !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
            || caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)
            || caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
            || !(caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                || caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)))return null;
        for(LinkAddress addr:links.getLinkAddresses()){
            if(!(addr.getAddress() instanceof Inet4Address))continue;
            try {
                return new LanWake((Inet4Address)addr.getAddress(),addr.getPrefixLength(),ip,mac);
            }catch(Exception ignored){}
        }
        return null;
    }

    void cancel(){
        if(request!=null)finish(request,"wake-cancelled","已取消唤醒");
    }
    private void finish(String id,String type,String message){
        if(request!=id)return;
        request=null;
        ui.removeCallbacks(timeout);
        if(dialog!=null){dialog.dismiss();dialog=null;}
        activity.reply(type,id,message,0);
    }

    void ask(String id,String ip,String mac) {
        long now=SystemClock.elapsedRealtime();
        if(request!=null || !activity.mayWake() || !activity.hasWindowFocus() || now<next){
            activity.reply("wake-error",id,"请回到首页，稍后再试",0);
            return;
        }
        next=now+3000;
        request=id;
        try {
            ConnectivityManager manager=activity.getSystemService(ConnectivityManager.class);
            Network net=manager.getActiveNetwork();
            LanWake plan=route(manager,net,ip,mac);
            if(plan==null){
                finish(id,"wake-error",NETWORK);
                return;
            }
            long until=now+30000;
            dialog=new AlertDialog.Builder(activity)
                .setTitle("唤醒这台电脑？")
                .setMessage("请确认当前网络就是电脑所在的局域网。\n\n已收藏地址　"+plan.address+
                    "\n目标网卡　"+plan.mac+"\n本地广播　"+plan.broadcast.getHostAddress()+
                    "\n\n只发送一个唤醒包，不会自动连接。能否唤醒取决于硬件和系统设置。")
                .setNegativeButton("取消",(d,which)->cancel())
                .setOnCancelListener(d->cancel())
                .setPositiveButton("发送唤醒包",(d,which)->{
                    if(request!=id || !activity.mayWake() || SystemClock.elapsedRealtime()>=until){
                        cancel();return;
                    }
                    dialog=null;
                    next=SystemClock.elapsedRealtime()+5000;
                    worker.execute(()->send(id,manager,net,plan,until));
                }).create();
            dialog.show();
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setFilterTouchesWhenObscured(true);
            ui.postDelayed(timeout,30000);
        } catch(RuntimeException err) {finish(id,"wake-error",NETWORK);}
    }

    private void send(String id,ConnectivityManager manager,Network net,LanWake approved,long until){
        boolean sent=false;
        try(DatagramSocket socket=new DatagramSocket(null)){
            if(request!=id)return;
            LanWake now=route(manager,net,approved.address,approved.mac);
            if(now!=null && now.local.equals(approved.local) && now.broadcast.equals(approved.broadcast)){
                net.bindSocket(socket);
                socket.bind(new InetSocketAddress(now.local,0));
                socket.setBroadcast(true);
                if(request==id && SystemClock.elapsedRealtime()<until && net.equals(manager.getActiveNetwork())){
                    socket.send(now.packet());
                    sent=true;
                }
            }
        }catch(Exception ignored){}
        final boolean result=sent;
        ui.post(()->finish(id,result?"wake-sent":"wake-error",result?null:NETWORK));
    }
}
