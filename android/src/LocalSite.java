package app.starferry.pocket;

import android.content.res.AssetManager;
import android.net.Uri;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Pattern;

/** An APK-only origin, with no network fallback, external documents, frames or app-provided JavaScript. */
final class LocalSite extends WebViewClient {
    static final String ORIGIN="https://appassets.androidplatform.net";
    static final String HOME=ORIGIN+"/site/index.html";
    static final Pattern ASSET=Pattern.compile("site/(index\\.html|star(-[0-9]+)?\\.(svg|png|webmanifest)|assets/[a-zA-Z0-9_-]+\\.(js|css|svg|png|woff2))");
    private final PocketActivity owner;
    private final AssetManager assets;
    LocalSite(PocketActivity owner){
        this.owner=owner;
        this.assets=owner.getAssets();
    }
    private String type(String path) {
        if(path.endsWith(".html"))return "text/html";
        if(path.endsWith(".js"))return "text/javascript";
        if(path.endsWith(".css"))return "text/css";
        if(path.endsWith(".svg"))return "image/svg+xml";
        if(path.endsWith(".png"))return "image/png";
        if(path.endsWith(".woff2"))return "font/woff2";
        return "application/manifest+json";
    }
    private WebResourceResponse deny() {
        return new WebResourceResponse("text/plain","UTF-8",403,"Blocked",null,new ByteArrayInputStream(new byte[0]));
    }
    @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        Uri uri=request.getUrl();
        if(!"GET".equals(request.getMethod())||!uri.toString().startsWith(ORIGIN+"/")
            ||uri.getEncodedQuery()!=null||uri.getEncodedFragment()!=null)return deny();
        String path=uri.toString().substring(ORIGIN.length()+1);
        if(!ASSET.matcher(path).matches()||request.isForMainFrame()&&!HOME.equals(uri.toString()))return deny();
        try{
            InputStream input=assets.open(path,AssetManager.ACCESS_STREAMING);
            Map<String,String> headers=new HashMap<>();
            headers.put("Cache-Control","no-store");
            headers.put("X-Content-Type-Options","nosniff");
            headers.put("Referrer-Policy","no-referrer");
            headers.put("Content-Security-Policy","default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; worker-src 'self' blob:; connect-src 'self' blob:; manifest-src 'self'; frame-src 'none'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'");
            return new WebResourceResponse(type(path),"UTF-8",200,"OK",headers,input);
        }catch(IOException error){return deny();}
    }
    @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest request){
        return true;
    }
    @Override public void onPageStarted(WebView view,String url,android.graphics.Bitmap icon){
        owner.detach();
        if(!HOME.equals(url))view.stopLoading();
    }
    @Override public void onPageFinished(WebView view,String url){
        if(HOME.equals(url)&&HOME.equals(view.getUrl()))owner.attach();
    }
    @Override public boolean onRenderProcessGone(WebView view,RenderProcessGoneDetail detail){
        owner.lostRenderer();
        return true;
    }
}
