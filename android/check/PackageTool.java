package app.starferry.pocket.check;

import com.android.apksig.ApkSigner;
import com.android.apksig.ApkVerifier;
import java.io.File;
import java.io.FileInputStream;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.cert.X509Certificate;
import java.util.Arrays;
import java.util.Collections;

/** Build-time packaging helper. No signing key or test adapter is bundled into the APK. */
public final class PackageTool {
    @SuppressWarnings("deprecation")
    private static void sign(String[] args) throws Exception {
        char[] pass=System.getenv("STAR_POCKET_PASSWORD").toCharArray();
        KeyStore store=KeyStore.getInstance("PKCS12");
        try(FileInputStream stream=new FileInputStream(args[1])){store.load(stream,pass);}
        String alias=args[2];
        PrivateKey key=(PrivateKey)store.getKey(alias,pass);
        Arrays.fill(pass,'\0');
        X509Certificate cert=(X509Certificate)store.getCertificate(alias);
        if(cert==null||key==null)throw new IllegalArgumentException("PKCS12 entry unavailable");
        cert.checkValidity();
        ApkSigner.SignerConfig signer=new ApkSigner.SignerConfig.Builder("STARP",key,Collections.singletonList(cert)).build();
        new ApkSigner.Builder(Collections.singletonList(signer))
            .setInputApk(new File(args[3])).setOutputApk(new File(args[4]))
            .setMinSdkVersion(28).setAlignmentPreserved(false)
            .setV1SigningEnabled(false).setV2SigningEnabled(true).setV3SigningEnabled(true)
            .setV4SigningEnabled(false).setOtherSignersSignaturesPreserved(false).build().sign();
    }
    private static void verify(String name) throws Exception {
        ApkVerifier.Result result=new ApkVerifier.Builder(new File(name)).setMinCheckedPlatformVersion(28).build().verify();
        // API 28+ prefers v3 and does not need to check the v2 fallback. Validate
        // each signer separately and insist they identify exactly the same key.
        ApkVerifier.Result fallback=new ApkVerifier.Builder(new File(name))
            .setMinCheckedPlatformVersion(24).setMaxCheckedPlatformVersion(27).build().verify();
        if(!result.isVerified()||!fallback.isVerified()||!fallback.isVerifiedUsingV2Scheme()
           ||!result.isVerifiedUsingV3Scheme()||result.getSignerCertificates().size()!=1
           ||!result.getSignerCertificates().equals(fallback.getSignerCertificates())){
            throw new IllegalStateException("APK verification failed: v2="+fallback.isVerifiedUsingV2Scheme()
               +" v3="+result.isVerifiedUsingV3Scheme()+" "+result.getErrors()+" "+fallback.getErrors());
        }
        X509Certificate cert=result.getSignerCertificates().get(0);
        byte[] digest=MessageDigest.getInstance("SHA-256").digest(cert.getEncoded());
        StringBuilder line=new StringBuilder();
        for(byte b:digest)line.append(String.format("%02x",b&255));
        System.out.println("APK v2/v3 verified "+line);
    }
    public static void main(String[] args)throws Exception{
        if(args.length==5&&"sign".equals(args[0]))sign(args);
        else if(args.length!=2||!"verify".equals(args[0]))throw new IllegalArgumentException();
        verify(args[args.length-1]);
    }
}
