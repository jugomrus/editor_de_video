# Editor de vídeo para Android

La versión 0.1.1 requiere Android 10 o posterior. Empaqueta el editor HTML, sus scripts y sus fuentes locales. Se puede abrir y trabajar sin conexión.

## Compilación

Abre la carpeta `android` en Android Studio o ejecuta `gradle -p android :app:assembleDebug` desde la raíz del repositorio. Se necesita Gradle 8.11.1, JDK 17 o posterior y Android SDK 35. El APK de prueba queda en `android/app/build/outputs/apk/debug/app-debug.apk`.

En Linux también puedes ejecutar `bash android/build-apk.sh` con Bash, JDK 17 o posterior, `zip` y Android SDK 35 con Build Tools 35.0.0. Esta opción construye y firma el APK de prueba con las herramientas del SDK.

## Edición táctil

Desliza sobre la línea de tiempo para recorrerla. Usa la barra de posición para saltar a cualquier punto y el botón **Editar clips** para volver a arrastrar, recortar y ajustar los controles de los clips.

Selecciona un clip con audio y pulsa **Efectos de audio** en la línea de tiempo. Puedes configurar los fundidos de entrada y salida directamente. Para cruzar dos clips contiguos, elige el anterior o el siguiente de la misma pista.

## Prueba con la pantalla bloqueada

1. Abre el editor y pulsa **Prueba en segundo plano**.
2. Permite las notificaciones y selecciona un MP4 local con vídeo H.264 y una pista AAC o sin audio.
3. Bloquea la pantalla mientras se procesa el vídeo. Usa un archivo grande para que el servicio siga activo al bloquear.
4. Busca el MP4 generado en **Descargas → Editor de vídeo** y comprueba que se puede reproducir y que se puede saltar a otro punto del vídeo.

Esta prueba vuelve a empaquetar las pistas del MP4 original en segundo plano. El botón **Exportar** del editor todavía utiliza el exportador HTML y requiere mantener visible la aplicación. La exportación nativa del montaje multipista queda pendiente.
