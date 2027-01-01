package app.starferry.pocket;

import android.app.Activity;
import android.app.ActivityManager;
import android.app.ApplicationExitInfo;
import android.os.Build;
import android.view.WindowManager;
import java.util.Arrays;

/** Avoid repeating a native crash during a remote session. The system
 * retains only an opaque marker, never a device ID, endpoint or ticket. */
final class DisplayRecovery {
    private static final byte[] ACTIVE = {0x53, 0x46, 0x01};
    private static final long MAX_AGE = 24L * 60 * 60 * 1000;
    private final ActivityManager manager;
    final boolean software;
    private boolean active;

    DisplayRecovery(Activity activity) {
        manager = activity.getSystemService(ActivityManager.class);
        software = (Build.VERSION.SDK_INT >= 30 && manager != null &&
            previousCrash(activity.getPackageName())) || RendererCheck.needsSoftwareWindow();
        // Android allows enabling, but not disabling, acceleration on an
        // individual window. Set it before the decor is created.
        if (!software) activity.getWindow().addFlags(
            WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED);
    }

    private boolean previousCrash(String process) {
        try {
            for (ApplicationExitInfo info : manager.getHistoricalProcessExitReasons(process, 0, 6)) {
                if (!process.equals(info.getProcessName())) continue;
                return recentSessionCrash(System.currentTimeMillis(), info.getTimestamp(),
                    info.getReason(), info.getProcessStateSummary());
            }
        } catch (RuntimeException ignored) {
            // The system may not expose exit history. Keep the normal path.
        }
        return false;
    }

    static boolean recentSessionCrash(long now, long timestamp, int reason, byte[] marker) {
        return timestamp > 0 && timestamp <= now && now - timestamp < MAX_AGE &&
            reason == ApplicationExitInfo.REASON_CRASH_NATIVE && Arrays.equals(ACTIVE, marker);
    }

    void session(boolean value) {
        if (value == active || manager == null || Build.VERSION.SDK_INT < 30) return;
        active = value;
        try {
            manager.setProcessStateSummary(value ? ACTIVE : null);
        } catch (RuntimeException ignored) {
            // Updates can be rate-limited. A diagnostic must never block a connection.
        }
    }
}
