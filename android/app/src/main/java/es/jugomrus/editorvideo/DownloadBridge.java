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
    private boolean closed;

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
            Downloads.publish(activity.getContentResolver(), pending);
            pending = null;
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
        }
    }

    synchronized void close() {
        closed = true;
        cancelDownload();
    }
}
