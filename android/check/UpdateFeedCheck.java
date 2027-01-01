package app.starferry.pocket;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import org.json.JSONObject;

public final class UpdateFeedCheck {
    @FunctionalInterface interface Step {void run() throws Exception;}
    static void rejects(Step step) throws Exception {
        try{step.run();}catch(Exception expected){return;}
        throw new IOException("Expected rejection");
    }
    public static void main(String[] args)throws Exception {
        Path dir=Path.of(args[0]);
        String raw=Files.readString(dir.resolve("updates-v2.json"),StandardCharsets.UTF_8);
        for(String id:new String[]{UpdateFeed.BASIC,UpdateFeed.HOME}){
            UpdateFeed feed=UpdateFeed.decode(raw,id);
            Path file=dir.resolve(feed.file);
            byte[] apk=Files.readAllBytes(file);
            feed.verify(new ByteArrayInputStream(apk),OutputStream.nullOutputStream());
            UpdateFeed.require(feed.path().equals("/packages/v"+feed.version+"/"+feed.file));
            UpdateFeed.require(feed.file.contains("Private-")==UpdateFeed.HOME.equals(id));
            UpdateFeed.require(feed.code==Long.parseLong(args[1]));
            apk[100]^=1;
            rejects(()->feed.verify(new ByteArrayInputStream(apk),OutputStream.nullOutputStream()));
            rejects(()->feed.verify(new ByteArrayInputStream(Arrays.copyOf(apk,apk.length-1)),OutputStream.nullOutputStream()));
        }
        JSONObject envelope=new JSONObject(raw);
        String sig=envelope.getString("signature");
        envelope.put("signature",(sig.startsWith("A")?"B":"A")+sig.substring(1));
        rejects(()->UpdateFeed.decode(envelope.toString(),UpdateFeed.BASIC));
        rejects(()->UpdateFeed.decode(raw,"app.unrelated"));
        rejects(()->UpdateFeed.decode("{}",UpdateFeed.HOME));
        rejects(()->UpdateFeed.copy(new ByteArrayInputStream(new byte[8193]),OutputStream.nullOutputStream(),8192));
        System.out.println("Both Android feeds verified. Wrong identity, invalid signatures, modified bytes and partial downloads rejected.");
    }
}
