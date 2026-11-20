package es.jugomrus.editorvideo;

import android.net.Uri;
import android.util.Base64;
import android.webkit.JavascriptInterface;

import java.io.IOException;
import java.io.OutputStream;
import java.util.Locale;

public final class DownloadBridge {
    private final EditorActivity activity;
    private OutputStream stream;
    private Uri pending;
    private String pendingMime;
    private boolean closed;
    private TimelineMuxJob timeline;

    DownloadBridge(EditorActivity activity) {
        this.activity = activity;
    }

    @JavascriptInterface
    public void pickVideo() {
        activity.runOnUiThread(activity::chooseExportSource);
    }

    @JavascriptInterface
    public void message(String message) {
        activity.runOnUiThread(() -> activity.message(message));
    }

    @JavascriptInterface
    public boolean hasSharedVideo() { return activity.hasSharedVideo(); }

    @JavascriptInterface
    public boolean receiveSharedInChooser() { return activity.receiveSharedInChooser(); }

    @JavascriptInterface
    public void setExportRendering(boolean active, boolean keepScreenOn) {
        activity.runOnUiThread(() -> activity.setExportRendering(active, keepScreenOn));
    }

    @JavascriptInterface
    public synchronized boolean beginTimelineExport(String name, int width, int height, boolean audio) {
        if (closed || width < 2 || height < 2 || width > 3840 || height > 3840
                || name == null || name.length() > 145) return false;
        if (timeline != null && !timeline.status().equals("saved") && !timeline.status().startsWith("error:")) return false;
        String clean = name.replace('/', '-').replace((char) 92, '-').replaceAll("\\p{Cntrl}", "-");
        TimelineMuxJob job = new TimelineMuxJob(activity.getCacheDir(), clean + ".mp4", width, height, audio);
        if (!TimelineMuxJob.reserve(job)) return false;
        timeline = job;
        activity.runOnUiThread(() -> activity.startTimelineExport(job));
        return true;
    }

    @JavascriptInterface
    public synchronized boolean timelineSample(String encoded, boolean last, long timestamp, boolean key, boolean audio) {
        if (timeline == null || encoded == null || encoded.length() > 262144) return false;
        try { return timeline.write(Base64.decode(encoded, Base64.NO_WRAP), last, timestamp, key, audio); }
        catch (IllegalArgumentException error) { return false; }
    }

    @JavascriptInterface
    public synchronized void timelineProgress(int percent) { if (timeline != null) timeline.progress(percent); }

    @JavascriptInterface
    public synchronized boolean finishTimelineExport() { return timeline != null && timeline.complete(); }

    @JavascriptInterface
    public synchronized String timelineExportStatus() { return timeline == null ? "error:Sin exportación." : timeline.status(); }

    @JavascriptInterface
    public synchronized void cancelTimelineExport() {
        if (timeline != null) timeline.fail("Exportación cancelada.");
    }

    @JavascriptInterface
    public synchronized void shareTimelineExport() {
        Uri result = timeline == null ? null : timeline.result();
        if (result != null) activity.runOnUiThread(() -> activity.shareExport(result, "video/mp4"));
    }

    @JavascriptInterface
    public synchronized boolean beginDownload(String proposedName) {
        if (closed || pending != null || proposedName == null || proposedName.length() > 180) return false;
        String name = proposedName.replace('/', '-').replace((char) 92, '-')
            .replaceAll("\\p{Cntrl}", "-").trim();
        String extension = name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        String mime = switch (extension) {
            case "json" -> "application/json";
            case "mp4" -> "video/mp4";
            case "webm" -> "video/webm";
            case "mp3" -> "audio/mpeg";
            default -> null;
        };
        if (mime == null) return false;
        try {
            pendingMime = mime;
            pending = Downloads.create(activity.getContentResolver(), name, mime);
            stream = activity.getContentResolver().openOutputStream(pending);
            if (stream == null) throw new IOException();
            return true;
        } catch (IOException | RuntimeException error) {
            cancelDownload();
            return false;
        }
    }

    @JavascriptInterface
    public synchronized boolean writeDownload(String encoded) {
        if (stream == null || encoded == null || encoded.length() > 262144) return false;
        try {
            stream.write(Base64.decode(encoded, Base64.DEFAULT));
            return true;
        } catch (IOException | RuntimeException error) {
            cancelDownload();
            return false;
        }
    }

    @JavascriptInterface
    public synchronized boolean finishDownload() {
        if (stream == null) return false;
        try {
            stream.close();
            stream = null;
            Uri result = pending;
            String mime = pendingMime;
            Downloads.publish(activity.getContentResolver(), result);
            pending = null;
            pendingMime = null;
            if (!"application/json".equals(mime)) activity.runOnUiThread(() -> activity.offerExportShare(result, mime));
            return true;
        } catch (IOException | RuntimeException error) {
            cancelDownload();
            return false;
        }
    }

    @JavascriptInterface
    public synchronized void cancelDownload() {
        try {
            if (stream != null) stream.close();
        } catch (IOException ignored) {
        } finally {
            stream = null;
            Downloads.discard(activity.getContentResolver(), pending);
            pending = null;
            pendingMime = null;
        }
    }

    synchronized void close() {
        closed = true;
        cancelDownload();
        if (timeline != null) timeline.rendererClosed();
    }
}
