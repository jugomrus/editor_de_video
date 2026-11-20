package es.jugomrus.editorvideo;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.ContentValues;
import android.net.Uri;
import android.os.Environment;
import android.provider.MediaStore;

import java.io.IOException;

final class Downloads {
    private Downloads() {}

    static Uri create(ContentResolver resolver, String name, String mime) throws IOException {
        ContentValues values = new ContentValues();
        values.put(MediaStore.Downloads.DISPLAY_NAME, name);
        values.put(MediaStore.Downloads.MIME_TYPE, mime);
        values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Editor de vídeo");
        values.put(MediaStore.Downloads.IS_PENDING, 1);
        Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (uri == null) throw new IOException("Android no pudo crear el archivo de salida.");
        return uri;
    }

    static void publish(ContentResolver resolver, Uri uri) throws IOException {
        ContentValues values = new ContentValues();
        values.put(MediaStore.Downloads.IS_PENDING, 0);
        if (resolver.update(uri, values, null, null) != 1) {
            throw new IOException("Android no pudo guardar el archivo de salida.");
        }
    }

    static Intent share(Uri uri, String mime) {
        Intent send = new Intent(Intent.ACTION_SEND).setType(mime)
            .putExtra(Intent.EXTRA_STREAM, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        send.setClipData(ClipData.newRawUri("Exportación", uri));
        return Intent.createChooser(send, "Compartir exportación");
    }

    static void discard(ContentResolver resolver, Uri uri) {
        try {
            if (uri != null) resolver.delete(uri, null, null);
        } catch (RuntimeException ignored) {
            // Android puede haber retirado el almacenamiento de destino.
        }
    }
}
