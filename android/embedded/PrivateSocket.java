package app.starferry.pocket;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.Socket;
import java.net.SocketAddress;
import java.net.SocketException;
import java.util.List;
import java.util.ArrayList;
import java.util.concurrent.atomic.AtomicBoolean;
import java.nio.ByteBuffer;
import java.nio.channels.SocketChannel;

/**
 * Present one already-connected tailnet stream to the platform TLS socket
 * factory. Android's channel-backed input and output streams can hold the
 * same blocking lock. Keep read deadlines on the socket, but send through
 * the channel, which permits a concurrent reader and writer.
 */
final class PrivateSocket extends Socket {
    private final SocketChannel channel;
    private final Socket socket;
    private final OutputStream output = new OutputStream() {
        @Override public void write(int value) throws IOException {
            write(new byte[]{(byte)value},0,1);
        }
        @Override public synchronized void write(byte[] bytes, int start, int size) throws IOException {
            ByteBuffer remaining=ByteBuffer.wrap(bytes,start,size);
            while(remaining.hasRemaining()) {
                if(channel.write(remaining)<=0)throw new IOException("Disconnected");
            }
        }
        @Override public void close() throws IOException {PrivateSocket.this.close();}
    };

    // Direct invitations authorize one address. A DNS invitation authorizes
    // only the matching node's own private addresses, never a subnet route.
    static Socket dialListed(String host,String name,List<InetAddress> addresses,int timeout,
                             SignalClient.Attempt open)throws IOException{
        if(!SignalClient.privateHost(host))return null;
        List<InetAddress> match=new ArrayList<>();
        for(InetAddress address:addresses){
            if(SignalClient.privateNode(address)&&(host.equals(name)||host.equals(address.getHostAddress())))
                match.add(address);
        }
        if(match.isEmpty())return null;
        return SignalClient.dial(match.toArray(new InetAddress[0]),true,new AtomicBoolean(),open,
                timeout,Math.max(1,timeout/2));
    }
    static Socket wrap(SocketChannel channel) throws IOException {
        try {
            if(!channel.isConnected() || !channel.isBlocking())throw new IOException("Expected a connected channel");
            return new PrivateSocket(channel);
        } catch(IOException | RuntimeException e){
            channel.close();
            throw e;
        }
    }
    private PrivateSocket(SocketChannel channel){
        this.channel=channel;
        this.socket=channel.socket();
    }
    @Override public SocketChannel getChannel(){return channel;}
    @Override public boolean isConnected(){return channel.isConnected();}
    @Override public boolean isClosed(){return !channel.isOpen();}
    @Override public boolean isBound(){return socket.isBound();}
    @Override public boolean isInputShutdown(){return socket.isInputShutdown();}
    @Override public boolean isOutputShutdown(){return socket.isOutputShutdown();}
    @Override public void shutdownInput() throws IOException {channel.shutdownInput();}
    @Override public void shutdownOutput() throws IOException {channel.shutdownOutput();}
    @Override public InputStream getInputStream() throws IOException {return socket.getInputStream();}
    @Override public OutputStream getOutputStream(){return output;}
    @Override public void setSoTimeout(int timeout) throws SocketException {socket.setSoTimeout(timeout);}
    @Override public int getSoTimeout() throws SocketException {return socket.getSoTimeout();}
    @Override public void setTcpNoDelay(boolean enable) throws SocketException {socket.setTcpNoDelay(enable);}
    @Override public boolean getTcpNoDelay() throws SocketException {return socket.getTcpNoDelay();}
    @Override public void setReuseAddress(boolean reuse)throws SocketException{socket.setReuseAddress(reuse);}
    @Override public boolean getReuseAddress()throws SocketException{return socket.getReuseAddress();}
    @Override public void setReceiveBufferSize(int size)throws SocketException{socket.setReceiveBufferSize(size);}
    @Override public int getReceiveBufferSize()throws SocketException{return socket.getReceiveBufferSize();}
    @Override public InetAddress getInetAddress(){return socket.getInetAddress();}
    @Override public InetAddress getLocalAddress(){return socket.getLocalAddress();}
    @Override public int getPort(){return socket.getPort();}
    @Override public int getLocalPort(){return socket.getLocalPort();}
    @Override public SocketAddress getRemoteSocketAddress(){return socket.getRemoteSocketAddress();}
    @Override public SocketAddress getLocalSocketAddress(){return socket.getLocalSocketAddress();}
    @Override public void bind(SocketAddress addr)throws IOException{throw new SocketException("Already bound");}
    @Override public void connect(SocketAddress addr)throws IOException{throw new SocketException("Already connected");}
    @Override public void connect(SocketAddress addr,int timeout)throws IOException{throw new SocketException("Already connected");}
    @Override public void close() throws IOException {
        try { channel.close(); } finally { super.close(); }
    }
    @Override public String toString(){return "Starferry private connection";}
}
