# Muestras del acordeón

Aquí va el sonido real del instrumento, una muestra por botón y dirección del fuelle.

1. En la app, abre **Botonera → Grabar mi acordeón** y graba los 86 sonidos (31 pitos y 12 bajos, cerrando y abriendo).
2. Descarga el paquete (`muestras-cinco-letras.zip`) y púlelo hacia esta carpeta:
   ```bash
   python tools/pulir-muestras.py muestras-cinco-letras.zip samples/cinco-letras
   ```
   Quita el retumbo grave, reduce el ruido entre armónicos, empareja el volumen del sostenido y rehace el bucle. Las tomas inservibles quedan en `excluded` del manifiesto y la grabadora las muestra como **Para regrabar**. Si la carpeta ya tiene un paquete, lo **combina**: puedes regrabar solo algunas notas.
3. Sube los cambios. Desde ese momento la app publicada suena con el acordeón grabado en cualquier dispositivo. En el navegador donde grabaste, el paquete publicado tiene prioridad sobre las grabaciones crudas más viejas.

Consejos para grabar con el micrófono del portátil: ponlo sobre una mesa firme, a un metro del fuelle (no sobre las piernas ni pegado al instrumento); presión de fuelle moderada y constante; usa el botón de aire entre notas para no quedarte sin fuelle.

Cada WAV es mono, 16 bits, 32 kHz, con ataque y un tramo de sostenido en bucle (`loopStart`/`loopEnd` en segundos, en `manifest.json`). El manifiesto también guarda la altura medida de cada botón, que sirve para corregir el mapa de octavas de `js/instrument.js`.

Este paquete ya no suena en la página (desde dic. 2026 suena el acordeón afinado); se usa para entrenar el modelo.

## Acordeón afinado (`cinco-letras-afinado/`)

Segundo paquete, el sonido por defecto de la página: un Cinco Letras afinado (La 440, con trémolo ancho de vallenato), sacado de una grabación tocada botón por botón, con permiso de quien toca, mediante `ml/muestras_de_grabacion.py` y `tools/pulir-muestras.py`. Tiene 75 de los 86 sonidos; los que faltan (las notas más agudas, Do7 y el acorde de La♭) suenan con la muestra más cercana, transpuesta.

En la grabación la persona habla entre nota y nota, y algunas tomas quedaron con la voz encima. Se limpiaron con `tools/quitar-voz.py`: el acordeón es estable y la voz no, así que se recorta lo que sube sobre el nivel habitual de cada frecuencia y se atenúa lo que cae entre los armónicos, sin mover el bucle. Para sacar un paquete nuevo de una grabación con habla:

```
python ml/muestras_de_grabacion.py grabacion.flac --modelo ml/runs/<fecha>/mejor.pt --salida ml/datos/paquete-crudo
python tools/pulir-muestras.py ml/datos/paquete-crudo samples/<carpeta-nueva> --quitar-voz
```
