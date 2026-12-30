package net.stillwave.app;

import android.app.Activity;
import android.app.Instrumentation;
import android.app.NotificationManager;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.KeyEvent;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.webkit.WebView;
import org.json.JSONObject;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/** No test libraries or network: exercised on an airplane-mode emulator by CI. */
public final class OfflineInstrumentation extends Instrumentation {
    private int completed;
    @Override public void onCreate(Bundle arguments) { super.onCreate(arguments); start(); }
    @Override public void onStart() {
        super.onStart();
        Bundle result = new Bundle();
        try {
            runCase("coldOfflineLaunch", this::coldOfflineLaunch);
            result.putString("stream", "Stillwave: " + completed + " offline integration test passed\n");
            finish(Activity.RESULT_OK, result);
        } catch (Throwable error) {
            result.putString("stream", android.util.Log.getStackTraceString(error));
            finish(Activity.RESULT_CANCELED, result);
        }
    }
    private void runCase(String name, ThrowingRunnable test) throws Exception {
        Bundle status = new Bundle(); status.putString("id", "Stillwave"); status.putInt("numtests", 1);
        status.putInt("current", 1); status.putString("class", getClass().getName()); status.putString("test", name);
        sendStatus(1, status);
        try { test.run(); completed++; sendStatus(0, status); }
        catch (Throwable failure) {
            status.putString("stack", android.util.Log.getStackTraceString(failure)); sendStatus(-2, status);
            throw new AssertionError(failure);
        }
    }
    private interface ThrowingRunnable { void run() throws Exception; }
    private interface StateCheck { boolean test(JSONObject state) throws Exception; }
    /** Poll the service: emulators take anything from milliseconds to seconds to act on a request. */
    private static JSONObject awaitState(String message, StateCheck check) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + 8000;
        while (true) {
            JSONObject state = new JSONObject(PlaybackService.stateJson());
            if (check.test(state)) return state;
            require(SystemClock.elapsedRealtime() < deadline, message + ": " + state);
            SystemClock.sleep(50);
        }
    }
    /** Press the notification's first control once it reads as expected; the system posts updates asynchronously. */
    private void pressNotification(String title) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + 8000;
        while (true) {
            android.service.notification.StatusBarNotification[] notices = getTargetContext().getSystemService(NotificationManager.class).getActiveNotifications();
            android.app.Notification.Action action = notices.length == 0 ? null : notices[0].getNotification().actions[0];
            if (action != null && title.contentEquals(action.title)) { action.actionIntent.send(); return; }
            require(SystemClock.elapsedRealtime() < deadline, "Notification offers " + title + ", not " + (action == null ? "nothing" : action.title));
            SystemClock.sleep(50);
        }
    }
    private static void require(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }
    /** The page keeps clear of the system bars, which Android 15 draws over the app; Back closes a sheet, not the app. */
    private void checkWindow(WebView web) throws Exception {
        if (android.os.Build.VERSION.SDK_INT >= 30) runOnMainSync(() -> {
            android.graphics.Insets bars = web.getRootWindowInsets().getInsets(WindowInsets.Type.systemBars());
            int[] at = new int[2]; web.getLocationInWindow(at);
            require(bars.top > 0 && at[1] >= bars.top && at[1] + web.getHeight() <= web.getRootView().getHeight() - bars.bottom, "Page at " + at[1] + ", " + web.getHeight() + " high, under " + bars);
        });
        evaluate(web, "document.getElementById('settingsSheet').showModal()");
        sendKeyDownUpSync(KeyEvent.KEYCODE_BACK);
        long deadline = SystemClock.elapsedRealtime() + 8000;
        while (!"true".equals(evaluate(web, "document.querySelector('dialog[open]')===null"))) { require(SystemClock.elapsedRealtime() < deadline, "Back closes the sheet"); SystemClock.sleep(50); }
        require(web.hasWindowFocus(), "The app stays on screen");
    }
    private void coldOfflineLaunch() throws Exception {
        require(MainActivity.isBundled(android.net.Uri.parse(MainActivity.HOME)), "Accept bundled HTTPS origin");
        for (String url : new String[] {"file:///data/data/net.stillwave.app/secret", "content://media/secret", "https://example.com/assets/web/index.html", "https://appassets.androidplatform.net.evil/assets/web/index.html", "https://appassets.androidplatform.net/assets/web/%2e%2e/secret", "https://appassets.androidplatform.net:444/assets/web/index.html", "https://evil@appassets.androidplatform.net/assets/web/index.html"}) {
            require(!MainActivity.isBundled(android.net.Uri.parse(url)), "Reject untrusted path: " + url);
        }
        require(MainActivity.mime("js/app.js").equals("application/javascript"), "ES module MIME");
        PackageInfo info = getTargetContext().getPackageManager().getPackageInfo("net.stillwave.app", 4096);
        for (String permission : info.requestedPermissions) require(!permission.equals("android.permission.INTERNET"), "No INTERNET permission");
        require(android.provider.Settings.Global.getInt(getTargetContext().getContentResolver(), "airplane_mode_on", 0) == 1, "CI must enable airplane mode");
        Activity activity = startActivitySync(new Intent(getTargetContext(), MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        AtomicReference<WebView> view = new AtomicReference<>();
        runOnMainSync(() -> view.set((WebView) ((ViewGroup) ((ViewGroup) activity.findViewById(android.R.id.content)).getChildAt(0)).getChildAt(0)));
        WebView web = view.get();
        long deadline = SystemClock.elapsedRealtime() + 30000;
        // about:blank can initially report complete before loadUrl commits. Wait
        // for the actual bundled URL and initialized player, not that first state.
        String initialized = "location.href==='" + MainActivity.HOME + "' && document.readyState==='complete' && window.__stillwaveReady===true && !document.getElementById('playButton').disabled && document.getElementById('offlineStatus').textContent.indexOf('Built in')>=0";
        while (!"true".equals(evaluate(web, initialized)) && SystemClock.elapsedRealtime() < deadline) SystemClock.sleep(100);
        if (!"true".equals(evaluate(web, initialized))) {
            throw new AssertionError("Bundled JavaScript initialized the live UI offline: " + evaluate(web, "location.href"));
        }
        require("true".equals(evaluate(web, "location.origin==='https://appassets.androidplatform.net' && typeof NativeAudio==='object' && document.querySelectorAll('button').length>0")), "Offline UI and bridge present");
        require("true".equals(evaluate(web, "Array.prototype.every.call(document.querySelectorAll('script[src]'),function(script){return script.src.indexOf(location.origin+'/assets/web/')===0;})")), "Every script is bundled on the trusted origin");
        checkWindow(web);
        // Exercise expanded settings through the real DOM event handlers before
        // the first offline playback. Reflection below observes validated service
        // controls, not a JavaScript bridge stub or saved UI-only preferences.
        String expansionSetup = "(function(){var keys={synth:'fm',brightness:.18,space:.7,stereo:0,density:.8,musicVolume:.65,bassVolume:.2,melodyVolume:.4,beatVolume:.3};var style=document.querySelector('[data-style=glass]'),air=document.querySelector('[data-air=ocean]');if(!style||!air)return false;style.click();air.click();for(var key in keys){var el=document.getElementById(key);if(!el)return false;el.value=String(keys[key]);el.dispatchEvent(new Event(el.type==='range'?'input':'change'));}return true;})()";
        require("true".equals(evaluate(web, expansionSetup)), "Expanded offline sound controls exist and handle input");
        evaluate(web, "document.querySelectorAll('[data-duration]')[0].click(); document.getElementById('volume').value='0.25'; document.getElementById('volume').dispatchEvent(new Event('input')); document.getElementById('playButton').click(); true");
        deadline = SystemClock.elapsedRealtime() + 8000;
        while (!new JSONObject(PlaybackService.stateJson()).optBoolean("playing") && SystemClock.elapsedRealtime() < deadline) SystemClock.sleep(100);
        SystemClock.sleep(1200);
        JSONObject playing = new JSONObject(PlaybackService.stateJson());
        require(playing.getBoolean("playing") && !playing.has("error"), "Native playback started: " + playing);
        require(playing.getDouble("elapsed") > .5 && playing.getLong("renderedFrames") > 0, "AudioTrack worker produced audio");
        java.lang.reflect.Field controlsField = PlaybackService.class.getDeclaredField("controls");
        controlsField.setAccessible(true);
        java.util.Map<String, Object> expanded = ((net.stillwave.audio.Settings) controlsField.get(null)).toMap();
        require("glass".equals(expanded.get("style")) && "fm".equals(expanded.get("synth")) && "ocean".equals(expanded.get("ambience")), "Style, synth and texture reached validated native controls: " + expanded);
        String[] mixKeys = {"brightness", "space", "stereo", "density", "musicVolume", "bassVolume", "melodyVolume"};
        double[] mixValues = {.18, .7, 0, .8, .65, .2, .4};
        for (int i = 0; i < mixKeys.length; i++) require(expanded.get(mixKeys[i]) instanceof Number && Math.abs(((Number) expanded.get(mixKeys[i])).doubleValue() - mixValues[i]) < .0001, "Native expanded control preserved: " + mixKeys[i]);
        android.util.Log.i("StillwaveExpansion", "Expanded controls verified offline: " + expanded);
        require(getTargetContext().getSystemService(NotificationManager.class).getActiveNotifications().length > 0, "Media notification exists");
        evaluate(web, "NativeAudio.pause(); true");
        JSONObject paused = awaitState("Pause bridge", state -> !state.getBoolean("playing"));
        SystemClock.sleep(700);
        require(Math.abs(new JSONObject(PlaybackService.stateJson()).getDouble("elapsed") - paused.getDouble("elapsed")) < .03, "Paused clock frozen");
        evaluate(web, "NativeAudio.start('{}'); true");
        awaitState("Resume retains elapsed", state -> state.getBoolean("playing") && state.getDouble("elapsed") > paused.getDouble("elapsed"));
        // Exercise the real immutable notification PendingIntents, not just a bridge stub.
        pressNotification("Pause");
        awaitState("Notification pause control", state -> !state.getBoolean("playing"));
        pressNotification("Play");
        awaitState("Notification play control", state -> state.getBoolean("playing"));
        if (android.os.Build.VERSION.SDK_INT >= 33) require(getTargetContext().checkSelfPermission("android.permission.POST_NOTIFICATIONS") != android.content.pm.PackageManager.PERMISSION_GRANTED, "Playback works with notifications denied");
        evaluate(web, "NativeAudio.pause(); NativeAudio.start('{}'); true"); SystemClock.sleep(400);
        awaitState("Rapid pause/resume clock acknowledges play", state -> state.getBoolean("playing"));
        // Move the session to just before a one-minute limit: the service's own timer has to end it.
        java.lang.reflect.Field clock = PlaybackService.class.getDeclaredField("CLOCK"), played = net.stillwave.audio.SessionClock.class.getDeclaredField("accumulated");
        clock.setAccessible(true); played.setAccessible(true);
        played.setLong(clock.get(null), 59_000_000_000L);
        evaluate(web, "NativeAudio.update('{\"duration\":1}'); true");
        awaitState("Session timer ends playback", state -> !state.getBoolean("playing") && state.getDouble("elapsed") == 0);
        SystemClock.sleep(500);
        evaluate(web, "NativeAudio.start('{\"duration\":0}'); true");
        awaitState("Playback starts again after a timed session", state -> state.getBoolean("playing"));
        long before = new JSONObject(PlaybackService.stateJson()).getLong("renderedFrames");
        runOnMainSync(() -> activity.moveTaskToBack(true));
        getUiAutomation().executeShellCommand("input keyevent KEYCODE_SLEEP").close();
        JSONObject background = awaitState("Screen-off native playback continues beyond frame " + before, state -> state.getBoolean("playing") && state.getLong("renderedFrames") > before + 88200);
        require(background.optBoolean("wakeLockHeld"), "Partial wake lock held while playing");
        runOnMainSync(() -> PlaybackService.dispatchIfRunning(PlaybackService.PAUSE, null));
        SystemClock.sleep(600);
        require(!new JSONObject(PlaybackService.stateJson()).optBoolean("wakeLockHeld"), "Pause releases wake lock");
        getTargetContext().getSystemService(NotificationManager.class).getActiveNotifications()[0].getNotification().actions[1].actionIntent.send();
        SystemClock.sleep(500);
        JSONObject stopped = new JSONObject(PlaybackService.stateJson());
        require(!stopped.getBoolean("playing") && stopped.getDouble("elapsed") == 0, "Stop resets session");
        require(getTargetContext().getSystemService(NotificationManager.class).getActiveNotifications().length == 0, "Stop removes notification");
        runOnMainSync(activity::finish);
    }
    // Pure Java policy: submission and stack collection share the same total budget.
    static final class CallbackDeadline {
        final long started;
        CallbackDeadline(long started) { this.started = started; }
        long remainingMillis(long now, long budget) {
            return Math.max(0, budget - (now - started));
        }
    }
    private static final String PROBE_TAG = "StillwaveJsProbe";
    private static void dumpJavaThreads(String description) {
        android.util.Log.e(PROBE_TAG, "phase=thread-dump script=" + description);
        // Includes main and JavaBridge even when neither is making progress.
        for (java.util.Map.Entry<Thread, StackTraceElement[]> entry : Thread.getAllStackTraces().entrySet()) {
            Thread thread = entry.getKey();
            android.util.Log.e(PROBE_TAG, "thread=" + thread.getName() + " id=" + thread.getId() + " state=" + thread.getState());
            for (StackTraceElement frame : entry.getValue()) android.util.Log.e(PROBE_TAG, "    at " + frame);
        }
    }
    private String evaluate(WebView view, String script) throws Exception {
        CallbackDeadline deadline = new CallbackDeadline(SystemClock.elapsedRealtime());
        String description = script.replace('\n', ' ').replace('\r', ' ');
        CountDownLatch latch = new CountDownLatch(1);
        AtomicReference<String> value = new AtomicReference<>();
        AtomicReference<Throwable> submissionFailure = new AtomicReference<>();
        java.util.concurrent.atomic.AtomicLong callbackAt = new java.util.concurrent.atomic.AtomicLong(-1);
        android.util.Log.i(PROBE_TAG, "phase=enqueue elapsedMs=0 script=" + description);
        // Do not block in runOnMainSync: main-thread queue latency must also be
        // observable and bounded, rather than hiding before the callback wait.
        boolean posted = new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> {
            android.util.Log.i(PROBE_TAG, "phase=submitted elapsedMs=" + (SystemClock.elapsedRealtime() - deadline.started) + " script=" + description);
            try {
                view.evaluateJavascript(script, result -> {
                    long now = SystemClock.elapsedRealtime();
                    value.set(result);
                    callbackAt.set(now);
                    android.util.Log.i(PROBE_TAG, "phase=callback elapsedMs=" + (now - deadline.started) + " late=" + (now - deadline.started > 5000) + " script=" + description);
                    latch.countDown();
                });
                android.util.Log.i(PROBE_TAG, "phase=submit-returned elapsedMs=" + (SystemClock.elapsedRealtime() - deadline.started) + " script=" + description);
            } catch (Throwable error) {
                submissionFailure.set(error);
                latch.countDown();
            }
        });
        require(posted, "Could not enqueue JavaScript: " + description);
        boolean complete = latch.await(deadline.remainingMillis(SystemClock.elapsedRealtime(), 5000), TimeUnit.MILLISECONDS);
        if (!complete) {
            android.util.Log.e(PROBE_TAG, "phase=diagnostic-threshold elapsedMs=" + (SystemClock.elapsedRealtime() - deadline.started) + " script=" + description);
            dumpJavaThreads(description); // Capture before finish() can tear down the process.
            complete = latch.await(deadline.remainingMillis(SystemClock.elapsedRealtime(), 30000), TimeUnit.MILLISECONDS);
        }
        if (submissionFailure.get() != null) throw new AssertionError("JavaScript submission failed: " + description, submissionFailure.get());
        boolean inBudget = complete && callbackAt.get() >= 0 && callbackAt.get() - deadline.started <= 30000;
        if (!inBudget) android.util.Log.e(PROBE_TAG, "phase=timeout elapsedMs=" + (SystemClock.elapsedRealtime() - deadline.started) + " script=" + description);
        require(inBudget, "JavaScript callback timed out (30000ms total): " + description);
        return value.get();
    }
}
