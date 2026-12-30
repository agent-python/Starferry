package app.starferry.pocket;

import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Only LAN invitations with a pinned leaf can be paired. Storage is independent of WebView. */
final class PairVault {
    static final long LIFETIME=30L*24*60*60*1000;
    private static final int NONCE_BYTES=12, TAG_BITS=128, PASS_BYTES=43;
    private static final int LENGTH=NONCE_BYTES+TAG_BITS/8+8+8+PASS_BYTES;
    private final File root;
    private final Keys keys;

    interface Keys {
        SecretKey key(boolean create) throws IOException,GeneralSecurityException;
    }
    static final class Entry {
        final long expires;
        final String pass;
        Entry(long expires,String pass){this.expires=expires;this.pass=pass;}
    }
    static final class Target {
        final String id;
        private final byte[] aad;
        Target(String origin,String fingerprint,String hostId){
            if(!SignalClient.local(SignalClient.target(origin,fingerprint).getHost())
                    ||hostId==null||!hostId.matches("[1-9][0-9]{8}"))throw new IllegalArgumentException();
            id=hostId;
            aad=("starferry.lan.v1\n"+origin+"\n"+hostId+"\n"+fingerprint).getBytes(StandardCharsets.UTF_8);
        }
        String name(){
            try{
                byte[] hash=MessageDigest.getInstance("SHA-256").digest(aad);
                StringBuilder key=new StringBuilder();
                for(byte b:hash)key.append(Integer.toHexString(256+(b&255)).substring(1));
                return key+".pair";
            }catch(GeneralSecurityException invalid){throw new IllegalStateException(invalid);}
        }
    }

    PairVault(File root,Keys keys){this.root=root;this.keys=keys;}

    synchronized void save(Target target,String pass,long expires,long now) throws IOException,GeneralSecurityException {
        if(pass==null||!pass.matches("[a-zA-Z0-9_-]{43}")||expires<=now)throw new IllegalArgumentException();
        long until=Math.min(expires,now+LIFETIME);
        if(!root.isDirectory()&&!root.mkdirs()&&!root.isDirectory())throw new IOException("No storage");
        File dest=new File(root,target.name());
        File[] known=root.listFiles(f->f.getName().matches("[0-9a-f]{64}\\.pair"));
        if(known==null||!dest.exists()&&known.length>=24)throw new IOException("Storage full");
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE,keys.key(true));
        cipher.updateAAD(target.aad);
        byte[] nonce=cipher.getIV();
        if(nonce.length!=NONCE_BYTES)throw new GeneralSecurityException("Unexpected provider");
        byte[] plain=ByteBuffer.allocate(16+PASS_BYTES).putLong(now).putLong(until)
            .put(pass.getBytes(StandardCharsets.US_ASCII)).array();
        byte[] bytes;
        try{bytes=ByteBuffer.allocate(LENGTH).put(nonce).put(cipher.doFinal(plain)).array();}
        finally{Arrays.fill(plain,(byte)0);}
        File staging=File.createTempFile("pending-",".tmp",root);
        try{
            Files.write(staging.toPath(),bytes);
            Files.move(staging.toPath(),dest.toPath(),StandardCopyOption.REPLACE_EXISTING,StandardCopyOption.ATOMIC_MOVE);
        }finally{Files.deleteIfExists(staging.toPath());}
    }

    synchronized Entry read(Target target,long now) throws IOException,GeneralSecurityException {
        File dest=new File(root,target.name());
        if(!dest.exists())return null;
        if(!dest.isFile()||dest.length()!=LENGTH)throw new IOException("Invalid local record");
        byte[] bytes=Files.readAllBytes(dest.toPath());
        if(bytes.length!=LENGTH)throw new IOException("Unexpected local record size");
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE,keys.key(false),new GCMParameterSpec(TAG_BITS,bytes,0,NONCE_BYTES));
        cipher.updateAAD(target.aad);
        byte[] plain=cipher.doFinal(bytes,NONCE_BYTES,bytes.length-NONCE_BYTES);
        try{
            ByteBuffer fields=ByteBuffer.wrap(plain);
            long created=fields.getLong(),expires=fields.getLong();
            if(created>now+60_000||expires>created+LIFETIME||expires<=now){
                remove(target);
                return null;
            }
            String pass=new String(plain,16,PASS_BYTES,StandardCharsets.US_ASCII);
            if(!pass.matches("[a-zA-Z0-9_-]{43}"))throw new GeneralSecurityException("Invalid key");
            return new Entry(expires,pass);
        }finally{Arrays.fill(plain,(byte)0);}
    }

    synchronized void remove(Target target) throws IOException{
        Files.deleteIfExists(new File(root,target.name()).toPath());
    }
    synchronized void clear() throws IOException{
        if(!root.exists())return;
        File[] list=root.listFiles(f->f.isFile()&&f.getName().matches("[0-9a-f]{64}\\.pair|pending-[0-9]+\\.tmp"));
        if(list==null)throw new IOException("Storage unavailable");
        for(File file:list)Files.deleteIfExists(file.toPath());
    }
}
