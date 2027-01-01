package app.starferry.pocket;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.Objects;
import java.util.concurrent.atomic.AtomicReference;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;

/** JVM-only fixtures with a fresh, temporary key and no Android identity. */
public final class PrivateCheck {
    interface IO {void run()throws Exception;}
    static void reject(IO action)throws Exception{
        try{action.run();throw new AssertionError("Expected failure");}
        catch(IOException expected){}
    }
    static void require(boolean value){
        if(!value)throw new AssertionError();
    }
    private static void storage()throws Exception{
        KeyGenerator g=KeyGenerator.getInstance("AES");
        g.init(256);
        SecretKey key=g.generateKey();
        AtomicReference<SecretKey> current=new AtomicReference<>(key);
        PairVault.Keys keys=create->{SecretKey value=current.get(); if(value==null)throw new IOException("locked"); return value;};
        Path dir=Files.createTempDirectory(Path.of(".scratch"),"node-").toRealPath();
        File folder=dir.toFile();
        String name="/synthetic/name/../not-a-filename";
        byte[] data="only in process, example value that must be protected".getBytes(StandardCharsets.UTF_8);
        byte[] first;
        Path path;
        PrivateRecords saved;
        String scope;
        try(PrivateRecords records=new PrivateRecords(folder,keys)){
            saved=records;
            require(PrivateRecords.scope(folder)==null);
            scope=records.ensureScope();
            require(scope.matches("[0-9a-f]{32}")&&scope.equals(PrivateRecords.scope(folder)));
            reject(()->new PrivateRecords(folder,keys).close());
            require(!PrivateRecords.hasSaved(folder)&&records.read(name)==null);
            records.write(name,data);
            require(Arrays.equals(records.read(name),data)&&PrivateRecords.hasSaved(folder));
            path=Objects.requireNonNull(folder.listFiles(f->f.getName().endsWith(".state")))[0].toPath();
            require(path.getFileName().toString().matches("[0-9a-f]{64}\\.state"));
            first=Files.readAllBytes(path);
            require(!new String(first,StandardCharsets.ISO_8859_1).contains("only in process"));
            records.write(name,data);
            require(!Arrays.equals(first,Files.readAllBytes(path)));
            records.write("empty",new byte[0]);
            current.set(null);
            reject(()->records.write(name,new byte[]{5}));
            reject(()->records.read(name));
            current.set(key);
            require(Arrays.equals(data,records.read(name)));
            records.write("large",new byte[1500000]);
            require(records.read("large").length==1500000);
        }
        reject(()->saved.read(name));
        Files.write(dir.resolve("record.part"),new byte[]{1});
        Files.writeString(dir.resolve("unrelated"),"test");
        try(PrivateRecords records=new PrivateRecords(folder,keys)){
            require(Files.notExists(dir.resolve("record.part")));
            require(records.ensureScope().equals(scope));
            require(Arrays.equals(data,records.read(name)));
            require(records.read("empty").length==0);
            current.set(g.generateKey());
            reject(()->records.read(name));
            current.set(key);
            byte[] content=Files.readAllBytes(path);
            content[content.length-1]^=1;
            Files.write(path,content);
            reject(()->records.read(name));
            Files.write(path,new byte[]{1});
            reject(()->records.read(name));
            records.write(name,null);
            require(records.read(name)==null);
            records.clear();
            require(PrivateRecords.scope(folder)==null&&!records.ensureScope().equals(scope));
            records.clear();
            require(!PrivateRecords.hasSaved(folder)&&Files.readString(dir.resolve("unrelated")).equals("test"));
        }
        System.out.println("Private identity: storage, exclusive access, restart, interrupted writes, locked key, invalid records, scoped removal passed");
    }
    public static void main(String[] args)throws Exception{
        storage();
        RouteCheck.run();
        PrivateSessionCheck.run();
    }
}
