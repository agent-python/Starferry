package app.starferry.pocket;

import java.util.function.Consumer;
import android.app.AlertDialog;
import android.content.Intent;
import android.net.Uri;

/** Compiled only into the Android 14+ edition. Nothing starts on installation or launch. */
final class PhoneFactory implements PocketNetwork {
    private final PocketActivity activity;
    private final PrivateSession session;
    private final AndroidNetwork factory;
    static PocketNetwork create(PocketActivity activity,Consumer<String> state){
        return new PhoneFactory(activity,state);
    }
    private PhoneFactory(PocketActivity activity,Consumer<String> state){
        this.activity=activity;
        factory=new AndroidNetwork(activity.getApplicationContext());
        session=new PrivateSession(factory,state);
    }
    @Override public String scope(){return factory.scope();}
    @Override public String state(){return session.state();}
    @Override public boolean awaitingBrowser(){return session.awaitingBrowser();}
    @Override public void stop(){session.stop();}
    @Override public void close(){session.close();}
    @Override public SignalClient.PrivateAccess access(){return session.access();}

    private void showLogin(){
        String url=session.browserUrl();
        if(url==null){activity.notice("登录状态已变更，请查看最新提示");return;}
        try {
            Intent browser=new Intent(Intent.ACTION_VIEW,Uri.parse(url));
            browser.addCategory(Intent.CATEGORY_BROWSABLE);
            activity.startActivity(browser);
        }catch(RuntimeException missing){
            activity.notice("无法打开浏览器，请先设置手机默认浏览器");
        }
    }
    @Override public void action(String command){
        switch(command){
            case "start":
                if("saved".equals(state())){session.start();break;}
                new AlertDialog.Builder(activity)
                        .setTitle("启用星渡内置专网")
                        .setMessage("将使用 Tailscale 服务，在你的专网中加入这台手机（starferry-phone）。仅星渡会使用此连接，不接管手机其他应用的流量。登录信息加密保存在本机。请仅登录自己的账号。")
                        .setPositiveButton("继续", (d,i)->session.start())
                        .setNegativeButton("取消",null).show();
                break;
            case "browser":showLogin();break;
            case "stop":stop();break;
            case "logout":
                new AlertDialog.Builder(activity)
                        .setTitle("退出手机专网账号")
                        .setMessage("星渡将从 Tailscale 退出本机节点并清除本机专网身份。此前通过内置专网保留的外出访问将不可用。")
                        .setPositiveButton("退出并清除",(d,i)->session.signOut())
                        .setNegativeButton("取消",null).show();
                break;
            case "forget":
                new AlertDialog.Builder(activity)
                        .setTitle("仅清除本机专网身份")
                        .setMessage("此操作会清除专网登录和对应的外出访问。设备仍可能显示在 Tailscale 管理页中，请在管理页移除 starferry-phone。")
                        .setPositiveButton("清除本机身份",(d,i)->session.forget())
                        .setNegativeButton("取消",null).show();
                break;
            default:break;
        }
    }
}
