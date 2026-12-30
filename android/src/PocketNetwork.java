package app.starferry.pocket;

/** Optional capability. The Android 9+ edition has no bundled network or JNI surface. */
interface PocketNetwork {
    String state();
    String scope();
    boolean awaitingBrowser();
    void action(String command);
    void stop();
    void close();
    SignalClient.PrivateAccess access();
}
