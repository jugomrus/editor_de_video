package es.jugomrus.editorvideo;

import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import android.net.Uri;
import android.os.SystemClock;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.function.IntConsumer;

final class TimelineMuxJob {
    private static TimelineMuxJob pending;
    final String id = UUID.randomUUID().toString();
    final String name;
    private final File cache;
    private final int width;
    private final int height;
    private final boolean audio;
    private final CountDownLatch ready = new CountDownLatch(1);
    private final ByteArrayOutputStream sample = new ByteArrayOutputStream();
    private File output;
    private MediaMuxer muxer;
    private int track;
    private int audioTrack = -1;
    private long lastAudioTime = -1;
    private volatile String status = "Preparando la exportación";
    private volatile boolean failed;
    private volatile long lastSampleAt = SystemClock.elapsedRealtime();
    private volatile Uri result;
    private volatile IntConsumer progressListener;
    private int lastProgress = -1;

    TimelineMuxJob(File cache, String name, int width, int height, boolean audio) {
        this.cache = cache;
        this.name = name;
        this.width = width;
        this.height = height;
        this.audio = audio;
    }

    static synchronized boolean reserve(TimelineMuxJob job) {
        if (pending != null) return false;
        pending = job;
        return true;
    }

    static synchronized TimelineMuxJob claim(String id) {
        if (pending == null || !pending.id.equals(id)) return null;
        TimelineMuxJob job = pending;
        pending = null;
        return job;
    }

    synchronized boolean write(byte[] bytes, boolean last, long time, boolean key, boolean audioSample) {
        if (failed || ready.getCount() == 0 || time < 0 || sample.size() + bytes.length > 64 * 1024 * 1024) return false;
        try {
            lastSampleAt = SystemClock.elapsedRealtime();
            sample.write(bytes);
            if (!last) return true;
            byte[] frame = sample.toByteArray();
            sample.reset();
            if (frame.length == 0) throw new IOException("El codificador devolvió un fotograma vacío.");
            if (audioSample && (audioTrack < 0 || time <= lastAudioTime)) throw new IOException("Las muestras AAC no están ordenadas o no se pudo crear su pista.");
            if (muxer == null) start(frame, key);
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            info.set(0, frame.length, time, key ? MediaCodec.BUFFER_FLAG_KEY_FRAME : 0);
            muxer.writeSampleData(audioSample ? audioTrack : track, ByteBuffer.wrap(frame), info);
            if (audioSample) lastAudioTime = time;
            status = "Renderizando";
            return true;
        } catch (IOException | RuntimeException error) {
            fail(error.getMessage() == null ? "No se pudo escribir el vídeo." : error.getMessage());
            return false;
        }
    }

    private void start(byte[] frame, boolean key) throws IOException {
        if (!key) throw new IOException("Falta el fotograma inicial H.264.");
        ByteBuffer sps = parameterSet(frame, 7);
        ByteBuffer pps = parameterSet(frame, 8);
        if (sps == null || pps == null) throw new IOException("El codificador H.264 no entregó sus parámetros.");
        output = File.createTempFile("timeline-", ".mp4", cache);
        muxer = new MediaMuxer(output.getPath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
        MediaFormat format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height);
        format.setByteBuffer("csd-0", sps);
        format.setByteBuffer("csd-1", pps);
        track = muxer.addTrack(format);
        if (audio) {
            MediaFormat sound = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, 48000, 2);
            sound.setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC);
            // AudioSpecificConfig: AAC-LC, 48 kHz, estéreo.
            sound.setByteBuffer("csd-0", ByteBuffer.wrap(new byte[]{0x11, (byte) 0x90}));
            audioTrack = muxer.addTrack(sound);
        }
        muxer.start();
    }

    private static int startCode(byte[] frame, int from) {
        for (int i = from; i + 2 < frame.length; i++) {
            if (frame[i] == 0 && frame[i + 1] == 0 && frame[i + 2] == 1) return i;
        }
        return -1;
    }

    private static ByteBuffer parameterSet(byte[] frame, int type) {
        int offset = startCode(frame, 0);
        while (offset >= 0 && offset + 3 < frame.length) {
            int header = offset + 3;
            int next = startCode(frame, header + 1);
            int end = next < 0 ? frame.length : next;
            while (end > header && frame[end - 1] == 0) end--;
            if ((frame[header] & 31) == type && end > header) {
                ByteBuffer result = ByteBuffer.allocate(4 + end - header);
                result.putInt(1);
                result.put(frame, header, end - header);
                return result.flip();
            }
            offset = next;
        }
        return null;
    }

    synchronized boolean complete() {
        if (failed || muxer == null || ready.getCount() == 0 || sample.size() != 0) return false;
        if (audio && lastAudioTime < 0) return false;
        try {
            muxer.stop();
            closeMuxer();
            status = "Guardando en Descargas";
            ready.countDown();
            return true;
        } catch (RuntimeException error) {
            fail("No se pudo cerrar el MP4.");
            return false;
        }
    }

    private void closeMuxer() {
        MediaMuxer current = muxer;
        muxer = null;
        if (current != null) {
            try { current.release(); } catch (RuntimeException ignored) {}
        }
    }

    synchronized void fail(String message) {
        if (failed || "saved".equals(status)) return;
        failed = true;
        status = "error:" + message;
        closeMuxer();
        sample.reset();
        if (output != null) output.delete();
        ready.countDown();
    }

    File awaitFile() throws IOException, InterruptedException {
        while (!ready.await(15, TimeUnit.SECONDS)) {
            if (SystemClock.elapsedRealtime() - lastSampleAt > 120_000) {
                fail("El renderizador dejó de enviar fotogramas. Abre de nuevo el editor y vuelve a exportar.");
            }
        }
        if (failed || output == null) throw new IOException(status.startsWith("error:") ? status.substring(6) : status);
        return output;
    }

    synchronized void progress(int percent) {
        if (!failed && percent > lastProgress && percent <= 90) {
            lastProgress = percent;
            if (progressListener != null) progressListener.accept(percent);
        }
    }

    synchronized void rendererClosed() {
        if (ready.getCount() != 0) fail("El renderizador de Android se cerró.");
    }

    void onProgress(IntConsumer listener) { progressListener = listener; }
    synchronized void publish(android.content.ContentResolver resolver, Uri saved) throws IOException {
        if (failed) throw new IOException(status.substring(6));
        Downloads.publish(resolver, saved);
        result = saved;
        status = "saved";
    }

    Uri result() { return result; }
    String status() { return status; }
}
