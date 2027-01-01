package app.starferry.pocket;

import java.util.function.Consumer;

/** One sample for each observed route. Never expose a network handle,
 * interface name, address or a carrier identifier to the web page. */
final class RouteSample<T> {
    private final Consumer<String> changed;
    private final boolean physical;
    private T network;
    private String value="0";
    private boolean closed;
    RouteSample(boolean physical,Consumer<String> changed) {
        this.physical=physical;
        this.changed=changed;
    }
    void report(){if(!closed)changed.accept(value);}
    private void replace(String next){
        if(closed || value.equals(next))return;
        value=next;
        report();
    }
    void available(T next){
        if(closed || next==null || next.equals(network))return;
        // A new network is not the same proof, even if both are cellular.
        network=next;
        replace("0");
    }
    void capabilities(T source,boolean vpn,boolean cellular,boolean wifi,boolean metered,boolean validated){
        if(closed || source==null || !source.equals(network))return;
        if(physical && vpn){replace("0");return;}
        int mask=1;
        if(vpn)mask|=2;
        if(cellular)mask|=4;
        if(wifi)mask|=8;
        if(metered)mask|=16;
        if(validated)mask|=32;
        replace(String.valueOf(mask));
    }
    void lost(T source){
        if(closed || source==null || !source.equals(network))return;
        network=null;
        replace("0");
    }
    void close(){closed=true;network=null;value="0";}
}
