package app.starferry.pocket;

import java.io.Closeable;
import java.io.IOException;
import java.net.Socket;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;
import java.util.regex.Pattern;

/**
 * Native, app-scoped login controller. No UI thread waits on a network call.
 * A controller and every route it issues are scoped to the current activity.
 * The browser authorization URL never goes to WebView, storage or logs.
 */
final class PrivateSession implements AutoCloseable {
    interface Node extends Closeable {
        Update poll() throws IOException;
        Socket connect(String host,int timeout) throws IOException;
        void renew() throws IOException;
        void logout() throws IOException;
    }
    interface Factory {
        Node open() throws IOException;
        boolean saved();
        void clear() throws IOException;
    }
    enum State { STARTING, LOGIN, APPROVAL, READY, EXPIRED, REVOKED, STOPPED }
    static final class Update {
        final State state;
        final String url;
        Update(State state,String url){this.state=state;this.url=url;}
    }
    private static final Pattern URL=Pattern.compile("https://login\\.tailscale\\.com/a/[A-Za-z0-9_-]{4,256}");
    private final ExecutorService work=Executors.newSingleThreadExecutor();
    private final Factory factory;
    private final Consumer<String> listener;
    private String state;
    private String url;
    private long generation;
    private long path;
    private boolean destroyed;
    private boolean logout;
    private Node live;
    private String request;

    PrivateSession(Factory factory,Consumer<String> listener) {
        this.factory=factory;
        this.listener=listener;
        state=factory.saved()?"saved":"off";
    }
    synchronized String state(){return state;}
    synchronized String browserUrl(){return !destroyed&&"login".equals(state)?url:null;}
    synchronized boolean awaitingBrowser(){return "login".equals(state)||"approval".equals(state);}
    private void set(String next){
        if(!state.equals(next)) {
            state=next;
            if(!destroyed)listener.accept(next);
        }
    }
    synchronized void start(){
        if(destroyed || request!=null)return;
        url=null;
        live=null;
        logout=false;
        request="run";
        long id=++generation;
        set("starting");
        work.execute(()->loop(id));
    }
    synchronized void stop(){
        if(destroyed||logout)return;
        if(request==null){set(factory.saved()?"saved":"off");return;}
        if(!"run".equals(request))return;
        url=null;
        live=null;
        request="stop";
        set("stopping");
    }
    synchronized void signOut(){
        if(destroyed || !"run".equals(request) || !"online".equals(state))return;
        logout=true;
        live=null;
        url=null;
        set("ending");
    }
    synchronized void forget(){
        if(destroyed||request!=null)return;
        request="forget";
        set("ending");
        work.execute(()->{
            boolean done=false;
            try{factory.clear();done=true;}
            catch(IOException|RuntimeException ignored){}
            synchronized(this){
                request=null;
                set(done?"cleared":"clear-failed");
            }
        });
    }
    private synchronized boolean running(long id){
        return (!destroyed||logout) && generation==id && "run".equals(request);
    }
    private synchronized boolean signingOut(){return logout;}
    private synchronized void change(long id,Node node,String status,String login){
        if(!running(id)||logout)return;
        Node next="online".equals(status)?node:null;
        if(live!=next)path++;
        live=next;
        url=login;
        set(status);
    }
    private void loop(long id){
        String finish=null;
        boolean cleared=false, serverRemoved=false;
        try {
            if(!running(id))return;
            try(Node node=factory.open()){
                boolean renewed=false;
                long since=System.nanoTime();
                while(running(id)){
                    if(signingOut()){
                        node.logout();
                        serverRemoved=true;
                        break;
                    }
                    Update value=node.poll();
                    if(!running(id)||signingOut())continue;
                    if((value.state!=State.READY || value.url!=null) && System.nanoTime()-since>300_000_000_000L) {
                        finish="timeout";
                        break;
                    }
                    switch(value.state){
                        case READY:
                            if(value.url==null){
                                renewed=false;
                                since=System.nanoTime();
                                change(id,node,"online",null);
                            }else change(id,node,"starting",null);
                            break;
                        case APPROVAL: change(id,node,"approval",null);break;
                        case LOGIN:
                            if(value.url!=null){
                                if(!URL.matcher(value.url).matches())throw new IOException("Invalid login host");
                                change(id,node,"login",value.url);
                            }else change(id,node,"starting",null);
                            break;
                        case EXPIRED:
                            if(!renewed){
                                change(id,node,"starting",null);
                                node.renew();
                                renewed=true;
                            }else if(value.url!=null){
                                if(!URL.matcher(value.url).matches())throw new IOException("Invalid login host");
                                change(id,node,"login",value.url);
                            }else change(id,node,"starting",null);
                            break;
                        case REVOKED: finish="revoked";break;
                        case STOPPED: finish="failed";break;
                        default: change(id,node,"starting",null);break;
                    }
                    if(finish!=null)break;
                }
            }
            if(serverRemoved){factory.clear();cleared=true;}
        }catch(IOException|RuntimeException|LinkageError unavailable){
            finish="failed";
        }finally{
            synchronized(this){
                if(id==generation){
                    request=null;
                    live=null;
                    url=null;
                    if(logout)set(cleared?"cleared":serverRemoved?"clear-failed":"logout-failed");
                    else set(finish!=null?finish:factory.saved()?"saved":"off");
                    logout=false;
                }
            }
        }
    }

    // A selected private path never silently falls back to the OS network.
    // Each successful connect must still belong to the node that issued it.
    synchronized SignalClient.PrivateAccess access(){
        if(destroyed)return PrivateSession::offline;
        if(request==null)return "off".equals(state)||"saved".equals(state)||"cleared".equals(state)
                ?null:PrivateSession::offline;
        Node active=live;
        long id=path;
        return (peer,timeout)->{
            if(!SignalClient.privateHost(peer)||!current(active,id))return offline(peer,timeout);
            Socket socket=active.connect(peer,timeout);
            if(!current(active,id)){
                socket.close();
                return offline(peer,timeout);
            }
            return socket;
        };
    }
    private synchronized boolean current(Node node,long id){
        return node!=null && node==live && path==id && !destroyed && !logout;
    }
    private static Socket offline(String ignored,int unused)throws IOException{
        throw new IOException("Private access unavailable");
    }
    @Override public synchronized void close(){
        if(destroyed)return;
        destroyed=true;
        live=null;
        url=null;
        work.shutdown();
    }
}
