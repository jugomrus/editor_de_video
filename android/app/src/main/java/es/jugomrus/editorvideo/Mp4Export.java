package es.jugomrus.editorvideo;

import android.content.Context;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import android.net.Uri;

import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.Arrays;
import java.util.function.IntConsumer;

final class Mp4Export {
    private Mp4Export() {}

    static void run(Context context, Uri source, File output, IntConsumer progress) throws IOException {
        MediaExtractor extractor = new MediaExtractor();
        try {
            extractor.setDataSource(context, source, null);
            MediaMuxer muxer = new MediaMuxer(output.getPath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
            try {
                copyTracks(extractor, muxer, progress);
            } finally {
                muxer.release();
            }
        } finally {
            extractor.release();
        }
    }

    private static void copyTracks(MediaExtractor extractor, MediaMuxer muxer, IntConsumer progress) throws IOException {
        int[] destinations = new int[extractor.getTrackCount()];
        Arrays.fill(destinations, -1);
        int video = -1;
        boolean audio = false;
        long duration = 0;
        for (int i = 0; i < destinations.length; i++) {
            MediaFormat format = extractor.getTrackFormat(i);
            String mime = format.getString(MediaFormat.KEY_MIME);
            if (mime != null && mime.startsWith("video/")) {
                if (video >= 0 || !MediaFormat.MIMETYPE_VIDEO_AVC.equals(mime)) {
                    throw new IOException("Selecciona un MP4 con una sola pista H.264.");
                }
                video = i;
                if (format.containsKey(MediaFormat.KEY_ROTATION)) {
                    int angle = format.getInteger(MediaFormat.KEY_ROTATION);
                    if (angle == 90 || angle == 180 || angle == 270) muxer.setOrientationHint(angle);
                }
            } else if (mime != null && mime.startsWith("audio/")) {
                if (audio || !MediaFormat.MIMETYPE_AUDIO_AAC.equals(mime)) {
                    throw new IOException("Selecciona un MP4 con una pista AAC o sin audio.");
                }
                audio = true;
            } else continue;
            if (format.containsKey(MediaFormat.KEY_DURATION)) {
                duration = Math.max(duration, format.getLong(MediaFormat.KEY_DURATION));
            }
            destinations[i] = muxer.addTrack(format);
            extractor.selectTrack(i);
        }
        if (video < 0) throw new IOException("El archivo carece de vídeo H.264.");

        muxer.start();
        MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
        ByteBuffer buffer = ByteBuffer.allocateDirect(256 * 1024);
        int previousProgress = -1;
        boolean wroteVideo = false;
        while (extractor.getSampleTrackIndex() >= 0) {
            checkCancelled();
            int track = extractor.getSampleTrackIndex();
            long size = extractor.getSampleSize();
            if (size < 0 || size > 64L * 1024 * 1024) throw new IOException("Fotograma de tamaño incompatible.");
            if (size > buffer.capacity()) buffer = ByteBuffer.allocateDirect((int) size);
            buffer.clear();
            int read = extractor.readSampleData(buffer, 0);
            if (read != size) throw new IOException("No se pudo leer un fotograma.");
            int flags = extractor.getSampleFlags();
            if ((flags & (MediaExtractor.SAMPLE_FLAG_ENCRYPTED | MediaExtractor.SAMPLE_FLAG_PARTIAL_FRAME)) != 0) {
                throw new IOException("El vídeo contiene fotogramas protegidos o incompletos.");
            }
            if (track == video) wroteVideo = true;
            long time = extractor.getSampleTime();
            info.set(0, read, time, (flags & MediaExtractor.SAMPLE_FLAG_SYNC) != 0
                ? MediaCodec.BUFFER_FLAG_KEY_FRAME : 0);
            muxer.writeSampleData(destinations[track], buffer, info);
            int percent = duration > 0 ? (int) Math.min(90, Math.max(0, 90.0 * time / duration)) : -1;
            if (percent > previousProgress) {
                previousProgress = percent;
                progress.accept(percent);
            }
            extractor.advance();
        }
        if (!wroteVideo) throw new IOException("El archivo no contiene fotogramas de vídeo.");
        muxer.stop();
    }

    static void checkCancelled() throws IOException {
        if (Thread.currentThread().isInterrupted()) throw new IOException("Exportación cancelada.");
    }
}
