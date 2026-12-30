package app.starferry.pocket;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import java.io.IOException;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;

/** The app's private key material never needs to be exported from Android Keystore. */
final class DeviceKey implements PairVault.Keys {
    private static final String PROVIDER="AndroidKeyStore";
    private final String alias;
    DeviceKey(){this(false);}
    DeviceKey(boolean network){alias=network?"app.starferry.pocket.network.v1":"app.starferry.pocket.pair.v1";}

    synchronized void forget() throws IOException,GeneralSecurityException {
        KeyStore store=KeyStore.getInstance(PROVIDER);
        store.load(null);
        if(store.containsAlias(alias))store.deleteEntry(alias);
    }

    @Override public synchronized SecretKey key(boolean create) throws IOException,GeneralSecurityException {
        KeyStore store=KeyStore.getInstance(PROVIDER);
        store.load(null);
        if (store.containsAlias(alias)) return (SecretKey)store.getKey(alias,null);
        if (!create) throw new GeneralSecurityException("No device key");
        KeyGenerator factory=KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,PROVIDER);
        factory.init(new KeyGenParameterSpec.Builder(alias,
                KeyProperties.PURPOSE_ENCRYPT|KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true)
            .build());
        return factory.generateKey();
    }
}
