package app.starferry.pocket;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;

import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import java.net.Inet4Address;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.FrameLayout;

import android.window.OnBackInvokedDispatcher;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONException;
import org.json.JSONObject;

public final class PocketActivity extends Activity {
    private static final int MICROPHONE=70;
    private static final int CAMERA=71;
    private final Handler ui=new Handler(Looper.getMainLooper());
    private final ExecutorService dialer=Executors.newSingleThreadExecutor();
    private final PocketWake localWake=new PocketWake(this,dialer);
    boolean mayWake(){return ready&&foreground()&&!session&&signal==null&&!finding&&!scanning;}
    private PocketNetwork network;
    private final Runnable stopPrivate=()->{
        if(!foreground()&&network!=null&&!this.documents.picker())network.stop();
    };
    private final Runnable dormant=()->{
        if(!foreground()&&this.session&&!this.documents.picker()){
            send("exit",null,null,null,0);
            stopSignal();
            setSession(false);
        }
        if(!foreground()&&network!=null&&!this.documents.picker()){
            // Permit a round trip to the sign-in browser. Do not maintain a
            // permanent background connection or run a service.
            if(network.awaitingBrowser())ui.postDelayed(stopPrivate,240000);
            else network.stop();
        }
    };
    private WebView page;
    private FrameLayout frame;
    private WebMessagePort bridge;
    private PermissionRequest permission;
    private int requesting;
    private boolean scanning;
    private PocketDocuments documents;
    private PairVault pairs;
    private final ExecutorService pairIO=Executors.newSingleThreadExecutor();
    private SignalClient signal;
    private String signalId;
    private String sharedText;
    private boolean ready;
    private PocketUpdates updates;
    boolean updateIdle(){return ready&&foreground()&&!session&&signal==null&&!scanning&&!finding&&page!=null;}
    boolean mayUpdate(){return updateIdle()&&hasWindowFocus();}
    void updateReport(String status){send("release-state",null,status,null,0);}
    private boolean visible;
    private boolean session;
    private DisplayRecovery displayRecovery;
    private void setSession(boolean value){
        session=value;
        if(value)localWake.cancel();
        if(displayRecovery!=null)displayRecovery.session(value);
    }
    private long lastTap;
    private boolean fullscreen;
    private boolean finding;
    // Observe the default Android network for ordinary connections. A
    // bundled node independently follows the best INTERNET + NOT_VPN path.
    // Observers do not request, bind, or otherwise change the system route.
    private RouteObserver systemRoute,physicalRoute;
    private final class RouteObserver extends ConnectivityManager.NetworkCallback {
        final ConnectivityManager manager;
        final RouteSample<Network> sample;
        RouteObserver(ConnectivityManager manager,boolean physical){
            this.manager=manager;
            String event=physical?"private-route":"route";
            sample=new RouteSample<>(physical,value->send(event,null,value,null,0));
        }
        @Override public void onAvailable(Network net){sample.available(net);}
        @Override public void onCapabilitiesChanged(Network net,NetworkCapabilities caps){
            sample.capabilities(net,
                caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN),
                caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR),
                caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI),
                !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED),
                caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED));
        }
        @Override public void onLost(Network net){sample.lost(net);}
        void close(){
            sample.close();
            try {manager.unregisterNetworkCallback(this);}catch(RuntimeException ignored){ }
        }
    }
    private RouteObserver watchRoute(boolean physical){
        ConnectivityManager manager=getSystemService(ConnectivityManager.class);
        RouteObserver observer=manager==null?null:new RouteObserver(manager,physical);
        if(observer==null){
            send(physical?"private-route":"route",null,"0",null,0);
            return null;
        }
        observer.sample.report();
        try {
            if(physical && Build.VERSION.SDK_INT>=31){
                NetworkRequest request=new NetworkRequest.Builder()
                    .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                    .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                    .build();
                manager.registerBestMatchingNetworkCallback(request,observer,ui);
            }else if(!physical)manager.registerDefaultNetworkCallback(observer,ui);
            else return null;
            return observer;
        }catch(RuntimeException unavailable){
            observer.close();
            return null;
        }
    }
    private void syncPhysicalRoute(String state){
        boolean active=visible && network!=null && ("online".equals(state)||"starting".equals(state));
        if(active){
            if(physicalRoute==null)physicalRoute=watchRoute(true);
        }else if(physicalRoute!=null){
            physicalRoute.close();
            physicalRoute=null;
            send("private-route",null,"0",null,0);
        }
    }
    private void forgetRoute(){
        if(systemRoute!=null)systemRoute.close();
        if(physicalRoute!=null)physicalRoute.close();
        systemRoute=null;
        physicalRoute=null;
    }
    private void showPrivateNetwork(boolean download){
        if(!foreground() || session || signal!=null || page==null || !hasWindowFocus())return;
        Intent intent = download
            ? new Intent(Intent.ACTION_VIEW, Uri.parse("https://tailscale.com/download/android"))
            : new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
                .setPackage("com.tailscale.ipn").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try { startActivity(intent); }
        catch (android.content.ActivityNotFoundException | SecurityException unavailable) {
            notice(download?"无法打开浏览器，请访问 tailscale.com/download/android":"无法打开 Tailscale，请先从官网下载并登录");
        }
    }

    @SuppressWarnings("deprecation")
    @Override protected void onCreate(Bundle state){
        super.onCreate(state);
        updates=new PocketUpdates(this);
        displayRecovery=new DisplayRecovery(this);
        documents=new PocketDocuments(this);
        if(!getPackageManager().hasSystemFeature(PackageManager.FEATURE_LEANBACK)){
            network=PhoneFactory.create(this,stateName->ui.post(()->{
                if(network!=null){
                    syncPhysicalRoute(stateName);
                    send("private-state",network.scope(),stateName,null,0);
                }
            }));
        }
        pairs=new PairVault(new java.io.File(getNoBackupFilesDir(),"lan-pairs"),new DeviceKey());
        receive(getIntent());
        setIntent(new Intent());
        frame=new FrameLayout(this);
        setContentView(frame);
        if(Build.VERSION.SDK_INT>=30){
            getWindow().setDecorFitsSystemWindows(false);
            frame.setOnApplyWindowInsetsListener((root,insets)->{
                Insets safe=insets.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.displayCutout()|WindowInsets.Type.ime());
                root.setPadding(safe.left,safe.top,safe.right,safe.bottom);
                return WindowInsets.CONSUMED;
            });
            frame.requestApplyInsets();
        }
        if(Build.VERSION.SDK_INT>=33){
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT,this::goBack);
        }
        createPage();
    }

    @SuppressLint("SetJavaScriptEnabled")
    @SuppressWarnings("deprecation")
    private void createPage(){
        try{
            WebView.setWebContentsDebuggingEnabled(false);
            page=new WebView(this);
            page.setBackgroundColor(Color.TRANSPARENT);
            page.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
            CookieManager.getInstance().setAcceptCookie(false);
            CookieManager.getInstance().setAcceptThirdPartyCookies(page,false);
            WebSettings settings=page.getSettings();
            settings.setJavaScriptEnabled(true);
            settings.setDomStorageEnabled(true);
            settings.setUseWideViewPort(true);
            settings.setAllowFileAccess(false);
            settings.setAllowContentAccess(false);
            settings.setAllowFileAccessFromFileURLs(false);
            settings.setAllowUniversalAccessFromFileURLs(false);
            settings.setJavaScriptCanOpenWindowsAutomatically(false);
            settings.setSupportMultipleWindows(false);
            settings.setGeolocationEnabled(false);
            settings.setMediaPlaybackRequiresUserGesture(false);
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
            settings.setSafeBrowsingEnabled(true);
            settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
            page.setWebViewClient(new LocalSite(this));
            page.setWebChromeClient(new WebChromeClient(){
                @Override public boolean onShowFileChooser(WebView view,ValueCallback<Uri[]> callback,FileChooserParams params){
                    if(view!=page||!ready||!LocalSite.HOME.equals(view.getUrl())){
                        callback.onReceiveValue(null);return true;
                    }
                    return documents.choose(callback,params);
                }
                @Override public void onPermissionRequest(PermissionRequest req){requestMedia(req);}
                @Override public void onPermissionRequestCanceled(PermissionRequest req){
                    if(req==permission)permission=null;
                }
            });
            frame.addView(page,new FrameLayout.LayoutParams(-1,-1));
            page.loadUrl(LocalSite.HOME);
            ui.postDelayed(()->{
                if(!ready&&foreground()&&page!=null)unavailable();
            },14000);
        }catch(RuntimeException issue){unavailable();}
    }
    private void unavailable(){
        if(isFinishing()||isDestroyed())return;
        new AlertDialog.Builder(this).setTitle("无法载入连接界面")
            .setMessage("请更新 Android 系统 WebView 后再试。也可在兼容浏览器中打开可信的原始邀请。")
            .setPositiveButton("关闭",(dialog,which)->finish()).setCancelable(false).show();
    }
    void lostRenderer(){
        detach();
        if(page!=null){frame.removeView(page);page.destroy();page=null;}
        if(!isFinishing()&&!isDestroyed())new AlertDialog.Builder(this).setTitle("连接界面已停止")
            .setMessage("本次会话已断开，请重新载入邀请。")
            .setPositiveButton("重新载入",(dialog,which)->createPage())
            .setNegativeButton("退出",(dialog,which)->finish()).setCancelable(false).show();
    }

    boolean foreground(){return visible&&!isFinishing()&&!isDestroyed();}
    private void receive(Intent intent){
        if(intent==null||!Intent.ACTION_SEND.equals(intent.getAction())||!"text/plain".equals(intent.getType()))return;
        try{
            CharSequence item=intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
            if(item!=null&&item.length()<=1024)sharedText=item.toString().trim();
            else sharedText="";
        }catch(RuntimeException ignored){sharedText="";}
        deliver();
    }
    @Override protected void onNewIntent(Intent intent){
        super.onNewIntent(intent);
        receive(intent);
        setIntent(new Intent());
    }
    private void deliver(){
        if(!ready||sharedText==null)return;
        String text=sharedText;
        sharedText=null;
        // Only populate an invitation preview. The user must start every connection.
        send("invite",null,text,null,0);
    }
    private boolean allowed(int code) {
        return ready&&foreground()&&(code==CAMERA?scanning&&!session:code==MICROPHONE&&session&&!scanning);
    }
    private void requestMedia(PermissionRequest req){
        String[] resources=req.getResources();
        boolean video=resources.length==1&&PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resources[0]);
        boolean audio=resources.length==1&&PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resources[0]);
        int request=video?CAMERA:MICROPHONE;
        String permissionName=video?Manifest.permission.CAMERA:Manifest.permission.RECORD_AUDIO;
        if((!video&&!audio)||permission!=null||!allowed(request)
            ||!LocalSite.ORIGIN.equals(req.getOrigin().toString().replaceAll("/$",""))){
            req.deny();return;
        }
        if(checkSelfPermission(permissionName)==PackageManager.PERMISSION_GRANTED){
            req.grant(new String[]{video?PermissionRequest.RESOURCE_VIDEO_CAPTURE:PermissionRequest.RESOURCE_AUDIO_CAPTURE});
        }else{
            permission=req;requesting=request;
            requestPermissions(new String[]{permissionName},request);
        }
    }
    @Override public void onRequestPermissionsResult(int code,String[] perms,int[] results){
        super.onRequestPermissionsResult(code,perms,results);
        if(code==PocketUpdates.NOTIFICATION_REQUEST){updates.onPermission();return;}
        PermissionRequest pending=permission;
        if(code!=requesting||pending==null)return;
        permission=null;
        String expected=code==CAMERA?Manifest.permission.CAMERA:Manifest.permission.RECORD_AUDIO;
        if(allowed(code)&&perms.length==1&&expected.equals(perms[0])&&results.length==1
           &&results[0]==PackageManager.PERMISSION_GRANTED){
            pending.grant(new String[]{code==CAMERA?PermissionRequest.RESOURCE_VIDEO_CAPTURE:PermissionRequest.RESOURCE_AUDIO_CAPTURE});
        }else pending.deny();
    }
    private void scanner(boolean value){
        scanning=value&&!session&&foreground();
        if(!scanning&&permission!=null&&requesting==CAMERA){permission.deny();permission=null;}
    }

    void attach(){
        if(bridge!=null||page==null||!LocalSite.HOME.equals(page.getUrl()))return;
        WebMessagePort[] ports=page.createWebMessageChannel();
        bridge=ports[0];
        bridge.setWebMessageCallback(new WebMessagePort.WebMessageCallback(){
            @Override public void onMessage(WebMessagePort source,WebMessage message){
                if(source!=bridge||page==null||!LocalSite.HOME.equals(page.getUrl()))return;
                String data=message.getData();
                if(data==null||data.length()>220000)return;
                try{dispatch(new JSONObject(data));}
                catch(JSONException|RuntimeException e){notice("请求没有完成，请重试");}
            }
        });
        page.postWebMessage(new WebMessage("starferry-pocket-v1",new WebMessagePort[]{ports[1]}),Uri.parse(LocalSite.ORIGIN));
    }
    void detach(){
        localWake.cancel();
        ready=false;
        scanner(false);
        stopSignal();
        if(bridge!=null){bridge.close();bridge=null;}
        if(permission!=null){permission.deny();permission=null;}
        if(documents!=null)documents.clear();
        setSession(false);
        awake(false);orient(false);
        if(fullscreen)full(false);
    }
    private void send(String type,String id,String raw,String message,long offset){
        if(bridge==null||!ready)return;
        try{
            JSONObject packet=new JSONObject().put("type",type);
            if(id!=null)packet.put("id",id);
            if(raw!=null)packet.put("raw",raw);
            if(message!=null)packet.put("message",message);
            if("saved".equals(type)||"progress".equals(type)||"pair-status".equals(type))packet.put("offset",offset);
            bridge.postMessage(new WebMessage(packet.toString()));
        }catch(JSONException|IllegalStateException ignored){ }
    }
    void reply(String type,String id,String message,long offset){send(type,id,null,message,offset);}
    void notice(String text){send("notice",null,null,text,0);}

    private void dispatch(JSONObject item) throws JSONException {
        String type=item.getString("type");
        if("ready".equals(type)){
            if(ready)return;
            ready=true;
            updates.report();
            if(displayRecovery.software||(page!=null&&page.isAttachedToWindow()&&!page.isHardwareAccelerated()))
                send("software-display",null,null,null,0);
            if(systemRoute!=null)systemRoute.sample.report();
            if(physicalRoute!=null)physicalRoute.sample.report();
            if(network!=null)send("private-state",network.scope(),network.state(),null,0);
            if(getPackageManager().hasSystemFeature(PackageManager.FEATURE_LEANBACK)){
                if(page!=null)page.requestFocus();
                send("television",null,null,null,0);
            }
            deliver();return;
        }
        if(!ready)return;
        boolean value=item.optBoolean("value",false);
        switch(type){
            case "release-action":updates.action(item.optString("action"));return;
            case "dispose":detach();return;
            case "private-action":
                if(network!=null&&foreground()&&hasWindowFocus()&&!session&&signal==null)
                    network.action(item.optString("command",""));
                return;
            case "open-mesh":showPrivateNetwork(false);return;
            case "get-mesh":showPrivateNetwork(true);return;
            case "awake":awake(value&&session);return;
            case "landscape":orient(value&&session);return;
            case "fullscreen":full(value&&session);return;
            case "camera":scanner(value);return;
            case "tap":
                long now=android.os.SystemClock.elapsedRealtime();
                if(value&&session&&foreground()&&hasWindowFocus()&&page!=null&&now-lastTap>=65){
                    lastTap=now;
                    page.performHapticFeedback(android.view.HapticFeedbackConstants.VIRTUAL_KEY);
                }
                return;
            case "session":
                setSession(value);
                if(value)scanner(false);
                if(!value){documents.endSession();awake(false);orient(false);if(fullscreen)full(false);}
                return;
            case "exit":
                if(session)return;
                if(value)confirmExit();else finish();
                return;
            default:break;
        }
        String id=item.optString("id","");
        if(!id.matches("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"))return;
        switch(type){
            case "screen-mode":displayMode(id);return;
            case "local-wake":
                if(item.length()==4)localWake.ask(id,item.getString("address"),item.getString("mac"));
                else reply("wake-error",id,"唤醒信息不完整",0);
                return;
            case "nearby":findComputers(id);return;
            case "pair-check":case "pair-forget":case "pair-clear":
                pairAction(id,type,item);return;
            case "open":localWake.cancel();connect(id,item.getString("origin"),item.getString("fp"),
                item.optString("target",""),item.optString("pair","none"),item.optBoolean("internal",false));return;
            case "send":
                if(id.equals(signalId)&&signal!=null)signal.send(item.getString("raw"));
                return;
            case "close":if(id.equals(signalId))stopSignal();return;
            case "reserve":case "append":case "verify":case "drop":
                documents.receive(type,id,item.getString("key"),item,session);return;
            case "create":documents.create(id,item.getString("name"),item.getLong("size"),null);return;
            case "export":documents.create(id,item.getString("name"),item.getLong("size"),item.getString("key"));return;
            case "write":case "finish":case "abort":documents.accept(type,id,item);return;
            default:break;
        }
    }

    @SuppressWarnings("deprecation")
    private void displayMode(String id) {
        // Read dimensions and refresh only. Display identities, positions
        // and app contents are never needed or sent to another endpoint.
        String answer=null;
        if(foreground())try{
            android.view.Display screen=Build.VERSION.SDK_INT>=30?getDisplay():getWindowManager().getDefaultDisplay();
            if(screen!=null){
                android.view.Display.Mode mode=screen.getMode();
                int w=mode.getPhysicalWidth(), h=mode.getPhysicalHeight();
                int rotation=screen.getRotation();
                boolean rotated=rotation==android.view.Surface.ROTATION_90||rotation==android.view.Surface.ROTATION_270;
                int hz=Math.round(screen.getRefreshRate());
                answer=(rotated?h:w)+" "+(rotated?w:h)+" "+(hz>0&&hz<=1000?hz:0);
            }
        }catch(RuntimeException ignored){}
        send("screen-mode",id,answer,null,0);
    }
    private void findComputers(String id){
        if(session||signal!=null||!foreground()||finding||scanning){
            reply("nearby-error",id,"请回到首页，等待上一次查找结束",0);return;
        }
        final WebMessagePort source=bridge;
        finding=true;
        dialer.execute(()->{
            String results=null;
            try{
                ConnectivityManager manager=getSystemService(ConnectivityManager.class);
                Network network=manager.getActiveNetwork();
                NetworkCapabilities caps=network==null?null:manager.getNetworkCapabilities(network);
                LinkProperties links=network==null?null:manager.getLinkProperties(network);
                if(caps!=null&&links!=null&&!caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
                    &&(caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)||caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))){
                    for(LinkAddress address:links.getLinkAddresses()){
                        if(!(address.getAddress() instanceof Inet4Address)||address.getAddress().isLoopbackAddress()
                            ||!SignalClient.local(address.getAddress().getHostAddress()))continue;
                        Nearby probe=new Nearby((Inet4Address)address.getAddress(),address.getPrefixLength());
                        results=probe.find().toString();
                        break;
                    }
                }
            }catch(Exception ignored){results=null;}
            final String response=results;
            ui.post(()->{
                finding=false;
                if(bridge!=source)return;
                if(response==null||session||signal!=null||!foreground()){
                    reply("nearby-error",id,"请连接同一局域网，检查本地网络权限后重试",0);return;
                }
                send("nearby-results",id,response,null,0);
            });
        });
    }

    private void pairAction(String id,String action,JSONObject request){
        final WebMessagePort source=bridge;
        if(!"pair-check".equals(action)&&(session||signal!=null||!foreground())){
            reply("pair-error",id,"请先关闭连接再管理配对",0);return;
        }
        pairIO.execute(()->{
            try{
                long expires=0;
                if("pair-clear".equals(action))pairs.clear();
                else{
                    PairVault.Target target=new PairVault.Target(request.getString("origin"),request.getString("fp"),request.getString("target"));
                    if("pair-forget".equals(action))pairs.remove(target);
                    else{
                        PairVault.Entry entry=pairs.read(target,System.currentTimeMillis());
                        if(entry!=null)expires=entry.expires;
                    }
                }
                final long until=expires;
                ui.post(()->{if(bridge==source)reply("pair-status",id,null,until);});
            }catch(Exception bad){
                ui.post(()->{if(bridge==source)reply("pair-error",id,"无法访问本机配对，可移除后重新申请",0);});
            }
        });
    }

    private void connect(String id,String origin,String fingerprint,String target,String pair,boolean internal){
        stopSignal();
        if(!foreground()){reply("fail",id,"请回到应用前台后连接",0);return;}
        try{
            SignalClient next=new SignalClient(origin,fingerprint,pairs,target,pair,
                saved->ui.post(()->{
                    if(id.equals(signalId))notice(saved?"已保存局域网配对，下次仍需电脑端确认":"本次连接可用，未能保存配对，请检查手机存储");
                }),new SignalClient.Listener(){
                public void opened(){ui.post(()->{if(id.equals(signalId))reply("open",id,null,0);});}
                public void message(String text){ui.post(()->{if(id.equals(signalId))send("data",id,text,null,0);});}
                public void closed(boolean permanent,String message){
                    ui.post(()->{
                        if(!id.equals(signalId))return;
                        signalId=null;signal=null;
                        reply(permanent?"fail":"closed",id,message,0);
                    });
                }
            });
            SignalClient.PrivateAccess path=network==null?null:network.access();
            boolean privatePeer=SignalClient.privateHost(SignalClient.target(origin,fingerprint).getHost());
            if(internal!=(privatePeer&&path!=null)){
                next.close();
                reply("closed",id,"专网状态已经改变，请确认连接方式",0);
                return;
            }
            if(internal)next.usePrivate(path);
            signal=next;signalId=id;
            dialer.execute(next::start);
        }catch(IllegalArgumentException bad){
            reply("fail",id,"请检查完整的局域网邀请或自托管域名",0);
        }
    }
    private void stopSignal(){
        signalId=null;
        if(signal!=null){signal.close();signal=null;}
    }

    private void awake(boolean enable){
        if(enable)getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }
    private void orient(boolean landscape){
        int requested=landscape?ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE:ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED;
        if(getRequestedOrientation()!=requested)try{setRequestedOrientation(requested);}catch(IllegalStateException ignored){}
    }
    @SuppressWarnings("deprecation")
    private void full(boolean enable){
        fullscreen=enable;
        if(Build.VERSION.SDK_INT>=30){
            WindowInsetsController controller=getWindow().getInsetsController();
            if(controller==null)return;
            int bars=WindowInsets.Type.systemBars();
            if(enable){
                controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                controller.hide(bars);
            }else controller.show(bars);
        }else{
            int flags=View.SYSTEM_UI_FLAG_FULLSCREEN|View.SYSTEM_UI_FLAG_HIDE_NAVIGATION|View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY;
            View decor=getWindow().getDecorView();
            int previous=decor.getSystemUiVisibility();
            decor.setSystemUiVisibility(enable?previous|flags:previous&~flags);
        }
    }
    private void confirmExit(){
        if(!foreground())return;
        new AlertDialog.Builder(this).setTitle("暂存文件会被清空")
            .setMessage("请先确认文件已经保存到设备，退出后将无法恢复手机暂存。")
            .setPositiveButton("退出",(dialog,which)->finish()).setNegativeButton("返回",null).show();
    }
    private void goBack(){
        if(!ready){finish();return;}
        send("back",null,null,null,0);
    }
    @SuppressWarnings("deprecation")
    @Override public void onBackPressed(){goBack();}
    @Override protected void onActivityResult(int code,int status,Intent intent){
        super.onActivityResult(code,status,intent);
        documents.result(code,status,intent);
    }
    @Override protected void onStart(){
        super.onStart();visible=true;
        updates.start();
        ui.removeCallbacks(dormant);
        ui.removeCallbacks(stopPrivate);
        if(network!=null)send("private-state",network.scope(),network.state(),null,0);
        if(systemRoute==null)systemRoute=watchRoute(false);
        if(network!=null)syncPhysicalRoute(network.state());
        if(page!=null)page.onResume();
        send("visible",null,null,null,0);
    }
    @Override protected void onPause(){
        localWake.cancel();
        super.onPause();
    }
    @Override protected void onStop(){
        visible=false;
        forgetRoute();
        scanner(false);
        send("hidden",null,null,null,0);
        if(permission!=null){permission.deny();permission=null;}
        if(page!=null)page.onPause();
        if(!documents.picker())ui.postDelayed(dormant,30000);
        super.onStop();
    }
    @Override protected void onDestroy(){
        updates.close();
        forgetRoute();
        ui.removeCallbacksAndMessages(null);
        detach();
        if(network!=null){network.close();network=null;}
        dialer.shutdownNow();
        pairIO.shutdown();
        documents.close();
        if(page!=null){frame.removeView(page);page.destroy();page=null;}
        super.onDestroy();
    }
}
