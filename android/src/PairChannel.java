package app.starferry.pocket;

import java.io.IOException;
import java.security.GeneralSecurityException;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Apply a local pair only to the first join on the exact, already verified WSS channel.
 * The application page can ask to use it but cannot retrieve or supply the stored pass.
 */
final class PairChannel {
    interface Result { void saved(boolean success); }
    private final PairVault vault;
    private final PairVault.Target target;
    private final String mode;
    private final Result report;
    private PairVault.Entry entry;
    private boolean first=true,waiting=false,closed=false;

    PairChannel(PairVault vault,String origin,String fp,String hostId,String mode,Result report){
        if(!"none".equals(mode)&&!"request".equals(mode)&&!"paired".equals(mode))throw new IllegalArgumentException();
        this.vault=vault;
        this.mode=mode;
        this.report=report;
        target="none".equals(mode)?null:new PairVault.Target(origin,fp,hostId);
    }

    // Called on a network thread after the certificate and endpoint were verified.
    void ready() throws GeneralSecurityException,IOException {
        if(!"paired".equals(mode))return;
        PairVault.Entry loaded=vault.read(target,System.currentTimeMillis());
        if(loaded==null)throw new GeneralSecurityException("Pair unavailable");
        synchronized(this){if(!closed)entry=loaded;}
    }

    synchronized String outgoing(String raw) throws JSONException {
        if(closed)throw new IllegalStateException();
        JSONObject packet=new JSONObject(raw);
        String type=packet.getString("type");
        if(packet.has("paired")||packet.has("remember"))throw new IllegalArgumentException();
        if(!first){
            if("join".equals(type)||"resume".equals(type))throw new IllegalArgumentException();
            return raw;
        }
        first=false;
        if(target==null)return raw;
        if(!"join".equals(type)||!target.id.equals(packet.get("target"))||packet.getInt("version")!=1)
            throw new IllegalArgumentException();
        if("paired".equals(mode)){
            if(entry==null||entry.expires<=System.currentTimeMillis()||!"".equals(packet.get("code")))
                throw new IllegalArgumentException();
            packet.put("paired",entry.pass);
            entry=null;
        }else{
            if(!(packet.get("code") instanceof String)||!packet.getString("code").matches("[0-9]{8}|[a-zA-Z0-9_-]{32}"))
                throw new IllegalArgumentException();
            packet.put("remember",true);
            waiting=true;
        }
        return packet.toString();
    }

    // Called on the socket thread. Never forward a long-lived pass to the WebView.
    String incoming(String raw) throws JSONException {
        JSONObject packet=new JSONObject(raw);
        boolean hadPass=packet.has("pass");
        JSONObject pass=packet.optJSONObject("pass");
        packet.remove("pass");
        if("start".equals(packet.optString("type",""))){
            boolean accept;
            synchronized(this){
                if(first||closed)throw new IllegalStateException();
                accept=waiting;
                waiting=false;
            }
            if(target!=null){
                JSONObject info=packet.getJSONObject("info");
                if(!target.id.equals(info.get("hostId"))||!"lan".equals(info.get("route")))
                    throw new IllegalArgumentException();
                if(accept&&pass!=null){
                    try{
                        vault.save(target,pass.getString("key"),pass.getLong("expires"),System.currentTimeMillis());
                        report.saved(true);
                    }catch(Exception unavailable){report.saved(false);}
                }
            }
        }
        return hadPass?packet.toString():raw;
    }

    synchronized void close(){closed=true;waiting=false;entry=null;}
}
