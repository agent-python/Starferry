package app.starferry.pocket;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;
import java.util.Base64;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONObject;

/** Independent of Android so the real parser can be tested against signed release files. */
final class UpdateFeed {
    static final String ORIGIN="https://starferry.bruceai.cn";
    static final String BASIC="app.starferry.pocket", HOME="app.starferry.home";
    final String file, version, sha;
    final long size, code;
    private UpdateFeed(String name,String version,String sha,long size,long code) {
        this.file=name;this.version=version;this.sha=sha;this.size=size;this.code=code;
    }
    static void require(boolean condition) throws IOException {
        if(!condition)throw new IOException("Release validation failed");
    }
    static UpdateFeed decode(String raw,String id) throws Exception {
        require(raw.length()<=8192 && (BASIC.equals(id)||HOME.equals(id)));
        JSONObject envelope=new JSONObject(raw);
        require(envelope.length()==2);
        byte[] signed=Base64.getDecoder().decode(envelope.getString("payload"));
        byte[] sig=Base64.getDecoder().decode(envelope.getString("signature"));
        require(Base64.getEncoder().encodeToString(signed).equals(envelope.getString("payload"))
                && Base64.getEncoder().encodeToString(sig).equals(envelope.getString("signature")));
        Signature verifier=Signature.getInstance("SHA256withRSA");
        verifier.initVerify(KeyFactory.getInstance("RSA").generatePublic(
                new X509EncodedKeySpec(Base64.getDecoder().decode(ReleaseIdentity.SPKI))));
        verifier.update(signed);
        require(verifier.verify(sig));
        JSONObject feed=new JSONObject(new String(signed,StandardCharsets.UTF_8));
        require(feed.getInt("schema")==2 && feed.length()==6);
        String version=feed.getString("version");
        require(version.matches("(0|[1-9][0-9]{0,5})([.](0|[1-9][0-9]{0,5})){2}"));
        boolean home=HOME.equals(id);
        JSONObject part=feed.getJSONObject(home?"private":"android");
        String file="Starferry-Android-"+(home?"Private-":"")+version+"-preview.1.apk";
        long size=part.getLong("size"), code=part.getLong("code");
        String hash=part.getString("sha");
        require(part.length()==5&&file.equals(part.getString("file"))&&id.equals(part.getString("id")));
        require(size>0&&size<=(256L<<20)&&code>0&&code<=2100000000L&&hash.matches("[0-9a-f]{64}"));
        return new UpdateFeed(file,version,hash,size,code);
    }
    private static HttpsURLConnection open(String suffix,int timeout) throws Exception {
        HttpsURLConnection conn=(HttpsURLConnection)new URL(ORIGIN+suffix).openConnection();
        conn.setConnectTimeout(10000);conn.setReadTimeout(timeout);
        conn.setInstanceFollowRedirects(false);conn.setUseCaches(false);
        conn.setRequestProperty("Accept-Encoding","identity");
        return conn;
    }
    static String fetch() throws Exception {
        HttpsURLConnection conn=open("/updates-v2.json",12000);
        try {
            require(conn.getResponseCode()==200);
            try(InputStream in=conn.getInputStream();ByteArrayOutputStream out=new ByteArrayOutputStream()){
                copy(in,out,8192);
                return out.toString("UTF-8");
            }
        }finally{conn.disconnect();}
    }
    static long copy(InputStream in,OutputStream out,long limit) throws Exception {
        long size=0;byte[] b=new byte[16384];
        for(int n;(n=in.read(b))!=-1;) {
            size+=n;require(size<=limit&&!Thread.currentThread().isInterrupted());
            out.write(b,0,n);
        }
        return size;
    }
    String path(){return "/packages/v"+version+"/"+file;}
    void verify(InputStream in,OutputStream out) throws Exception {
        MessageDigest digest=MessageDigest.getInstance("SHA-256");
        java.security.DigestOutputStream stream=new java.security.DigestOutputStream(out,digest);
        require(copy(in,stream,size)==size);
        byte[] got=digest.digest();
        for(int i=0;i<got.length;i++)require((got[i]&255)==Integer.parseInt(sha.substring(i*2,i*2+2),16));
    }
    void download(OutputStream out) throws Exception {
        HttpsURLConnection conn=open(path(),30000);
        try {
            require(conn.getResponseCode()==200);
            try(InputStream in=conn.getInputStream()){verify(in,out);}
        }finally{conn.disconnect();}
    }
}
