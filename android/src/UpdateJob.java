package app.starferry.pocket;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import java.io.File;
import java.util.concurrent.TimeUnit;

public final class UpdateJob extends JobService {
    static final String CHANNEL="version-reminders";
    static final int NOTIFY=155, JOB=15501;
    static final long DAY=TimeUnit.DAYS.toMillis(1);
    static SharedPreferences prefs(Context c){return c.getSharedPreferences("star.updates.v2",Context.MODE_PRIVATE);}
    static boolean automatic(Context c){return prefs(c).getBoolean("auto",true);}
    @SuppressWarnings("deprecation")
    static PackageInfo self(Context c)throws PackageManager.NameNotFoundException {
        return c.getPackageManager().getPackageInfo(c.getPackageName(),PackageManager.GET_SIGNING_CERTIFICATES);
    }
    static long current(Context c){
        try{return self(c).getLongVersionCode();}catch(PackageManager.NameNotFoundException e){return Long.MAX_VALUE;}
    }
    @SuppressWarnings("deprecation")
    static void verifyPackage(Context c,File file,UpdateFeed entry)throws Exception {
        PackageInfo local=self(c);
        PackageInfo other=c.getPackageManager().getPackageArchiveInfo(file.getAbsolutePath(),PackageManager.GET_SIGNING_CERTIFICATES);
        UpdateFeed.require(other!=null&&local.packageName.equals(other.packageName)&&other.getLongVersionCode()==entry.code
            &&other.getLongVersionCode()>local.getLongVersionCode()&&(entry.version+"-preview.1").equals(other.versionName));
        UpdateFeed.require(local.signingInfo!=null&&other.signingInfo!=null);
        Signature[] first=local.signingInfo.getApkContentsSigners(),second=other.signingInfo.getApkContentsSigners();
        UpdateFeed.require(first!=null&&second!=null&&first.length==1&&second.length==1&&first[0].equals(second[0]));
    }
    static UpdateFeed cached(Context c){
        String raw=prefs(c).getString("feed",null);
        if(raw!=null)try{
            UpdateFeed entry=UpdateFeed.decode(raw,c.getPackageName());
            if(entry.code>current(c))return entry;
        }catch(Exception ignored){}
        return null;
    }
    static boolean due(Context c){
        long now=System.currentTimeMillis(),last=prefs(c).getLong("checked",0);
        return automatic(c)&&(last>now||now-last>=DAY);
    }
    static boolean notifications(Context c) {
        NotificationManager n=c.getSystemService(NotificationManager.class);
        if(n==null||!n.areNotificationsEnabled())return false;
        NotificationChannel channel=n.getNotificationChannel(CHANNEL);
        return channel==null || channel.getImportance()!=NotificationManager.IMPORTANCE_NONE;
    }
    static void schedule(Context c){
        try{
            JobScheduler jobs=c.getSystemService(JobScheduler.class);
            if(jobs==null)return;
            if(!automatic(c)||!notifications(c)){jobs.cancel(JOB);return;}
            if(jobs.getPendingJob(JOB)==null)jobs.schedule(new JobInfo.Builder(JOB,new ComponentName(c,UpdateJob.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPeriodic(DAY).build());
        }catch(RuntimeException ignored){/* A foreground check is still available. */}
    }
    static synchronized void check(Context c, boolean manual) throws Exception {
        if(!manual&&!due(c))return;
        String raw=UpdateFeed.fetch();
        UpdateFeed entry=UpdateFeed.decode(raw,c.getPackageName());
        if(!manual&&(!automatic(c)||Thread.currentThread().isInterrupted()))return;
        prefs(c).edit().putString("feed",raw).putLong("checked",System.currentTimeMillis()).apply();
        if(!manual)remind(c,entry);
    }
    static void remind(Context c,UpdateFeed entry){
        try {
            if(entry==null||!automatic(c)||entry.code<=current(c)||!notifications(c)||prefs(c).getLong("notified",-1)>=entry.code)return;
            NotificationManager n=c.getSystemService(NotificationManager.class);
            n.createNotificationChannel(new NotificationChannel(CHANNEL,"版本更新",NotificationManager.IMPORTANCE_DEFAULT));
            PendingIntent intent=PendingIntent.getActivity(c,0,new Intent(c,PocketActivity.class)
                .setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP|Intent.FLAG_ACTIVITY_CLEAR_TOP),PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
            n.notify(NOTIFY,new Notification.Builder(c,CHANNEL).setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle("星渡 "+entry.version+" 可供更新").setContentText("打开应用，在「版本更新」中查看并确认安装。")
                .setAutoCancel(true).setContentIntent(intent).build());
            prefs(c).edit().putLong("notified",entry.code).apply();
        }catch(RuntimeException ignored){}
    }
    private Thread task;
    @Override public boolean onStartJob(JobParameters request){
        if(!due(this))return false;
        task=new Thread(()->{
            try{check(getApplicationContext(),false);}catch(Exception ignored){}
            if(!Thread.currentThread().isInterrupted())jobFinished(request,false);
        },"star-release-check");
        task.start();return true;
    }
    @Override public boolean onStopJob(JobParameters request){
        if(task!=null)task.interrupt();
        return false;
    }
}
