import android.app.UiAutomation;
import android.graphics.Point;
import android.os.SystemClock;
import android.view.Display;
import android.view.InputDevice;
import android.view.MotionEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import java.io.BufferedReader;
import java.io.File;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.nio.file.Files;
import java.util.concurrent.TimeoutException;

/**
 * `uiautomator dump` that stays connected. Each `uiautomator dump` starts a VM and a new UiAutomation
 * connection, and waits a full second of quiet from that connection: about 2 s per dump. This server
 * keeps one connection, so the same one-second idle wait counts from the last accessibility event.
 *
 * <p>Quiet since the last event is not enough after an input: when the input has produced no event
 * yet, that second can be long over, and the dump shows the screen from before the input. So the
 * driver sends `mark` before each input, and the next dump waits for a second of quiet counted from
 * the mark or the last event, whichever is later, as a new connection would.
 *
 * <p>Unlike `uiautomator dump`, it dumps a window that stays busy. That command gives up with "could
 * not get idle state" unless the app sends no accessibility event for a second, which never happens
 * while a screen redraws live data such as the mic card. This server waits up to BUSY_MILLIS for
 * that second of quiet and then dumps anyway.
 *
 * <p>Each stdin line `dump <device path>` writes the active window there with the steps and classes
 * of `uiautomator dump <device path>` (com.android.commands.uiautomator.DumpCommand), then answers
 * `ok <byte count>` and the XML, or `error <reason>`. The line `mark` answers `ok`. The line
 * `drag <x> <from y> <to y>` scrolls, marks and answers `ok`. Once connected, the
 * server writes `ready <pid>`; when it cannot connect, `error <reason>`.
 *
 * <p>Run with `CLASSPATH=<this jar>:/system/framework/uiautomator.jar app_process /system/bin
 * UiDumpServer`. The uiautomator classes are hidden API, so they are reached by reflection.
 */
public final class UiDumpServer {
    private static final long IDLE_MILLIS = 1000;
    private static final long BUSY_MILLIS = 3000;

    private static final int DRAG_STEPS = 8;
    private static final long STEP_MILLIS = 16;
    /** The finger rests this long before it lifts, so the page does not fling on afterwards. */
    private static final long REST_MILLIS = 150;

    /** Scrolls the page by the distance between the two y values, less the first step. Each event
     * returns once the app has handled it, so the page is where it stays afterwards, however slow
     * the app or this process is. `input swipe` flings instead, and so do steps with no time
     * between them, whatever the rest. */
    private static void drag(UiAutomation automation, int x, int fromY, int toY) throws Exception {
        long downTime = SystemClock.uptimeMillis();
        touch(automation, downTime, MotionEvent.ACTION_DOWN, x, fromY);
        for (int step = 1; step <= DRAG_STEPS; step++) {
            Thread.sleep(STEP_MILLIS);
            touch(automation, downTime, MotionEvent.ACTION_MOVE, x, fromY + (toY - fromY) * step / DRAG_STEPS);
        }
        Thread.sleep(REST_MILLIS);
        touch(automation, downTime, MotionEvent.ACTION_MOVE, x, toY);
        touch(automation, downTime, MotionEvent.ACTION_UP, x, toY);
    }

    private static void touch(UiAutomation automation, long downTime, int action, int x, int y) {
        MotionEvent event = MotionEvent.obtain(downTime, SystemClock.uptimeMillis(), action, x, y, 0);
        event.setSource(InputDevice.SOURCE_TOUCHSCREEN);
        boolean handled = automation.injectInputEvent(event, true);
        event.recycle();
        if (!handled) throw new IllegalStateException("Android refused a touch event");
    }

    public static void main(String[] args) throws Exception {
        Class<?> wrapperClass = Class.forName("com.android.uiautomator.core.UiAutomationShellWrapper");
        Object wrapper = wrapperClass.getDeclaredConstructor().newInstance();
        PrintStream out = new PrintStream(System.out, false);
        try {
            wrapperClass.getMethod("connect").invoke(wrapper);
        } catch (InvocationTargetException error) {
            // Most often another UiAutomation user, such as a second run, holds the device.
            out.println("error " + String.valueOf(error.getCause()).replace('\n', ' '));
            out.flush();
            System.exit(1);
        }
        wrapperClass.getMethod("setCompressedLayoutHierarchy", boolean.class).invoke(wrapper, false);
        UiAutomation automation = (UiAutomation) wrapperClass.getMethod("getUiAutomation").invoke(wrapper);
        Method dumpWindow = Class.forName("com.android.uiautomator.core.AccessibilityNodeInfoDumper")
            .getMethod("dumpWindowToFile", AccessibilityNodeInfo.class, File.class, int.class, int.class, int.class);
        Class<?> displays = Class.forName("android.hardware.display.DisplayManagerGlobal");
        Object displayManager = displays.getMethod("getInstance").invoke(null);
        Method realDisplay = displays.getMethod("getRealDisplay", int.class);

        BufferedReader in = new BufferedReader(new InputStreamReader(System.in));
        out.println("ready " + android.os.Process.myPid());
        out.flush();
        try {
            long markedAt = 0;
            for (String line; (line = in.readLine()) != null; ) {
                if (line.equals("mark")) {
                    markedAt = SystemClock.uptimeMillis();
                    out.println("ok");
                    out.flush();
                    continue;
                }
                if (line.startsWith("drag ")) {
                    String[] words = line.split(" ");
                    markedAt = SystemClock.uptimeMillis();
                    try {
                        drag(automation, Integer.parseInt(words[1]), Integer.parseInt(words[2]), Integer.parseInt(words[3]));
                        out.println("ok");
                    } catch (Exception error) {
                        out.println("error " + String.valueOf(error).replace('\n', ' '));
                    }
                    out.flush();
                    continue;
                }
                if (!line.startsWith("dump ")) {
                    out.println("error unknown command " + line);
                    out.flush();
                    continue;
                }
                File file = new File(line.substring("dump ".length()));
                // A failed dump must not hand back the previous one.
                file.delete();
                try {
                    long sinceMark = SystemClock.uptimeMillis() - markedAt;
                    if (sinceMark < IDLE_MILLIS) Thread.sleep(IDLE_MILLIS - sinceMark);
                    try {
                        automation.waitForIdle(IDLE_MILLIS, BUSY_MILLIS);
                    } catch (TimeoutException busy) {
                        // The window keeps changing; its current state is the one to read.
                    }
                    if (android.os.Build.VERSION.SDK_INT >= 34) automation.clearCache();
                    AccessibilityNodeInfo root = automation.getRootInActiveWindow();
                    if (root == null) throw new IllegalStateException("null root node returned by UiTestAutomationBridge.");
                    Display display = (Display) realDisplay.invoke(displayManager, 0);
                    Point size = new Point();
                    display.getRealSize(size);
                    dumpWindow.invoke(null, root, file, display.getRotation(), size.x, size.y);
                    byte[] xml = Files.readAllBytes(file.toPath());
                    out.println("ok " + xml.length);
                    out.write(xml);
                } catch (Exception error) {
                    out.println("error " + String.valueOf(error).replace('\n', ' '));
                }
                out.flush();
            }
        } finally {
            wrapperClass.getMethod("disconnect").invoke(wrapper);
        }
    }
}
