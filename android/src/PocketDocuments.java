package app.starferry.pocket;

import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient.FileChooserParams;
import java.io.IOException;
import java.io.OutputStream;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/** Explicit Storage Access Framework selections only. No storage permissions or filesystem paths. */
final class PocketDocuments {
    private static final int OPEN = 50;
    private static final int SAVE = 51;
    private static final long LIMIT = 300L * 1024 * 1024;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final PocketActivity owner;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final ExecutorService incoming=Executors.newSingleThreadExecutor();
    private final PrivateInbox received;
    private int queued;
    private int generation;
    private ValueCallback<Uri[]> upload;
    private Save job;
    private boolean choosing;
    private boolean multiple;

    private static final class Save {
        final String id;
        final long total;
        final String source;
        volatile boolean aborted;
        boolean writing;
        long offset;
        OutputStream stream;
        Save(String id, long size,String source) { this.id=id; total=size; this.source=source; }
        void close() throws IOException {
            OutputStream active=stream;
            stream=null;
            if(active!=null)active.close();
        }
    }

    PocketDocuments(PocketActivity owner) {
        this.owner=owner;
        received=new PrivateInbox(owner.getCacheDir());
        incoming.execute(()->{try{received.prepare();}catch(IOException|RuntimeException ignored){}});
    }

    void receive(String type,String id,String key,JSONObject data,boolean session) {
        if(!PrivateInbox.valid(key))return;
        if("drop".equals(type)){incoming.execute(()->received.remove(key));return;}
        if(!session||queued>=12||("reserve".equals(type)&&!owner.foreground())){
            owner.reply("failure",id,"请在会话前台接收文件",0);return;
        }
        long size=data.optLong("size",-1),offset=data.optLong("offset",-1);
        String raw=data.optString("raw",""),hash=data.optString("hash","");
        int epoch=generation;
        queued++;
        incoming.execute(()->{
            long position=0;
            String error=null;
            try{
                switch(type){
                    case "reserve":received.begin(key,size);break;
                    case "append":
                        if(raw.length()>174764||raw.isEmpty())throw new IOException();
                        position=received.append(key,offset,Base64.decode(raw,Base64.NO_WRAP));
                        break;
                    case "verify":position=received.verify(key,offset,hash);break;
                    default:throw new IOException();
                }
            }catch(PrivateInbox.Full e){error="手机暂存空间不足，请先保存并移除已接收文件";}
            catch(IOException|RuntimeException e){
                if(!"reserve".equals(type))received.remove(key);
                error="手机暂存失败，请检查空间或重新接收";
            }
            final String reason=error;
            final long end=position;
            main.post(()->{
                queued--;
                if(epoch==generation)owner.reply(reason==null?"saved":"failure",id,reason,end);
            });
        });
    }
    void endSession(){incoming.execute(()->received.clear(true));}
    boolean picker() { return choosing || upload!=null; }

    boolean choose(ValueCallback<Uri[]> callback, FileChooserParams params) {
        if (picker() || !owner.foreground()) { callback.onReceiveValue(null); return true; }
        upload=callback;
        try {
            Intent open=new Intent(Intent.ACTION_OPEN_DOCUMENT);
            open.addCategory(Intent.CATEGORY_OPENABLE);
            String[] types=params.getAcceptTypes();
            boolean images=types!=null&&types.length>0;
            if(images)for(String type:types)if(!type.startsWith("image/"))images=false;
            open.setType(images?"image/*":"*/*");
            multiple=params.getMode()==FileChooserParams.MODE_OPEN_MULTIPLE;
            open.putExtra(Intent.EXTRA_ALLOW_MULTIPLE,multiple);
            owner.startActivityForResult(open,OPEN);
        } catch(RuntimeException e) {
            upload=null;
            callback.onReceiveValue(null);
            owner.notice("无法打开系统文件选择器");
        }
        return true;
    }

