package app.starferry.pocket;

import android.opengl.EGL14;
import android.opengl.EGLConfig;
import android.opengl.EGLContext;
import android.opengl.EGLDisplay;
import android.opengl.EGLSurface;
import android.opengl.GLES20;
import android.os.Build;
import java.util.Locale;

/** Check x86 software rasterizers locally before creating the first WebView.
 * Real GPU drivers retain the accelerated video path. No device name is saved. */
final class RendererCheck {
    private RendererCheck() {}

    static boolean needsSoftwareWindow() {
        String[] abis = Build.SUPPORTED_ABIS;
        if (abis.length == 0 || !abis[0].startsWith("x86")) return false;
        try {
            return probe();
        } catch (RuntimeException ignored) {
            return false;
        }
    }

    static boolean affected(String renderer) {
        if (renderer == null) return false;
        String value = renderer.toLowerCase(Locale.ROOT);
        return value.contains("llvmpipe") || value.contains("softpipe");
    }

    private static boolean probe() {
        if (!EGL14.EGL_NO_CONTEXT.equals(EGL14.eglGetCurrentContext()))
            return affected(GLES20.glGetString(GLES20.GL_RENDERER));
        EGLDisplay d = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY);
        int[] version = new int[2];
        if (d == null || EGL14.EGL_NO_DISPLAY.equals(d) ||
            !EGL14.eglInitialize(d, version, 0, version, 1)) return false;
        EGLSurface surface = EGL14.EGL_NO_SURFACE;
        EGLContext context = EGL14.EGL_NO_CONTEXT;
        boolean bound = false;
        try {
            EGLConfig[] configs = new EGLConfig[1];
            int[] n = new int[1];
            int[] config = { EGL14.EGL_SURFACE_TYPE, EGL14.EGL_PBUFFER_BIT,
                EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT, EGL14.EGL_NONE };
            if (!EGL14.eglChooseConfig(d, config, 0, configs, 0, 1, n, 0) || n[0] == 0)
                return false;
            context = EGL14.eglCreateContext(d, configs[0], EGL14.EGL_NO_CONTEXT,
                new int[]{ EGL14.EGL_CONTEXT_CLIENT_VERSION, 2, EGL14.EGL_NONE }, 0);
            if (context == null || EGL14.EGL_NO_CONTEXT.equals(context)) return false;
            surface = EGL14.eglCreatePbufferSurface(d, configs[0],
                new int[]{ EGL14.EGL_WIDTH, 1, EGL14.EGL_HEIGHT, 1, EGL14.EGL_NONE }, 0);
            if (surface == null || EGL14.EGL_NO_SURFACE.equals(surface)) return false;
            bound = EGL14.eglMakeCurrent(d, surface, surface, context);
            return bound && affected(GLES20.glGetString(GLES20.GL_RENDERER));
        } finally {
            if (bound) EGL14.eglMakeCurrent(d, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE,
                EGL14.EGL_NO_CONTEXT);
            if (surface != null && !EGL14.EGL_NO_SURFACE.equals(surface)) EGL14.eglDestroySurface(d, surface);
            if (context != null && !EGL14.EGL_NO_CONTEXT.equals(context)) EGL14.eglDestroyContext(d, context);
            EGL14.eglTerminate(d);
        }
    }
}
