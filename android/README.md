# Editor de vídeo para Android

La versión 0.2.3 requiere Android 10 o posterior. Empaqueta el editor HTML, sus scripts y sus fuentes locales. Se puede abrir y trabajar sin conexión.

## Compilación

Abre la carpeta `android` en Android Studio o ejecuta `gradle -p android :app:assembleDebug` desde la raíz del repositorio. Se necesita Gradle 8.11.1, JDK 17 o posterior y Android SDK 35. El APK de prueba queda en `android/app/build/outputs/apk/debug/app-debug.apk`.

En Linux también puedes ejecutar `bash android/build-apk.sh` con Bash, JDK 17 o posterior, `zip` y Android SDK 35 con Build Tools 35.0.0. Esta opción construye y firma el APK de prueba con las herramientas del SDK.

## Edición táctil

Desliza sobre la línea de tiempo para recorrerla. Pellizca para hacer zoom y mantén pulsado un clip para activar la edición. Usa la barra de posición para saltar a cualquier punto y el botón **Editar clips** para volver a arrastrar, recortar y ajustar los controles de los clips.

Selecciona un clip con audio y pulsa **Efectos de audio** en la línea de tiempo. Puedes configurar los fundidos de entrada y salida directamente. Para cruzar dos clips contiguos, elige el anterior o el siguiente de la misma pista.

## Archivos y exportaciones

Desde la galería, usa **Compartir → Editor de vídeo** y pulsa **Importar vídeo compartido**. Para reabrir un proyecto, puedes recuperar el autoguardado y usar **Vincular archivos**. Se comparan el nombre y el tamaño. Cuando hay varias coincidencias en una selección manual, el editor te pide elegir.

Al guardar una exportación, puedes compartirla desde el aviso o la notificación de Android. Los archivos se guardan en **Descargas → Editor de vídeo**.

### MP4 experimental

Si WebCodecs ofrece codificación H.264, **Exportar → MP4 experimental** renderiza la línea de tiempo fotograma a fotograma en modo calidad. El servicio nativo escribe el MP4. El modo incluye pistas mono o estéreo, volumen, ganancia y fundidos si el WebView ofrece AAC-LC. Si el audio requiere cambios de velocidad, normalización o reducción de ruido, o excede la memoria disponible para este modo, puedes confirmar el MP4 sin sonido o utilizar la exportación habitual.

**Mantener la pantalla encendida** evita el apagado automático mientras se exporta y el editor está al frente. Android puede suspender el WebView al bloquear la pantalla manualmente o cambiar de aplicación.

En MP4 o MOV clásicos con una sola pista AAC, el editor intenta leer solo el audio cuando el medio pesa al menos 16 MiB o cuando el archivo completo excede la memoria disponible. La ruta se usa en la forma de onda, el análisis y el MP4 experimental. Si no hay extracción compatible, se utiliza el archivo completo cuando cabe en el presupuesto de memoria.

El MP4 experimental conserva en Int16 los tramos usados, agrupando los superpuestos de un mismo archivo, cuando la conversión cabe en el presupuesto. Si la pista completa supera el presupuesto, se decodifican solo los intervalos usados en MP4 o MOV clásicos con una pista AAC y una temporización compatible. Los intervalos se siguen ajustando al presupuesto de memoria. El WebView mantiene la política de prioridad predeterminada de Android durante la edición y la exportación.

### Prueba con un vídeo original

1. Abre el editor y pulsa **Prueba en segundo plano**.
2. Permite las notificaciones y selecciona un MP4 local con vídeo H.264 o HEVC y una pista AAC o sin audio.
3. Bloquea la pantalla mientras se procesa el vídeo. Usa un archivo grande para que el servicio siga activo al bloquear.
4. Busca el MP4 generado en **Descargas → Editor de vídeo** y comprueba que se puede reproducir y que se puede saltar a otro punto del vídeo.

Esta prueba vuelve a empaquetar las pistas del MP4 original en segundo plano. Si hay varias pistas AAC, puedes elegir cuál conservar. El MP4 habitual, WebM y MP3 todavía requieren mantener visible la aplicación.

## Firma de publicación

Para que Gradle firme `assembleRelease` con tu clave, define `ANDROID_RELEASE_KEYSTORE`, `ANDROID_RELEASE_STORE_PASSWORD`, `ANDROID_RELEASE_KEY_ALIAS` y `ANDROID_RELEASE_KEY_PASSWORD`. La compilación de publicación usa R8. Para instalar una compilación de prueba en paralelo, pasa `ANDROID_APP_ID=es.jugomrus.editorvideo.prueba` a `build-apk.sh`.

## Pruebas

Ejecuta `node tools/test-android.cjs` con Playwright y Chromium disponibles. Se puede indicar el ejecutable con `CHROMIUM_PATH` y la ruta del módulo con `PLAYWRIGHT_PATH`. FFmpeg y ffprobe se utilizan para comprobar la salida H.264. En Linux se necesita una compilación de Chromium con codificación H.264. Las pruebas web simulan el puente de Android. La instalación y la exportación con la pantalla bloqueada requieren un dispositivo Android.