    private static boolean valid(Uri uri) {
        return uri!=null && ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())
            && uri.getAuthority()!=null && !uri.getAuthority().isEmpty();
    }

    void result(int request, int code, Intent data) {
        boolean ok=code==Activity.RESULT_OK&&data!=null;
        if(request==OPEN && upload!=null) {
            ValueCallback<Uri[]> done=upload;
            upload=null;
            LinkedHashSet<Uri> uris=new LinkedHashSet<>();
            if(ok){
                if(valid(data.getData()))uris.add(data.getData());
                ClipData items=data.getClipData();
                for(int i=0;items!=null&&i<items.getItemCount()&&uris.size()<(multiple?256:1);i++){
                    Uri uri=items.getItemAt(i).getUri();
                    if(valid(uri))uris.add(uri);
                }
            }
            done.onReceiveValue(uris.isEmpty()?null:uris.toArray(new Uri[0]));
            return;
        }
        if(request!=SAVE||!choosing)return;
        choosing=false;
        final Save current=job;
        if(current==null)return;
        if(!ok||!valid(data.getData())) {
            job=null;
            owner.reply("cancelled",current.id,null,0);
            return;
        }
        final Uri target=data.getData();
        current.writing=true;
        worker.execute(()->{
            try {
                if(current.aborted)return;
                current.stream=owner.getContentResolver().openOutputStream(target,"w");
                if(current.stream==null)throw new IOException();
                if(current.source!=null){
                    received.export(current.source,current.total,current.stream,()->current.aborted,
                        n->main.post(()->{if(job==current&&!current.aborted)owner.reply("progress",current.id,null,n);}));
                    current.close();
                    current.offset=current.total;
                    acknowledge(current,true);
                }else acknowledge(current,false);
            }catch(Exception e){fail(current);}
        });
    }

    static String mime(String name){
        String lower=name.toLowerCase(Locale.ROOT);
        if(lower.endsWith(".png"))return "image/png";
        if(lower.endsWith(".webm"))return "video/webm";
        if(lower.endsWith(".mp4"))return "video/mp4";
        if(lower.endsWith(".json"))return "application/json";
        if(lower.endsWith(".zip"))return "application/zip";
        if(lower.endsWith(".txt"))return "text/plain";
        return "application/octet-stream";
    }

    void create(String id,String name,long size,String source){
        if(job!=null||picker()||!owner.foreground()||size<0||size>(source==null?LIMIT:PrivateInbox.LIMIT)||name.isEmpty()
           ||(source!=null&&!PrivateInbox.valid(source))
           ||name.length()>232||name.matches("(?s).*[\\\\/\\p{Cntrl}\\u202a-\\u202e\\u2066-\\u2069].*")
           ||name.equals(".")||name.equals("..")){
            owner.reply("failure",id,"当前无法保存，请返回前台后重试",0);return;
        }
        try{
            job=new Save(id,size,source);
            choosing=true;
            Intent intent=new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType(mime(name));
            intent.putExtra(Intent.EXTRA_TITLE,name);
            owner.startActivityForResult(intent,SAVE);
        }catch(RuntimeException issue){
            choosing=false;
            job=null;
            owner.reply("failure",id,"无法打开系统保存窗口",0);
        }
    }

    void accept(String type,String id,JSONObject data){
        final Save current=job;
        if(current==null||!current.id.equals(id))return;
        if("abort".equals(type)){abort(current);return;}
        if(current.source!=null||choosing||current.writing||data.optLong("offset",-1)!=current.offset){fail(current);return;}
        final String raw=data.optString("raw","");
        final boolean finish="finish".equals(type);
        if(finish?current.offset!=current.total:raw.isEmpty()||raw.length()>65536){fail(current);return;}
        current.writing=true;
        worker.execute(()->{
            if(current.aborted)return;
            try{
                if(current.stream==null)throw new IOException();
                if(finish)current.close();
                else {
                    byte[] bytes=Base64.decode(raw,Base64.NO_WRAP);
                    if(bytes.length<1||bytes.length>49152||current.offset+bytes.length>current.total)
                        throw new IOException();
                    current.stream.write(bytes);
                    current.offset+=bytes.length;
                }
                acknowledge(current,finish);
            }catch(Exception e){fail(current);}
        });
    }

    private void acknowledge(Save current,boolean finish){
        main.post(()->{
            if(job!=current||current.aborted)return;
            current.writing=false;
            if(finish)job=null;
            owner.reply("saved",current.id,null,current.offset);
        });
    }
    private void fail(Save current){
        main.post(()->{
            if(job!=current||current.aborted)return;
            abort(current);
            owner.reply("failure",current.id,"保存失败，请检查可用空间和目标位置，清理未写完的文件",0);
        });
    }
    private void abort(Save current){
        current.aborted=true;
        if(job==current)job=null;
        worker.execute(()->{try{current.close();}catch(IOException ignored){}});
    }
    void clear(){
        generation++;
        incoming.execute(()->received.clear(false));
        if(upload!=null){upload.onReceiveValue(null);upload=null;}
        if(job!=null)abort(job);
    }
    void close(){clear();worker.shutdown();incoming.shutdown();}
}
