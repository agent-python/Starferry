package app.starferry.pocket;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Base64;
import javax.crypto.spec.SecretKeySpec;
import org.json.JSONObject;

/** Desktop JVM tests of the Android protocol using a stand-in AES key, never the app's keystore. */
public final class PairCheck {
    private static final String ORIGIN="https://127.0.0.1:43826";
    private static final String HOST="112345678";
    private static final String FP="c".repeat(64);
    private static final long NOW=System.currentTimeMillis();
    private static final String PASS=randomKey();
    interface Task {void run() throws Exception;}
    private static String randomKey(){
        byte[] raw=new byte[32];
        new SecureRandom().nextBytes(raw);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(raw);
    }
    private static void ok(boolean condition){
        if(!condition)throw new AssertionError("Pairing check did not hold");
    }
    private static void reject(Task action){
        try{action.run();}catch(Exception expected){return;}
        throw new AssertionError("Invalid pairing input was accepted");
    }
    static PairVault vault(File dir,String key){
        SecretKeySpec test=new SecretKeySpec(Base64.getUrlDecoder().decode(key),"AES");
        return new PairVault(dir,create->test);
    }
    private static String start(String who,String route,String pass,long expires)throws Exception{
        return new JSONObject().put("type","start")
            .put("info",new JSONObject().put("hostId",who).put("route",route))
            .put("pass",new JSONObject().put("key",pass).put("expires",expires)).toString();
    }
    private static String join(String who,String code)throws Exception{
        return new JSONObject().put("type","join").put("target",who).put("version",1).put("code",code).toString();
    }
    static void run(File dir)throws Exception{
        String secret=randomKey();
        PairVault vault=vault(dir,secret);
        PairVault.Target target=new PairVault.Target(ORIGIN,FP,HOST);
        PairVault.Target changed=new PairVault.Target(ORIGIN,"2".repeat(64),HOST);
        reject(()->new PairVault.Target("https://relay.example.net","","112345678"));
        reject(()->new PairVault.Target(ORIGIN,FP,"1123"));
        reject(()->new PairVault.Target(ORIGIN,"",HOST));
        ok(vault.read(target,NOW)==null);
        reject(()->vault.save(target,PASS,NOW-1,NOW));
        reject(()->vault.save(target,"invalid",NOW+1,NOW));
        vault.save(target,PASS,NOW+PairVault.LIFETIME*3,NOW);
        ok(vault.read(target,NOW).expires==NOW+PairVault.LIFETIME);
        ok(vault.read(changed,NOW)==null);
        ok(vault.read(new PairVault.Target(ORIGIN,FP,"912345678"),NOW)==null);
        ok(vault.read(new PairVault.Target("https://127.0.0.1:43827",FP,HOST),NOW)==null);
        File record=new File(dir,target.name());
        File other=new File(dir,changed.name());
        byte[] sealed=Files.readAllBytes(record.toPath());
        ok(!new String(sealed,StandardCharsets.ISO_8859_1).contains(PASS));
        vault.save(target,PASS,NOW+10000,NOW);
        byte[] resealed=Files.readAllBytes(record.toPath());
        ok(!Arrays.equals(Arrays.copyOf(sealed,12),Arrays.copyOf(resealed,12)));
        ok(vault(dir,secret).read(target,NOW).pass.equals(PASS));
        reject(()->vault(dir,randomKey()).read(target,NOW));
        Files.copy(record.toPath(),other.toPath());
        reject(()->vault.read(changed,NOW));
        vault.remove(changed);
        Files.write(record.toPath(),new byte[4]);
        reject(()->vault.read(target,NOW));
        vault.save(target,PASS,NOW+10000,NOW);
        ok(vault.read(target,NOW+10000)==null&&!record.exists());
        int[] flags={0,0};
        PairChannel.Result results=saved->flags[saved?0:1]++;
        PairChannel offer=new PairChannel(vault,ORIGIN,FP,HOST,"request",results);
        offer.ready();
        String outgoing=offer.outgoing(join(HOST,"12345678"));
        ok(new JSONObject(outgoing).getBoolean("remember"));
        reject(()->offer.outgoing(join(HOST,"12345678")));
        String raw=start(HOST,"lan",PASS,NOW+300000);
        ok(!offer.incoming(raw).contains(PASS)&&flags[0]==1&&flags[1]==0);
        offer.incoming(raw);
        ok(flags[0]==1);
        offer.close();
        PairChannel use=new PairChannel(vault,ORIGIN,FP,HOST,"paired",results);
        use.ready();
        ok(new JSONObject(use.outgoing(join(HOST,""))).getString("paired").equals(PASS));
        ok(!use.incoming(raw).contains(PASS));
        reject(()->use.outgoing(join(HOST,"")));
        use.close();
        PairChannel mismatch=new PairChannel(vault,ORIGIN,FP,HOST,"paired",results);
        mismatch.ready();
        reject(()->mismatch.outgoing(join("512345678","")));
        PairChannel direct=new PairChannel(vault,ORIGIN,FP,HOST,"none",results);
        direct.ready();
        direct.outgoing(join(HOST,"12345678"));
        ok(!direct.incoming(raw).contains(PASS)&&flags[0]==1);
        vault.remove(target);
        PairChannel missing=new PairChannel(vault,ORIGIN,FP,HOST,"paired",results);
        reject(missing::ready);
        for(String invalid:new String[]{start("987654321","lan",PASS,NOW+100000),start(HOST,"relay",PASS,NOW+100000)}){
            PairChannel bad=new PairChannel(vault,ORIGIN,FP,HOST,"request",results);
            bad.outgoing(join(HOST,"12345678"));
            reject(()->bad.incoming(invalid));
            ok(!record.exists());
        }
        PairChannel late=new PairChannel(vault,ORIGIN,FP,HOST,"request",results);
        late.outgoing(join(HOST,"12345678"));
        late.close();
        reject(()->late.incoming(raw));
        ok(!record.exists());
        PairChannel expired=new PairChannel(vault,ORIGIN,FP,HOST,"request",results);
        expired.outgoing(join(HOST,"12345678"));
        ok(!expired.incoming(start(HOST,"lan",PASS,NOW-1)).contains(PASS));
        ok(flags[1]==1&&!record.exists());
        for(int i=0;i<24;i++)vault.save(new PairVault.Target(ORIGIN,FP,String.valueOf(123456700+i)),randomKey(),NOW+90000,NOW);
        reject(()->vault.save(target,PASS,NOW+90000,NOW));
        File marker=new File(dir,"unrelated.txt");
        Files.write(marker.toPath(),new byte[]{1});
        vault.clear();
        ok(marker.isFile()&&dir.listFiles().length==1);
        Files.delete(marker.toPath());
    }
}
