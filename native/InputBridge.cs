// Compile with the Windows .NET Framework compiler. This helper owns no sockets,
// files, command execution or global hooks. It receives numeric input events on
// its parent pipe and releases all held controls on EOF or lost heartbeat.
using System;
using System.Text;
using System.Diagnostics;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;
using System.Globalization;

internal static class InputBridge {
    [StructLayout(LayoutKind.Sequential)]
    struct MouseData { public int dx, dy; public uint value, flags, time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Sequential)]
    struct KeyData { public ushort code, scan; public uint flags, time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Explicit)]
    struct Contents {
        [FieldOffset(0)] public MouseData mouse;
        [FieldOffset(0)] public KeyData key;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Input { public uint type; public Contents payload; }
    [StructLayout(LayoutKind.Sequential)]
    struct Point { public int x, y; }
    [StructLayout(LayoutKind.Sequential)]
    struct Bounds { public int left, top, right, bottom; }
    [StructLayout(LayoutKind.Sequential)]
    struct MonitorInfo { public int size; public Bounds screen, work; public uint flags; }
    [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(Point point,uint flags);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr window,uint flags);
    [DllImport("user32.dll", ExactSpelling = true)] static extern bool GetMonitorInfoW(IntPtr monitor,ref MonitorInfo info);
    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, Input[] events, int size);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
    [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code,uint mapType);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr mode);
    static readonly object sync = new object();
    static readonly HashSet<int> keys = new HashSet<int>();
    static readonly HashSet<int> buttons = new HashSet<int>();
    static readonly Stopwatch heartbeat = Stopwatch.StartNew();
    static uint owner;
    static bool test;
    static int sent;
    static Bounds area;
    static bool hasArea;
    static IntPtr monitor;
    static Point testCursor;
    static bool isOwnWindow(IntPtr window) {
        uint id;
        return !test && window != IntPtr.Zero && GetWindowThreadProcessId(window,out id)!=0 && id==owner;
    }
    // This rectangle comes from the local capture inventory. A remote
    // command cannot set it. It is not a restriction on the local user's mouse.
    static bool selectMonitor(int x,int y,int width,int height){
        reset();
        hasArea=false;
        area=new Bounds{left=x,top=y,right=x+width,bottom=y+height};
        if(!test){
            monitor=MonitorFromPoint(new Point{x=x+width/2,y=y+height/2},0);
            MonitorInfo info=new MonitorInfo{size=Marshal.SizeOf(typeof(MonitorInfo))};
            if(monitor==IntPtr.Zero||!GetMonitorInfoW(monitor,ref info))return false;
            // Fractional DPI can shift either converted edge by a pixel.
            if(Math.Abs(area.left-info.screen.left)>2||Math.Abs(area.right-info.screen.right)>2||
               Math.Abs(area.top-info.screen.top)>2||Math.Abs(area.bottom-info.screen.bottom)>2)return false;
            area=info.screen;
        }
        hasArea=true;
        return true;
    }
    static bool inside(Point p){
        return hasArea&&p.x>=area.left&&p.x<area.right&&p.y>=area.top&&p.y<area.bottom&&
            (test||MonitorFromPoint(p,0)==monitor);
    }
    static bool cursor(out Point p){
        if(test){p=testCursor;return true;}
        return GetCursorPos(out p);
    }
    static bool rejectPointer(){
        Point p;
        return !cursor(out p)||!inside(p)||(!test&&isOwnWindow(WindowFromPoint(p)));
    }
    static bool rejectKeys(){
        if(!hasArea)return true;
        if(test)return !inside(new Point());
        IntPtr active=GetForegroundWindow();
        return active==IntPtr.Zero||isOwnWindow(active)||MonitorFromWindow(active,0)!=monitor;
    }
    static void absolute(int x,int y){
        if(!hasArea)return;
        Point target=new Point{
            x=Math.Max(area.left,Math.Min(x,area.right-1)),
            y=Math.Max(area.top,Math.Min(y,area.bottom-1))
        };
        if(!inside(target))return;
        if(test){testCursor=target;sent++;return;}
        int vx=GetSystemMetrics(76),vy=GetSystemMetrics(77),vw=GetSystemMetrics(78),vh=GetSystemMetrics(79);
        if(vw<1||vh<1)return;
        int tx=(int)Math.Floor(((double)target.x-vx+0.5)*65536/vw),ty=(int)Math.Floor(((double)target.y-vy+0.5)*65536/vh);
        send(mouse(Math.Max(0,Math.Min(tx,65535)),Math.Max(0,Math.Min(ty,65535)),0xC001,0));
    }
    static void relative(int dx,int dy){
        Point p;
        if(!cursor(out p)||!inside(p))return;
        // A native relative event can be accelerated past a display edge.
        // Bound it without confining the physical cursor or changing OS settings.
        if(test||GetSystemMetrics(80)!=1)absolute(p.x+dx,p.y+dy);
        else send(mouse(dx,dy,1,0));
    }
    static int number(string value,int min,int max) {
        int result=int.Parse(value,NumberStyles.Integer,CultureInfo.InvariantCulture);
        if(result<min || result>max)throw new ArgumentException();
        return result;
    }
    static void send(params Input[] list) {
        if(list.Length==0)return;
        if(test){sent+=list.Length;return;}
        uint result=SendInput((uint)list.Length,list,Marshal.SizeOf(typeof(Input)));
        if(result!=list.Length)Console.WriteLine("blocked");
    }
    static Input mouse(int x,int y,uint flags,int data) {
        Input i=new Input();
        i.payload.mouse.dx=x;
        i.payload.mouse.dy=y;
        i.payload.mouse.flags=flags;
        i.payload.mouse.value=unchecked((uint)data);
        return i;
    }
    static Input key(int vk,bool down){
        Input i=new Input(); i.type=1;
        uint scan=MapVirtualKey((uint)(vk&255),0);
        bool extended=(vk&256)!=0;
        // Send physical scancodes where available, with VK fallback for media keys.
        if(scan==0 || (vk&255)==0x13 || (vk&255)>=0xAD) i.payload.key.code=(ushort)(vk&255);
        else {i.payload.key.scan=(ushort)(scan&255);i.payload.key.flags=8;}
        if(!down)i.payload.key.flags|=2;
        if(extended)i.payload.key.flags|=1;
        return i;
    }
    static Input unicode(char ch,bool down) {
        Input i=new Input();i.type=1;
        i.payload.key.scan=ch;
        i.payload.key.flags=down?4u:6u;
        return i;
    }
    static Input button(int b,bool down){
        uint[] press={2,32,8,128,128},release={4,64,16,256,256};
        return mouse(0,0,down?press[b]:release[b],b>=3?b-2:0);
    }
    static void reset(){
        foreach(int k in keys) send(key(k,false));
        foreach(int b in buttons) send(button(b,false));
        keys.Clear();buttons.Clear();
    }
    static void parse(string line){
        string[] a=line.Split(' ');
        if(a.Length<1||a.Length>5)throw new ArgumentException();
        switch(a[0]){
            case "V":{
                if(a.Length!=5)throw new ArgumentException();
                if(!selectMonitor(number(a[1],-100000,100000),number(a[2],-100000,100000),
                                  number(a[3],1,65536),number(a[4],1,65536)))Console.WriteLine("scope-invalid");
                break;
            }
            case "P":heartbeat.Restart();break;
            case "R":reset();break;
            case "A":absolute(number(a[1],-165536,165536),number(a[2],-165536,165536));break;
            case "M":relative(number(a[1],-4096,4096),number(a[2],-4096,4096));break;
            case "B":{
                int b=number(a[1],0,4);bool down=number(a[2],0,1)==1;
                if(down){if(rejectPointer()||!buttons.Add(b))break;}
                else if(!buttons.Remove(b))break;
                send(button(b,down));break;
            }
            case "W":{
                if(rejectPointer())break;
                int x=number(a[1],-4096,4096),y=number(a[2],-4096,4096);
                if(y!=0)send(mouse(0,0,0x0800,-y));
                if(x!=0)send(mouse(0,0,0x1000,x));break;
            }
            case "K":{
                int k=number(a[1],1,511);bool down=number(a[2],0,1)==1;
                if(down){if(rejectKeys())break;keys.Add(k);}
                else if(!keys.Remove(k))break;
                send(key(k,down));break;
            }
            case "T":{
                if(rejectKeys())break;
                string text=Encoding.UTF8.GetString(Convert.FromBase64String(a[1]));
                if(text.Length>1200)throw new ArgumentException();
                List<Input> batch=new List<Input>();
                foreach(char ch in text){
                    if(ch=='\n') {batch.Add(key(13,true));batch.Add(key(13,false));}
                    else if(ch!='\r'){batch.Add(unicode(ch,true));batch.Add(unicode(ch,false));}
                }
                send(batch.ToArray());break;
            }
            default:throw new ArgumentException();
        }
    }
    // Read only the active desktop source rectangles and output types. Do not
    // transmit display EDIDs, serial numbers or hardware/adapter identifiers.
    // The virtual desktop uses physical pixels, including negative origins.
    [StructLayout(LayoutKind.Sequential)]
    struct AdapterId { public uint low; public int high; }
    [StructLayout(LayoutKind.Sequential)]
    struct PathSource { public AdapterId adapter; public uint id, modeIndex, flags; }
    [StructLayout(LayoutKind.Sequential)]
    struct PathTarget {
        public AdapterId adapter;
        public uint id, modeIndex;
        public int technology;
        public uint rotation, scaling, refreshN, refreshD, scanOrder;
        public int available;
        public uint flags;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct DisplayPath { public PathSource source; public PathTarget target; public uint flags; }
    // DISPLAYCONFIG_MODE_INFO contains a 48-byte union. Read only SOURCE_MODE.
    [StructLayout(LayoutKind.Explicit, Size=64)]
    struct DisplayMode {
        [FieldOffset(0)] public uint kind;
        [FieldOffset(4)] public uint id;
        [FieldOffset(8)] public AdapterId adapter;
        [FieldOffset(16)] public uint width;
        [FieldOffset(20)] public uint height;
        [FieldOffset(28)] public int x;
        [FieldOffset(32)] public int y;
    }
    [DllImport("user32.dll",ExactSpelling=true)]
    static extern int GetDisplayConfigBufferSizes(uint flags, out uint paths, out uint modes);
    [DllImport("user32.dll",ExactSpelling=true)]
    static extern int QueryDisplayConfig(uint flags,ref uint pathCount,[Out] DisplayPath[] paths,
        ref uint modeCount,[Out] DisplayMode[] modes, IntPtr topology);
    static int readDisplayPaths(){
        if(Marshal.SizeOf(typeof(DisplayPath))!=72 || Marshal.SizeOf(typeof(DisplayMode))!=64)return 3;
        const uint activeOnly=2;
        for(int attempt=0;attempt<3;attempt++){
            uint np,nm;
            if(GetDisplayConfigBufferSizes(activeOnly,out np,out nm)!=0||np>256||nm>1024)return 6;
            DisplayPath[] paths=new DisplayPath[np];
            DisplayMode[] modes=new DisplayMode[nm];
            int result=QueryDisplayConfig(activeOnly,ref np,paths,ref nm,modes,IntPtr.Zero);
            if(result==122)continue; // topology changed between the two calls
            if(result!=0||np>paths.Length||nm>modes.Length)return 6;
            StringBuilder output=new StringBuilder();
            for(int i=0;i<np;i++){
                DisplayPath path=paths[i];
                if((path.flags&1)==0)continue;
                if(path.source.modeIndex>=nm)return 6;
                DisplayMode mode=modes[path.source.modeIndex];
                if(mode.kind!=1||mode.id!=path.source.id||
                   mode.adapter.low!=path.source.adapter.low||mode.adapter.high!=path.source.adapter.high)return 6;
                output.AppendFormat(CultureInfo.InvariantCulture,"{0} {1} {2} {3} {4}\n",
                    mode.x,mode.y,mode.width,mode.height,path.target.technology);
            }
            Console.Write(output.ToString());
            return 0;
        }
        return 6;
    }
    static int Main(string[] args){
        if(args.Length==1&&args[0]=="--display-paths"){
            try{return readDisplayPaths();}catch(Exception){return 6;}
        }
        test=args.Length==1&&args[0]=="--dry-run";
        if(!test&&(args.Length!=1||!uint.TryParse(args[0],out owner)||owner==0))return 2;
        if(!Console.IsInputRedirected)return 2;
        if(Marshal.SizeOf(typeof(Input))!=(IntPtr.Size==8?40:28))return 3;
        try{SetProcessDpiAwarenessContext(new IntPtr(-4));}catch(EntryPointNotFoundException){}
        using(Timer watchdog=new Timer(delegate(object state){
            lock(sync){if(heartbeat.ElapsedMilliseconds>3500||(keys.Count>0&&rejectKeys())||(buttons.Count>0&&rejectPointer()))reset();}
        },null,500,500)){
            try{
                Console.WriteLine("ready");
                string line;
                while((line=Console.ReadLine())!=null){
                    if(line.Length>6800)return 4;
                    lock(sync){parse(line);}
                }
            }catch(Exception){return 5;}
            finally{lock(sync){reset();}if(test)Console.WriteLine("simulation "+sent+" cursor "+testCursor.x+" "+testCursor.y);}
        }
        return 0;
    }
}
