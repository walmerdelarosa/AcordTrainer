# Muestras del acordeón

Aquí va el sonido real del instrumento, una muestra por botón y dirección del fuelle.

1. En la app, abre **Botonera → Grabar mi acordeón** y graba los 86 sonidos (31 pitos y 12 bajos, cerrando y abriendo).
2. Descarga el paquete (`muestras-cinco-letras.zip`) y descomprímelo dentro de `samples/cinco-letras/`, reemplazando `manifest.json`.
3. Sube los cambios. Desde ese momento la app publicada suena con el acordeón grabado en cualquier dispositivo.

Cada WAV es mono, 16 bits, 32 kHz, con ataque y un tramo de sostenido en bucle (`loopStart`/`loopEnd` en segundos, en `manifest.json`). El manifiesto también guarda la altura medida de cada botón, que sirve para corregir el mapa de octavas de `js/instrument.js`.

Las otras afinaciones usan estas mismas muestras transpuestas.
