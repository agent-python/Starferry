package app.starferry.pocket;

import android.Manifest;
import android.app.AlertDialog;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

final class PocketUpdates {
    private final PocketActivity owner;
    private final Context app;
    private final ExecutorService worker=Executors.newSingleThreadExecutor();
    private boolean busy,closed;
    private String message="";
    static final int NOTIFICATION_REQUEST=746;
    PocketUpdates(PocketActivity context){owner=context;app=context.getApplicationContext();}
    void close(){closed=true;worker.shutdownNow();}
    void start(){
        UpdateJob.schedule(app);
        if(!busy && UpdateJob.notifications(app))UpdateJob.remind(app,UpdateJob.cached(app));
        File existing=UpdateFiles.file(app);
        if(!busy&&existing.isFile()&&(UpdateJob.cached(app)==null||System.currentTimeMillis()-existing.lastModified()>UpdateJob.DAY))
            existing.delete();
        if(!busy&&UpdateJob.due(app))check(false);
        else report();
    }
    void report(){
        if(closed||!owner.foreground())return;
        try{
            UpdateFeed available=UpdateJob.cached(app);
            JSONObject state=new JSONObject().put("automatic",UpdateJob.automatic(app)).put("busy",busy)
                .put("current",UpdateJob.self(app).versionName)
                .put("notifications",UpdateJob.notifications(app))
                .put("checked",UpdateJob.prefs(app).getLong("checked",0)).put("message",message);
            if(available!=null)state.put("version",available.version).put("bytes",available.size);
            owner.updateReport(state.toString());
        }catch(Exception ignored){}
    }
    private void done(String status){
        owner.runOnUiThread(()->{if(!closed){busy=false;message=status;report();}});
    }
    private void check(boolean manual){
        busy=true;message="正在检查版本…";report();
        worker.execute(()->{
            try {
                UpdateJob.check(app,manual);
                done(UpdateJob.cached(app)!=null?"已核对官方发布清单":"当前无需更新");
            } catch(Exception e){
                done("暂时无法验证更新清单，当前版本可继续使用。");
            }
        });
    }
    void onPermission(){
        UpdateJob.schedule(app);
        UpdateJob.remind(app,UpdateJob.cached(app));
        message=UpdateJob.notifications(app)?"已开启系统更新提醒":"未开启系统通知，仍可在应用内查看。";
        report();
    }
    void action(String choice){
        if(closed||busy||!owner.mayUpdate())return;
        switch(choice){
            case "check":check(true);return;
            case "auto-on":case "auto-off":
                boolean enabled="auto-on".equals(choice);
                UpdateJob.prefs(app).edit().putBoolean("auto",enabled).apply();
                if(!enabled)app.getSystemService(NotificationManager.class).cancel(UpdateJob.NOTIFY);
                UpdateJob.schedule(app);
                message=enabled?"每天检查一次":"已关闭自动检查";report();
                if(enabled&&UpdateJob.due(app))check(false);
                return;
            case "notifications":
                if(Build.VERSION.SDK_INT>=33&&app.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED){
                    owner.requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS},NOTIFICATION_REQUEST);
                }else open(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE,app.getPackageName()));
                return;
            case "install":
                UpdateFeed entry=UpdateJob.cached(app);
                if(entry==null){check(true);return;}
                new AlertDialog.Builder(owner).setTitle("更新至 "+entry.version)
                    .setMessage("将从星渡官网下载本版本对应的 APK，约 "+((entry.size+99999)/100000)/10.0+" MB。核对文件、包名和签名后交给系统确认。原有收藏将保留，无需卸载。")
                    .setNegativeButton("取消",null).setPositiveButton("继续",(dialog,i)->{
                       if(owner.updateIdle()&&!closed&&!busy)download(entry);
                    }).show();
                return;
            default:break;
        }
    }
    private void open(Intent intent){
        if(closed||!owner.foreground())return;
        try{owner.startActivity(intent);}
        catch(RuntimeException ignored){message="未找到对应的系统界面，请在系统设置中检查。";report();}
    }
    private void download(UpdateFeed expected){
        busy=true;message="正在核对并下载更新…";report();
        worker.execute(()->{
            File tmp=null;
            try{
                UpdateJob.check(app,true);
                UpdateFeed item=UpdateJob.cached(app);
                UpdateFeed.require(item!=null&&item.code==expected.code&&item.sha.equals(expected.sha));
                File apk=UpdateFiles.file(app);
                boolean present=false;
                if(apk.isFile() && apk.length()==item.size)try(FileInputStream in=new FileInputStream(apk)){
                    item.verify(in,new OutputStream(){@Override public void write(int i){} @Override public void write(byte[] b,int off,int len){}});
                    present=true;
                }catch(Exception ignored){}
                if(!present){
                    tmp=File.createTempFile("star-update-",".apk",app.getCacheDir());
                    try(FileOutputStream out=new FileOutputStream(tmp)){item.download(out);out.getFD().sync();}
                    UpdateJob.verifyPackage(app,tmp,item);
                    UpdateFeed.require(tmp.renameTo(apk));
                }
                UpdateJob.verifyPackage(app,apk,item);
                owner.runOnUiThread(()->owner.getWindow().getDecorView().post(()->install(item)));
            }catch(Exception e){done("无法完成下载或校验，请检查网络和可用空间后重试。原应用未改动。");}
            finally{if(tmp!=null)tmp.delete();}
        });
    }
    private void install(UpdateFeed item){
        busy=false;
        if(closed)return;
        if(!owner.mayUpdate()){message="下载完成，请回到设备页点更新继续。";report();return;}
        if(!app.getPackageManager().canRequestPackageInstalls()){
            message="系统需要安装来源授权。返回后请再点一次更新。";report();
            new AlertDialog.Builder(owner).setTitle("由 Android 确认安装")
              .setMessage("如需继续，前往系统设置允许星渡安装应用，再返回点击更新。安装完成后可关闭此权限。")
              .setNegativeButton("取消",null).setPositiveButton("打开系统设置",(d,i)->
                open(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,Uri.parse("package:"+app.getPackageName())))).show();
            return;
        }
        message="请在系统安装界面确认更新 "+item.version+"。";report();
        open(new Intent(Intent.ACTION_VIEW).setDataAndType(UpdateFiles.uri(app),"application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
    }
}
