package app.starferry.pocket;

import android.app.ApplicationExitInfo;

public final class DisplayCheck {
    public static void main(String[] args) {
        byte[] session = {0x53, 0x46, 0x01};
        int nativeCrash = ApplicationExitInfo.REASON_CRASH_NATIVE;
        long now = 1800000000000L, cutoff = now - 24L * 60 * 60 * 1000;

        expect(DisplayRecovery.recentSessionCrash(now, now - 10, nativeCrash, session));
        expect(DisplayRecovery.recentSessionCrash(now, cutoff + 1, nativeCrash, session));
        expect(!DisplayRecovery.recentSessionCrash(now, cutoff, nativeCrash, session));
        expect(!DisplayRecovery.recentSessionCrash(now, now + 1, nativeCrash, session));
        expect(!DisplayRecovery.recentSessionCrash(now, now, nativeCrash, null));
        expect(!DisplayRecovery.recentSessionCrash(now, now, nativeCrash, new byte[]{0x53}));
        expect(!DisplayRecovery.recentSessionCrash(now, now, ApplicationExitInfo.REASON_USER_REQUESTED, session));
        expect(!DisplayRecovery.recentSessionCrash(now, now, ApplicationExitInfo.REASON_LOW_MEMORY, session));
        expect(!DisplayRecovery.recentSessionCrash(now, now, ApplicationExitInfo.REASON_CRASH, session));
        expect(RendererCheck.affected("llvmpipe (LLVM 22.1.1, 128 bits)"));
        expect(RendererCheck.affected("Mesa SOFTPIPE"));
        expect(!RendererCheck.affected("Mesa Intel(R) UHD Graphics"));
        expect(!RendererCheck.affected("Adreno (TM) 740"));
        expect(!RendererCheck.affected(null));
        System.out.println("display checked");
    }

    private static void expect(boolean ok) {
        if (!ok) throw new AssertionError("unexpected Android display recovery decision");
    }
}
