package app.starferry.pocket;

import android.content.Context;
import com.klethron.tsnet.NodeStatus;
import com.klethron.tsnet.StateStore;
import com.klethron.tsnet.TailnetNode;
import java.io.File;
import java.io.IOException;
import java.net.Socket;
import java.net.UnknownHostException;
import java.security.GeneralSecurityException;
import java.time.Duration;

/** All node calls execute off the activity thread. No packet-level VPN or installed service. */
final class AndroidNetwork implements PrivateSession.Factory {
    private final File folder;
    private final Context context;
    private final DeviceKey keys=new DeviceKey(true);
    private volatile String marker;
    private static File parent(Context context){
        File base=context.getNoBackupFilesDir();
        try{return base.getCanonicalFile();}catch(IOException blocked){return base;}
    }
    AndroidNetwork(Context context){
        folder=new File(parent(context),"private-node-v1");
        this.context=context;
        marker=PrivateRecords.scope(folder);
    }
    String scope(){return marker;}
    @Override public boolean saved(){return PrivateRecords.hasSaved(folder);}
    @Override public void clear()throws IOException {
        try(PrivateRecords records=new PrivateRecords(folder,keys)){
            marker=null;
            keys.forget();
            records.clear();
        }catch(GeneralSecurityException e){throw new IOException("Private storage unavailable",e);}
    }
    @Override public PrivateSession.Node open() throws IOException {
        PrivateRecords records=new PrivateRecords(folder,keys);
        try{
            marker=records.ensureScope();
            TailnetNode client=TailnetNode.start(context,new StateStore(){
                @Override public byte[] read(String key)throws IOException{return records.read(key);}
                @Override public void write(String key,byte[] data)throws IOException{records.write(key,data);}
            },"starferry-phone");
            return new Active(client,records);
        }catch(IOException|RuntimeException|LinkageError e){
            records.close();
            throw e;
        }
    }
    private static final class Active implements PrivateSession.Node {
        private final TailnetNode client;
        private final PrivateRecords records;
        private volatile NodeStatus last;
        Active(TailnetNode client,PrivateRecords records){this.client=client;this.records=records;}
        @Override public PrivateSession.Update poll() throws IOException{
            NodeStatus value=client.awaitStatus(last,Duration.ofMillis(500));
            last=value;
            PrivateSession.State state;
            switch(value.state()){
                case RUNNING: state=PrivateSession.State.READY;break;
                case NEEDS_APPROVAL: state=PrivateSession.State.APPROVAL;break;
                case NEEDS_LOGIN:
                    if(value.revocation()==NodeStatus.Revocation.NODE_REMOVED)state=PrivateSession.State.REVOKED;
                    else if(value.revocation()==NodeStatus.Revocation.KEY_EXPIRED)state=PrivateSession.State.EXPIRED;
                    else state=PrivateSession.State.LOGIN;
                    break;
                case STOPPED: state=PrivateSession.State.STOPPED;break;
                default: state=PrivateSession.State.STARTING;break;
            }
            return new PrivateSession.Update(state,value.loginUrl());
        }
        @Override public void renew()throws IOException {client.login();}
        @Override public void logout()throws IOException {client.logout(Duration.ofSeconds(10));}
        @Override public Socket connect(String host,int timeout)throws IOException {
            NodeStatus current=last;
            if(current==null || current.state()!=NodeStatus.State.RUNNING ||
                    current.loginUrl()!=null || !SignalClient.privateHost(host))throw new IOException("Not available");
            // Only a listed peer is valid. Never resolve or follow a subnet
            // route, use an exit node, or connect to an arbitrary port.
            for(NodeStatus.Peer peer:current.peers()){
                Socket result=PrivateSocket.dialListed(host,peer.dnsName(),peer.addresses(),timeout,
                    (address,budget)->PrivateSocket.wrap(client.connect(
                        address.getHostAddress(),43826,Duration.ofMillis(budget))));
                if(result!=null)return result;
            }
            throw new UnknownHostException("Unlisted device");
        }
        @Override public void close()throws IOException{
            last=null;
            try{client.close();}finally{records.close();}
        }
    }
}
