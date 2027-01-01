package app.starferry.pocket;

import java.util.ArrayList;
import java.util.List;

final class RouteCheck {
    static void run(){
        List<String> system=new ArrayList<>(), mesh=new ArrayList<>();
        RouteSample<Integer> normal=new RouteSample<>(false,system::add);
        RouteSample<Integer> direct=new RouteSample<>(true,mesh::add);
        normal.available(9);
        normal.capabilities(9,true,true,false,true,true);
        direct.report();
        direct.available(4);
        direct.capabilities(4,false,false,true,false,true);
        direct.capabilities(4,false,false,true,false,true);
        direct.available(6);
        direct.capabilities(4,false,true,false,true,true);
        direct.lost(4);
        direct.capabilities(6,false,true,false,true,true);
        direct.available(7);
        direct.capabilities(7,false,true,false,true,true);
        direct.lost(6);
        direct.capabilities(7,true,true,false,true,true);
        direct.capabilities(7,false,true,true,false,true);
        direct.lost(7);
        direct.close();
        direct.available(8);
        direct.capabilities(8,false,true,false,true,true);
        direct.report();
        if(!system.equals(List.of("55")) ||
                !mesh.equals(List.of("0","41","0","53","0","53","0","45","0")))
            throw new AssertionError("Unexpected route samples "+system+" "+mesh);
        System.out.println("Phone routes: VPN isolation, late events, transport changes, cleanup passed");
    }
}
