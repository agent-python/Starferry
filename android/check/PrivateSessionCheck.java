package app.starferry.pocket;

import java.io.IOException;
import java.net.Socket;
import java.util.ArrayList;
import java.util.List;
import java.util.function.BooleanSupplier;
import static app.starferry.pocket.PrivateCheck.require;
import static app.starferry.pocket.PrivateCheck.reject;

final class PrivateSessionCheck {
    private static final String TEST="https://login.tailscale.com/a/TEST_ONLY";
    private static final String PEER="100.96.40.11";
    private static final class TestNode implements PrivateSession.Factory,PrivateSession.Node {
        volatile PrivateSession.Update status=new PrivateSession.Update(PrivateSession.State.STARTING,null);
        volatile boolean saved,opened;
        volatile boolean failLogout,cleared;
        volatile int logouts,renewed,starts,connections,polls;
        @Override public PrivateSession.Node open(){
            if(opened)throw new AssertionError("Two active identities");
            opened=true;
            starts++;
            return this;
        }
        @Override public boolean saved(){return saved;}
        @Override public void clear(){require(!opened);saved=false;cleared=true;}
        @Override public void close(){opened=false;}
        @Override public PrivateSession.Update poll() throws IOException {
            try{Thread.sleep(8);}catch(InterruptedException e){throw new IOException(e);}
            polls++;
            return status;
        }
        @Override public void renew(){renewed++;}
        @Override public void logout() throws IOException {logouts++;if(failLogout)throw new IOException("offline");}
        @Override public Socket connect(String host,int timeout)throws IOException{
            require(opened&&PEER.equals(host)&&timeout>0);
            connections++;
            return new Socket();
        }
        void update(String state,String link){status=new PrivateSession.Update(PrivateSession.State.valueOf(state),link);}
    }
    private static void await(BooleanSupplier ready)throws Exception {
        long start=System.nanoTime();
        while(!ready.getAsBoolean()){
            if(System.nanoTime()-start>2_000_000_000L)throw new AssertionError("No transition");
            Thread.sleep(5);
        }
    }
    private static void state(PrivateSession session,String want)throws Exception{
        try{await(()->session.state().equals(want));}
        catch(AssertionError issue){throw new AssertionError("Expected "+want+", got "+session.state(),issue);}
    }
    static void run()throws Exception{
        TestNode node=new TestNode();
        List<String> sent=new ArrayList<>();
        try(PrivateSession session=new PrivateSession(node,sent::add)){
            state(session,"off");
            require(session.access()==null&&node.starts==0);
            session.start();
            session.start();
            state(session,"starting");
            node.update("LOGIN",TEST);
            state(session,"login");
            require(node.starts==1&&TEST.equals(session.browserUrl()));
            reject(()->session.access().connect(PEER,40));
            node.update("APPROVAL",TEST);
            state(session,"approval");
            require(session.browserUrl()==null);
            node.update("READY",null);
            node.saved=true;
            state(session,"online");
            SignalClient.PrivateAccess access=session.access();
            access.connect(PEER,50).close();
            reject(()->access.connect("192.168.0.1",10));
            require(node.connections==1);
            node.update("STARTING",null);
            state(session,"starting");
            reject(()->access.connect(PEER,10));
            node.update("READY",null);
            state(session,"online");
            reject(()->access.connect(PEER,10));
            session.access().connect(PEER,10).close();
            session.stop();
            state(session,"saved");
            require(!node.opened&&session.access()==null);
            session.start();
            state(session,"online");
            require(node.starts==2);
            reject(()->access.connect(PEER,50));
            node.update("EXPIRED",null);
            await(()->node.renewed==1);
            node.update("EXPIRED",TEST);
            state(session,"login");
            int snapshots=node.polls, events=sent.size();
            await(()->node.polls>snapshots+3);
            require(session.state().equals("login")&&sent.size()==events&&node.renewed==1);
            node.update("READY",TEST);
            state(session,"starting");
            reject(()->session.access().connect(PEER,10));
            node.update("READY",null);
            state(session,"online");
            node.update("EXPIRED",null);
            await(()->node.renewed==2);
            node.update("READY",null);
            state(session,"online");
            node.failLogout=true;
            session.signOut();
            state(session,"logout-failed");
            require(!node.opened&&node.saved&&node.logouts==1);
            reject(()->session.access().connect(PEER,10));
            node.failLogout=false;
            session.start();state(session,"online");
            session.signOut();state(session,"cleared");
            require(!node.opened&&!node.saved&&node.logouts==2&&node.cleared);
            for(String invalid:new String[]{"http://login.tailscale.com/a/TEST_ONLY",
                    TEST+"?credential=x",TEST+"#x",TEST+"/../x","https://login.tailscale.com.test/a/TEST_ONLY",
                    "https://user@login.tailscale.com/a/TEST_ONLY"}){
                node.update("LOGIN",invalid);
                session.start();state(session,"failed");
                require(session.browserUrl()==null);
                reject(()->session.access().connect(PEER,10));
            }
            node.update("REVOKED",TEST);
            session.start();state(session,"revoked");
            require(session.browserUrl()==null);
            node.cleared=false;
            session.forget();state(session,"cleared");
            require(node.cleared);
            node.update("READY",null);
            session.start();state(session,"online");
        }
        await(()->!node.opened);
        require(sent.stream().noneMatch(s->s.contains("TEST")||s.contains("https")||s.contains(PEER)));
        System.out.println("Private sessions: user activation, approval, restart, expiry, stale route, logout, revocation, invalid URLs and lifecycle passed");
    }
}
