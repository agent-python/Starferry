package app.starferry.pocket;

import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.function.BooleanSupplier;
import java.util.function.LongConsumer;
import java.util.function.LongSupplier;
import java.util.regex.Pattern;

/**
 * Byte-limited, ephemeral app-private cache. Keys are local UUIDs. Neither a
 * remote file name nor a destination path is used to create or find a file.
 * All edits run on the inbox executor. An export may run on a second thread.
 */
final class PrivateInbox {
    static final long LIMIT = 2L * 1024 * 1024 * 1024;
    static final long RESERVE = 128L * 1024 * 1024;
    static final int ITEMS = 40;
    static final int CHUNK = 128 * 1024;
    private static final Pattern KEY = Pattern.compile("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}");
    private static final Pattern OWNED = Pattern.compile("sf-[a-zA-Z0-9_-]+\\.cache");
    private static final Pattern HASH = Pattern.compile("[0-9a-f]{64}");
    private static final char[] HEX = "0123456789abcdef".toCharArray();
    private static final String FOLDER = "starferry-received-v1";
    private final File folder;
    private final LongSupplier free;
    private final Map<String,Entry> items = new HashMap<>();
    private boolean prepared;
    static final class Full extends IOException {
        private static final long serialVersionUID=1L;
        Full() { super("insufficient space"); }
    }

    private static final class Entry {
        final long size;
        final File file;
        final MessageDigest digest = sha();
        long offset;
        OutputStream stream;
        String hash;
        volatile boolean removed;
        Entry(File file,long size) { this.file=file; this.size=size; }
        void close() throws IOException {
            OutputStream writer=stream;
            stream=null;
            if(writer!=null)writer.close();
        }
    }

    PrivateInbox(File cache) { this(cache,cache::getUsableSpace); }
    PrivateInbox(File cache,LongSupplier free) {
        this.folder=new File(cache,FOLDER);
        this.free=free;
    }
    static boolean valid(String key) { return key!=null && KEY.matcher(key).matches(); }
    private static MessageDigest sha() {
        try { return MessageDigest.getInstance("SHA-256"); }
        catch(NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
    }
    private static String hex(byte[] bytes) {
        char[] text=new char[bytes.length*2];
        for(int i=0;i<bytes.length;i++){
            text[i*2]=HEX[(bytes[i]&255)>>>4];
            text[i*2+1]=HEX[bytes[i]&15];
        }
        return new String(text);
    }
    private void ensureDirectory() throws IOException {
        if(!folder.isDirectory()&&!folder.mkdirs())throw new IOException("cache unavailable");
        if(Files.isSymbolicLink(folder.toPath()))throw new IOException("invalid cache");
    }
    synchronized void prepare() throws IOException {
        ensureDirectory();
        if(prepared)return;
        File[] children=folder.listFiles();
        if(children==null)throw new IOException("cannot read cache");
        for(File f:children){
            if(OWNED.matcher(f.getName()).matches() && Files.isRegularFile(f.toPath(),LinkOption.NOFOLLOW_LINKS))
                Files.deleteIfExists(f.toPath());
        }
        prepared=true;
    }
    synchronized void begin(String key,long size) throws IOException {
        if(!valid(key)||items.containsKey(key)||size<0||size>LIMIT)throw new IOException("invalid item");
        prepare();
        long total=size,remaining=size;
        for(Entry entry:items.values()){
            total+=entry.size;
            remaining+=entry.size-entry.offset;
        }
        if(items.size()>=ITEMS||total>LIMIT||free.getAsLong()<remaining+RESERVE)throw new Full();
        File file=File.createTempFile("sf-",".cache",folder);
        Entry entry=new Entry(file,size);
        try {
            entry.stream=new BufferedOutputStream(new FileOutputStream(file),CHUNK);
            items.put(key,entry);
        }catch(IOException|RuntimeException e){
            file.delete();
            throw e;
        }
    }
    private Entry active(String key,long offset) throws IOException {
        Entry entry=items.get(key);
        if(entry==null||entry.removed||entry.hash!=null||entry.stream==null||entry.offset!=offset)
            throw new IOException("item no longer writable");
        return entry;
    }
    synchronized long append(String key,long offset,byte[] block) throws IOException {
        Entry entry=active(key,offset);
        if(block==null||block.length<1||block.length>CHUNK||offset+block.length>entry.size)
            throw new IOException("unexpected chunk");
        entry.stream.write(block);
        entry.digest.update(block);
        entry.offset+=block.length;
        return entry.offset;
    }
    synchronized long verify(String key,long offset,String hash) throws IOException {
        Entry entry=active(key,offset);
        try {
            entry.close();
            if(entry.size!=offset||hash==null||!HASH.matcher(hash).matches()
                ||!hex(entry.digest.digest()).equals(hash)||!readable(entry))
                throw new IOException("verification failed");
            entry.hash=hash;
            return entry.size;
        }catch(IOException|RuntimeException e){
            remove(key);
            throw e;
        }
    }
    private boolean readable(Entry entry){
        return !entry.removed && !Files.isSymbolicLink(folder.toPath())
            && Files.isRegularFile(entry.file.toPath(),LinkOption.NOFOLLOW_LINKS)
            && entry.file.length()==entry.size;
    }
    private synchronized Entry ready(String key,long size) throws IOException {
        Entry entry=items.get(key);
        if(entry==null||entry.hash==null||entry.size!=size||!readable(entry))throw new IOException("item unavailable");
        return entry;
    }
    void export(String key,long size,OutputStream output,BooleanSupplier cancelled,LongConsumer progress) throws IOException {
        Entry entry=ready(key,size);
        try(FileInputStream in=new FileInputStream(entry.file)){
            MessageDigest digest=sha();
            byte[] buffer=new byte[CHUNK];
            long count=0,reported=0;
            while(count<size){
                if(cancelled.getAsBoolean()||entry.removed)throw new IOException("cancelled");
                int n=in.read(buffer,0,(int)Math.min(size-count,buffer.length));
                if(n<=0)throw new IOException("missing bytes");
                digest.update(buffer,0,n);
                output.write(buffer,0,n);
                count+=n;
                if(count-reported>=1024*1024){progress.accept(count);reported=count;}
            }
            if(in.read()!=-1||cancelled.getAsBoolean()||entry.removed||!hex(digest.digest()).equals(entry.hash))
                throw new IOException("failed export");
            output.flush();
        }
    }
    synchronized void remove(String key) {
        Entry entry=items.remove(key);
        if(entry==null)return;
        entry.removed=true;
        try{entry.close();}catch(IOException ignored){}
        if(!Files.isSymbolicLink(folder.toPath()))entry.file.delete();
    }
    synchronized void clear(boolean pendingOnly) {
        for(String key:new HashSet<>(items.keySet())){
            if(!pendingOnly||items.get(key).hash==null)remove(key);
        }
    }
}
