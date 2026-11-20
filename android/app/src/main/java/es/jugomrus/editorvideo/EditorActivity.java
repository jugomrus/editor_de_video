package es.jugomrus.editorvideo;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Collections;

public final class EditorActivity extends Activity {
    private static final String HOST = "editor.local";
    private static final String PAGE = "https://" + HOST + "/editor.html";
    private static final int FILES = 1;
    private static final int VIDEO = 2;
    private static final int NOTIFICATIONS = 3;
    private WebView web;
    private DownloadBridge bridge;
    private ValueCallback<Uri[]> fileCallback;
    private boolean pickingVideo;

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        web = new WebView(this);
        web.setOnApplyWindowInsetsListener((view, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                var bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            }
            return insets;
        });
        setContentView(web);
        web.requestApplyInsets();
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setSupportZoom(true);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
        bridge = new DownloadBridge(this);
        web.addJavascriptInterface(bridge, "EditorAndroid");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !PAGE.equals(request.getUrl().toString());
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return localAsset(request.getUrl());
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null || params.getMode() > FileChooserParams.MODE_OPEN_MULTIPLE) {
                    callback.onReceiveValue(null);
                    if (fileCallback == null) message("Selecciona los archivos individualmente en Android.");
                    return true;
                }
                fileCallback = callback;
                try {
                    startActivityForResult(params.createIntent().putExtra(Intent.EXTRA_LOCAL_ONLY, true), FILES);
                } catch (ActivityNotFoundException | SecurityException error) {
                    fileCallback = null;
                    callback.onReceiveValue(null);
                    message("Android no pudo abrir el selector de archivos.");
                }
                return true;
            }
        });
        pickingVideo = state != null && state.getBoolean("pickingVideo");
        web.loadUrl(PAGE);
    }

    private WebResourceResponse localAsset(Uri uri) {
        String path = uri.getPath();
        if ("https".equals(uri.getScheme()) && HOST.equals(uri.getAuthority())
                && path != null && path.matches("/[a-zA-Z0-9_./-]+") && !path.contains("..")) {
            try {
                if ("/editor.html".equals(path)) {
                    try (var input = getAssets().open("editor.html");
                         var buffer = new ByteArrayOutputStream()) {
                        byte[] bytes = new byte[8192];
                        int count;
                        while ((count = input.read(bytes)) != -1) buffer.write(bytes, 0, count);
                        String html = new String(buffer.toByteArray(), StandardCharsets.UTF_8)
                            .replace("media-src blob:", "connect-src blob:; media-src blob:")
                            .replace("</head>", "<link rel=\"stylesheet\" href=\"android-timeline.css\">"
                                + "<script defer src=\"android-editor.js\"></script>"
                                + "<script defer src=\"android-timeline.js\"></script></head>");
                        return new WebResourceResponse("text/html", "UTF-8", new ByteArrayInputStream(
                            html.getBytes(StandardCharsets.UTF_8)));
                    }
                }
                String mime = path.endsWith(".js") ? "application/javascript"
                    : path.endsWith(".css") ? "text/css" : null;
                if (mime != null) return new WebResourceResponse(mime, "UTF-8", getAssets().open(path.substring(1)));
            } catch (IOException ignored) {
            }
        }
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", Collections.emptyMap(),
            new ByteArrayInputStream(new byte[0]));
    }

    void chooseExportSource() {
        if (isFinishing() || isDestroyed() || pickingVideo) return;
        new AlertDialog.Builder(this)
            .setTitle("Prueba de exportación en segundo plano")
            .setMessage("Selecciona un MP4 H.264 con audio AAC o sin audio. Se guardará una copia "
                + "en Descargas mientras puedes bloquear la pantalla. Esta prueba utiliza el archivo original.")
            .setNegativeButton("Cancelar", null)
            .setPositiveButton("Seleccionar MP4", (dialog, which) -> {
                if (Build.VERSION.SDK_INT >= 33
                        && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                        && !getPreferences(MODE_PRIVATE).getBoolean("askedNotifications", false)) {
                    getPreferences(MODE_PRIVATE).edit().putBoolean("askedNotifications", true).apply();
                    requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTIFICATIONS);
                } else openExportPicker();
            }).show();
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request == NOTIFICATIONS && !isFinishing()) openExportPicker();
    }

    private void openExportPicker() {
        Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType("video/mp4").putExtra(Intent.EXTRA_LOCAL_ONLY, true);
        try {
            startActivityForResult(picker, VIDEO);
            pickingVideo = true;
        } catch (ActivityNotFoundException | SecurityException error) {
            message("Android no pudo abrir el selector de vídeos.");
        }
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == FILES && fileCallback != null) {
            ValueCallback<Uri[]> callback = fileCallback;
            fileCallback = null;
            callback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
        }
        if (request != VIDEO) return;
        pickingVideo = false;
        if (result != RESULT_OK || data == null || data.getData() == null) return;
        Uri source = data.getData();
        if (!"content".equals(source.getScheme())) {
            message("Selecciona un archivo de vídeo local.");
            return;
        }
        Intent export = new Intent(this, ExportService.class).setData(source)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            startForegroundService(export);
        } catch (IllegalStateException | SecurityException error) {
            message("Android no pudo iniciar la exportación.");
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putBoolean("pickingVideo", pickingVideo);
    }

    void message(String text) {
        if (!isFinishing() && !isDestroyed()) Toast.makeText(this, text, Toast.LENGTH_LONG).show();
    }

    @Override
    protected void onDestroy() {
        if (fileCallback != null) fileCallback.onReceiveValue(null);
        bridge.close();
        web.removeJavascriptInterface("EditorAndroid");
        web.destroy();
        super.onDestroy();
    }
}
