package es.jugomrus.editorvideo;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

public final class ExportService extends Service {
    private static final String CHANNEL = "exportaciones";
    private static final String CANCEL = "es.jugomrus.editorvideo.CANCEL_EXPORT";
    private static final int RUNNING = 10;
    private static final int RESULT = 11;
    private final Handler main = new Handler(Looper.getMainLooper());
    private NotificationManager notices;
    private Thread worker;
    private volatile boolean destroyed;

    @Override
    public void onCreate() {
        super.onCreate();
        notices = getSystemService(NotificationManager.class);
        notices.createNotificationChannel(new NotificationChannel(CHANNEL, "Exportación de vídeo",
            NotificationManager.IMPORTANCE_LOW));
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && CANCEL.equals(intent.getAction())) {
            if (worker != null) worker.interrupt();
            else stopSelf();
            return START_NOT_STICKY;
        }
        TimelineMuxJob job = TimelineMuxJob.claim(intent == null ? null : intent.getStringExtra("timelineJob"));
        if (worker != null) {
            if (job != null) job.fail("Ya hay una exportación en curso.");
            return START_NOT_STICKY;
        }
        Uri source = intent == null ? null : intent.getData();
        if (source == null && job == null) {
            stopSelf();
            return START_NOT_STICKY;
        }
        try {
            int type = Build.VERSION.SDK_INT >= 35 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROCESSING
                : ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC;
            startForeground(RUNNING, progressNotification(-1), type);
        } catch (IllegalStateException | SecurityException error) {
            if (job != null) job.fail("Android no permitió iniciar la exportación.");
            notices.notify(RESULT, notification("Exportación interrumpida",
                "Android no permitió iniciar el servicio. Abre el editor y vuelve a intentarlo.").build());
            stopSelf();
            return START_NOT_STICKY;
        }
        notices.cancel(RESULT);
        int selectedAudio = intent == null ? -1 : intent.getIntExtra("selectedAudio", -1);
        worker = new Thread(() -> export(source, selectedAudio, job), "Editor exportación MP4");
        worker.start();
        return START_NOT_STICKY;
    }

    private void export(Uri source, int selectedAudio, TimelineMuxJob job) {
        PowerManager power = getSystemService(PowerManager.class);
        PowerManager.WakeLock wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, getPackageName() + ":export");
        File output = null;
        Uri pending = null;
        Uri result = null;
        String error = null;
        try {
            wakeLock.acquire(6L * 60 * 60 * 1000);
            if (job != null) {
                job.onProgress(this::reportProgress);
                output = job.awaitFile();
            } else {
                File folder = new File(getCacheDir(), "exports");
                if (!folder.isDirectory() && !folder.mkdirs()) throw new IOException("No se pudo preparar el espacio de trabajo.");
                File[] leftovers = folder.listFiles();
                if (leftovers != null) for (File file : leftovers) file.delete();
                output = File.createTempFile("export-", ".mp4", folder);
                Mp4Export.run(this, source, output, selectedAudio, this::reportProgress);
            }
            Mp4Export.checkCancelled();
            reportProgress(95);
            String date = new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.ROOT).format(new Date());
            pending = Downloads.create(getContentResolver(), job == null ? "Prueba-" + date + ".mp4" : job.name, "video/mp4");
            try (var input = new FileInputStream(output);
                 var destination = getContentResolver().openOutputStream(pending)) {
                if (destination == null) throw new IOException("No se pudo abrir Descargas.");
                byte[] bytes = new byte[256 * 1024];
                int count;
                while ((count = input.read(bytes)) != -1) {
                    Mp4Export.checkCancelled();
                    if (job != null && job.status().startsWith("error:")) throw new IOException(job.status().substring(6));
                    destination.write(bytes, 0, count);
                }
            }
            Mp4Export.checkCancelled();
            if (job != null) job.publish(getContentResolver(), pending);
            else Downloads.publish(getContentResolver(), pending);
            result = pending;
            pending = null;
        } catch (IOException | InterruptedException | RuntimeException exception) {
            error = exception instanceof InterruptedException || Thread.currentThread().isInterrupted() ? "Exportación cancelada."
                : exception.getMessage() == null ? "Android no pudo procesar el archivo." : exception.getMessage();
            if (job != null) job.fail(error);
        } finally {
            Downloads.discard(getContentResolver(), pending);
            if (output != null) output.delete();
            if (wakeLock.isHeld()) wakeLock.release();
            Uri saved = result;
            String problem = error;
            main.post(() -> finish(saved, problem));
        }
    }

    private Notification.Builder notification(String title, String message) {
        Intent show = new Intent(this, EditorActivity.class).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP
            | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent open = PendingIntent.getActivity(this, 1, show, PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CHANNEL)
            .setContentTitle(title).setContentText(message).setSmallIcon(android.R.drawable.ic_media_play)
            .setContentIntent(open).setOnlyAlertOnce(true);
    }

    private Notification progressNotification(int progress) {
        Intent action = new Intent(this, ExportService.class).setAction(CANCEL);
        PendingIntent cancel = PendingIntent.getService(this, 2, action, PendingIntent.FLAG_IMMUTABLE);
        String detail = progress < 0 ? "Preparando MP4…" : "Procesando MP4 · " + progress + " %";
        return notification("Exportación de vídeo", detail)
            .setOngoing(true).setProgress(100, Math.max(progress, 0), progress < 0)
            .addAction(new Notification.Action.Builder(null, "Cancelar", cancel).build()).build();
    }

    private void reportProgress(int progress) {
        if (progress % 5 == 0) main.post(() -> {
            if (!destroyed && worker != null && !worker.isInterrupted()) {
                notices.notify(RUNNING, progressNotification(progress));
            }
        });
    }

    private void finish(Uri saved, String error) {
        if (destroyed) return;
        worker = null;
        stopForeground(STOP_FOREGROUND_REMOVE);
        if (saved != null) {
            Intent view = new Intent(Intent.ACTION_VIEW).setDataAndType(saved, "video/mp4")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            PendingIntent open = PendingIntent.getActivity(this, 3, view, PendingIntent.FLAG_IMMUTABLE);
            PendingIntent share = PendingIntent.getActivity(this, 4, Downloads.share(saved, "video/mp4"),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            notices.notify(RESULT, notification("Exportación completada", "MP4 guardado en Descargas / Editor de vídeo.")
                .setContentIntent(open)
                .addAction(new Notification.Action.Builder(null, "Compartir", share).build())
                .setAutoCancel(true).build());
        } else {
            notices.notify(RESULT, notification("Exportación interrumpida",
                error == null ? "No se pudo procesar el vídeo." : error).setAutoCancel(true).build());
        }
        stopSelf();
    }

    @Override
    public void onTimeout(int startId, int foregroundServiceType) {
        if (worker != null) worker.interrupt();
        stopForeground(STOP_FOREGROUND_REMOVE);
        notices.notify(RESULT, notification("Exportación interrumpida",
            "Android agotó el tiempo disponible de procesamiento.").setAutoCancel(true).build());
        stopSelf();
    }

    @Override
    public void onDestroy() {
        destroyed = true;
        if (worker != null) worker.interrupt();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
