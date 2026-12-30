package app.starferry.pocket;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Base64;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;

public final class InboxCheck {
    interface Operation { void call() throws Exception; }
    static void require(boolean ok) {
        if(!ok)throw new AssertionError("inbox check failed");
    }
    static void reject(Operation f) throws Exception {
        try{f.call();throw new AssertionError("unexpected success");}
        catch(IOException expected){}
    }
    static String hash(byte[] data) throws Exception{
        return hex(MessageDigest.getInstance("SHA-256").digest(data));
    }
    static String hex(byte[] digest) {
        StringBuilder text=new StringBuilder();
        for(byte b:digest)text.append(String.format("%02x",b));
        return text.toString();
    }
    static String key(){return UUID.randomUUID().toString();}

    static void basic(File cache) throws Exception {
        File folder=new File(cache,"starferry-received-v1");
        require(folder.mkdir());
        File old=new File(folder,"sf-previous.cache"),foreign=new File(folder,"other.cache");
        require(old.createNewFile());require(foreign.createNewFile());
        PrivateInbox inbox=new PrivateInbox(cache,()->PrivateInbox.LIMIT*2);
        inbox.prepare();
        require(!old.exists()&&foreign.exists());
        String k=key(),other=key();
        PrivateInbox full=new PrivateInbox(cache,()->PrivateInbox.RESERVE+1);
        reject(()->full.begin(k,2));
        reject(()->inbox.begin(key(),PrivateInbox.LIMIT+1));
        reject(()->inbox.begin(key(),-1));
        reject(()->inbox.begin("../a",1));
        inbox.begin(k,PrivateInbox.LIMIT);
        reject(()->inbox.begin(key(),1));
        inbox.remove(k);
        for(int i=0;i<40;i++)inbox.begin(key(),0);
        reject(()->inbox.begin(key(),0));
        inbox.clear(false);
        byte[] block="星渡文件".getBytes(StandardCharsets.UTF_8);
        inbox.begin(k,block.length);
        reject(()->inbox.begin(k,block.length));
        reject(()->inbox.append(k,1,block));
        reject(()->inbox.append(k,0,new byte[0]));
        reject(()->inbox.append(k,0,new byte[block.length+1]));
        reject(()->inbox.append(other,0,block));
        require(inbox.append(k,0,block)==block.length);
        reject(()->inbox.append(k,0,block));
        ByteArrayOutputStream out=new ByteArrayOutputStream();
        reject(()->inbox.export(k,block.length,out,()->false,n->{}));
        reject(()->inbox.verify(k,block.length,hash(new byte[0])));
        require(out.size()==0);
        reject(()->inbox.append(k,0,block));
        inbox.begin(k,block.length);
        inbox.append(k,0,block);
        inbox.verify(k,block.length,hash(block));
        reject(()->inbox.verify(k,block.length,hash(block)));
        inbox.begin(other,1);
        inbox.clear(true);
        reject(()->inbox.append(other,0,new byte[1]));
        reject(()->inbox.export(k,block.length,out,()->true,n->{}));
        require(out.size()==0);
        reject(()->inbox.export(k,block.length,new OutputStream(){
            public void write(int b) throws IOException {throw new IOException("provider full");}
        },()->false,n->{}));
        inbox.export(k,block.length,out,()->false,n->{});
        require(Arrays.equals(out.toByteArray(),block));
        for(File f:folder.listFiles())if(f.getName().startsWith("sf-")){
            try(FileOutputStream write=new FileOutputStream(f)){write.write(new byte[block.length]);}
        }
        reject(()->inbox.export(k,block.length,out,()->false,n->{}));
        inbox.clear(false);
        inbox.begin(other,0);
        inbox.verify(other,0,hash(new byte[0]));
        inbox.export(other,0,out,()->false,n->{});
        inbox.clear(false);
        require(foreign.exists()&&folder.list().length==1);
        reject(()->inbox.export(other,0,out,()->false,n->{}));
    }

    static long bulk(File dir) throws Exception{
        final PrivateInbox inbox=new PrivateInbox(dir);
        final String k=key();
        long size=270L*1024*1024+319;
        byte[] bytes=new byte[PrivateInbox.CHUNK];
        MessageDigest expected=MessageDigest.getInstance("SHA-256");
        MessageDigest received=MessageDigest.getInstance("SHA-256");
        AtomicLong last=new AtomicLong();
        inbox.begin(k,size);
        try{
            long offset=0;
            while(offset<size){
                if(size-offset<bytes.length)bytes=new byte[(int)(size-offset)];
                Arrays.fill(bytes,(byte)(offset/PrivateInbox.CHUNK));
                expected.update(bytes);
                offset=inbox.append(k,offset,bytes);
            }
            String digest=hex(expected.digest());
            require(inbox.verify(k,size,digest)==size);
            inbox.export(k,size,new OutputStream(){
                public void write(int b){throw new AssertionError();}
                public void write(byte[] b,int p,int n){received.update(b,p,n);}
            },()->false,n->{require(n>last.get());last.set(n);});
            require(last.get()>=size-1024*1024&&hex(received.digest()).equals(digest));
            return size;
        }finally{inbox.clear(false);}
    }

    // Test-only adapter, over standard input, to exercise the same cache from the APK's UI assets.
    static void serve(File dir) throws Exception {
        PrivateInbox inbox=new PrivateInbox(dir);
        inbox.prepare();
        BufferedReader in=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.US_ASCII));
        System.out.println("ready");
        try{
            for(String line;(line=in.readLine())!=null;){
                if(line.equals("exit"))break;
                String[] f=line.split(" ");
                String key=f[1];
                long n=Long.parseLong(f[2]);
                try{
                    switch(f[0]){
                        case "reserve":inbox.begin(key,n);System.out.println(0);break;
                        case "append":System.out.println(inbox.append(key,n,Base64.getDecoder().decode(f[3])));break;
                        case "verify":System.out.println(inbox.verify(key,n,f[3]));break;
                        case "export":
                            if(n>4*1024*1024)throw new IOException();
                            ByteArrayOutputStream out=new ByteArrayOutputStream();
                            inbox.export(key,n,out,()->false,i->{});
                            System.out.println("data "+Base64.getEncoder().encodeToString(out.toByteArray()));
                            break;
                        case "drop":inbox.remove(key);System.out.println(0);break;
                        case "end":inbox.clear(true);System.out.println(0);break;
                        default:throw new IOException();
                    }
                }catch(IOException e){System.out.println("error");}
            }
        }finally{inbox.clear(false);}
    }
    public static void main(String[] args) throws Exception {
        File dir=new File(args[1]);
        if(!dir.isDirectory()||dir.list().length!=0)throw new IOException("new private test directory required");
        if("serve".equals(args[0])){serve(dir);return;}
        basic(dir);
        long size="large".equals(args[0])?bulk(dir):0;
        System.out.println("passed "+size);
    }
}
