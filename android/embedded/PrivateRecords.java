package app.starferry.pocket;

import java.io.Closeable;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.channels.FileChannel;
import java.nio.channels.FileLock;
import java.nio.channels.OverlappingFileLockException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;

/**
 * One store per Android app profile, below getNoBackupFilesDir(). Only the
 * native node sees record names or plaintext. One writer for its lifetime.
 */
final class PrivateRecords implements Closeable {
    private static final int IV=12, TAG=16, MAX=16*1024*1024;
    private final File root;
    private final PairVault.Keys keys;
    private final FileChannel file;
    private final FileLock lock;
    private final File temp;

    PrivateRecords(File folder, PairVault.Keys keys) throws IOException {
        this.root=folder;
        this.keys=keys;
        if(!root.isDirectory()&&!root.mkdirs()&&!root.isDirectory())throw new IOException("No private storage");
        if(!root.getCanonicalFile().equals(root.getAbsoluteFile()))throw new IOException("Invalid private directory");
        this.temp=new File(root,"record.part");
        file=FileChannel.open(new File(root,"active.lock").toPath(),StandardOpenOption.WRITE,
                StandardOpenOption.CREATE,LinkOption.NOFOLLOW_LINKS);
        try {
            try { lock=file.tryLock(); }
            catch(OverlappingFileLockException busy){ throw new IOException("Store busy",busy); }
            if(lock==null)throw new IOException("Store busy");
            Files.deleteIfExists(temp.toPath());
        } catch(IOException|RuntimeException e) {
            file.close();
            throw e;
        }
    }
    private void check() throws IOException {
        if(!lock.isValid())throw new IOException("Store closed");
    }
    private static byte[] context(String name) throws IOException {
        if(name==null || name.length()>65536)throw new IOException("Invalid record");
        return ("starferry.android.node.v1\n"+name).getBytes(StandardCharsets.UTF_8);
    }
    private File record(byte[] context) throws GeneralSecurityException {
        StringBuilder base=new StringBuilder();
        for(byte value:MessageDigest.getInstance("SHA-256").digest(context)){
            base.append(Character.forDigit((value&255)>>>4,16));
            base.append(Character.forDigit(value&15,16));
        }
        return new File(root,base+".state");
    }
    static boolean hasSaved(File folder) {
        String[] names=folder.list();
        if(names!=null)for(String name:names)if(name.matches("[a-f0-9]{64}\\.state"))return true;
        return false;
    }
    // A local generation label, independent of credentials or Tailscale IDs.
    // It lets the UI retire a visit after the process missed the logout event.
    static String scope(File folder) {
        String[] names=folder.list();
        String found=null;
        if(names!=null)for(String name:names)if(name.matches("[a-f0-9]{32}\\.scope")){
            if(found!=null)return null;
            found=name.substring(0,32);
        }
        return found;
    }
    synchronized String ensureScope()throws IOException{
        check();
        String label=scope(root);
        if(label!=null)return label;
        String token=java.util.UUID.randomUUID().toString().replace("-","");
        Files.createFile(new File(root,token+".scope").toPath());
        if(!token.equals(scope(root)))throw new IOException("Ambiguous local identity");
        return token;
    }
    synchronized byte[] read(String name) throws IOException {
        check();
        byte[] aad=context(name);
        try {
            File target=record(aad);
            if(Files.notExists(target.toPath(),LinkOption.NOFOLLOW_LINKS))return null;
            if(!Files.isRegularFile(target.toPath(),LinkOption.NOFOLLOW_LINKS)
                    ||target.length()<IV+TAG||target.length()>MAX+IV+TAG)throw new IOException("Invalid private record");
            byte[] bytes=Files.readAllBytes(target.toPath());
            Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE,keys.key(false),new GCMParameterSpec(TAG*8,bytes,0,IV));
            cipher.updateAAD(aad);
            return cipher.doFinal(bytes,IV,bytes.length-IV);
        } catch(GeneralSecurityException problem){ throw new IOException("Unable to read private state",problem); }
        finally { Arrays.fill(aad,(byte)0); }
    }
    synchronized void write(String name,byte[] value) throws IOException {
        check();
        byte[] aad=context(name);
        try {
            File target=record(aad);
            if(value==null){Files.deleteIfExists(target.toPath());return;}
            if(value.length>MAX)throw new IOException("Private record too large");
            Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE,keys.key(true));
            cipher.updateAAD(aad);
            byte[] data=cipher.doFinal(value);
            byte[] iv=cipher.getIV();
            if(iv.length!=IV||data.length!=value.length+TAG)throw new IOException("Invalid cipher output");
            if(!temp.createNewFile())throw new IOException("Cannot create staging file");
            try {
                try(FileOutputStream out=new FileOutputStream(temp)) {
                    out.write(iv);
                    out.write(data);
                    out.getFD().sync();
                }
                Files.move(temp.toPath(),target.toPath(),StandardCopyOption.ATOMIC_MOVE,
                        StandardCopyOption.REPLACE_EXISTING);
            } finally {Files.deleteIfExists(temp.toPath());}
        } catch(GeneralSecurityException problem){ throw new IOException("Unable to save private state",problem); }
        finally { Arrays.fill(aad,(byte)0); }
    }
    synchronized void clear() throws IOException {
        check();
        File[] items=root.listFiles();
        if(items==null)throw new IOException("Cannot read private directory");
        for(File item:items)if(item.getName().matches("(?:[a-f0-9]{64}\\.state|[a-f0-9]{32}\\.scope)") &&
                Files.isRegularFile(item.toPath(),LinkOption.NOFOLLOW_LINKS))Files.delete(item.toPath());
    }
    @Override public synchronized void close() throws IOException {file.close();}
}
