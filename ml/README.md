# Entrenar el modelo de extracción (AcordNet)

Guía para entrenar en tu PC (RTX 4050, 6 GB) el modelo que usa **Sacar de un video**. El modelo corre después en el navegador, sin servidor.

**Idea:** no hace falta transcribir canciones a mano para entrenar. Con las muestras reales de tu acordeón, el generador arma miles de mezclas tipo vallenato (melodía, bajos, caja, guacharaca y **voces reales** sacadas de tus videos), con las notas exactas como etiqueta. El modelo aprende a encontrar el acordeón debajo del canto. Las canciones reales corregidas a mano solo se usan para **medir**.

## Requisitos previos

- Python 3.10 o más reciente.
- [ffmpeg](https://ffmpeg.org/) en el PATH (Windows: `winget install Gyan.FFmpeg`; Ubuntu: `sudo apt install ffmpeg`).
- Driver de NVIDIA actualizado.
- PyTorch con CUDA: usa el selector de <https://pytorch.org/get-started/locally/> (tu sistema, *Pip*, la versión de CUDA más reciente que aparezca) y copia el comando que te da.
- El resto: `pip install -r ml/requirements.txt`.
- Las **muestras de tu acordeón** grabadas en la app (Botonera → Grabar mi acordeón) y descomprimidas en `samples/cinco-letras/`.

Todos los comandos se corren desde la carpeta raíz del repositorio. Comprueba la GPU con:

```bash
python -c "import torch; print(torch.cuda.is_available(), torch.cuda.get_device_name(0))"
```

## Pasos

1. **Prueba la canalización (opcional, 5 minutos).** Antes de tener las grabaciones, crea un paquete falso y corre un entrenamiento corto. El modelo que sale no sirve; solo confirma que todo está instalado.
   ```bash
   python ml/paquete_prueba.py ml/datos/paquete-prueba
   python ml/entrenar.py --paquete ml/datos/paquete-prueba --pasos 300 --validar-cada 150
   ```

2. **Saca las voces de tus videos.** Pon en una carpeta (fuera del repositorio) videos o audios de vallenato con canto: entre más variados (cantantes, conjuntos, calidad de grabación), mejor; 20–50 canciones es un buen comienzo.
   ```bash
   python ml/separar_voces.py "C:\ruta\a\mis-videos"
   ```
   Escribe `ml/datos/voces/` y `ml/datos/percusion/`. Escucha algunas pistas: si una trae mucho acordeón, bórrala.

3. **Escucha lo que va a aprender (opcional).**
   ```bash
   python ml/sintetizar.py --paquete samples/cinco-letras --voces ml/datos/voces --percusion ml/datos/percusion -n 5
   ```
   Deja WAV y CSV de ejemplo en `ml/datos/ejemplos/`.

4. **Prepara la validación real (recomendado).** Saca 5–10 fragmentos en la app (el CSV trae la altura y el tiempo de la grabación aunque la canción se haya transportado), corrige las notas en el editor y descarga el CSV. Guarda cada audio o video con su CSV del mismo nombre en `ml/datos/reales/` (por ejemplo `la-gota-fria.mp4` + `la-gota-fria.csv`). Con esto el entrenamiento elige el mejor modelo según música real y no solo sintética.

   **Con correcciones hechas en Finale (u otro editor de partituras).** Cada fragmento va en su carpeta, `ml/datos/reales/<cancion>/`, con `audio.*`, `pulsos.json` (los pulsos medidos en la grabación, que vienen con el borrador) y la partitura corregida como `corregido.musicxml` (también `.xml` o `.mxl`). Luego:
   ```powershell
   $env:PYTHONUTF8=1
   python ml/importar_correccion.py ml/datos/reales
   ```
   Escribe `real.csv` en cada carpeta y, si está `borrador.csv` (lo que sacó la app), compara el borrador con la corrección (F1, precisión y exhaustividad de notas y bajos). Los compases se pasan a segundos con `pulsos.json`, así que el corrector puede cambiar el tempo o el compás (2/4 ↔ 6/8), pero no agregar ni borrar compases; si escribe con el pulso a la mitad o al doble, se detecta solo. `evaluar.py --reales` y `entrenar.py --reales` leen estas carpetas igual que los pares sueltos.

   Si esas correcciones son tu **banco de prueba**, no las pases a `entrenar.py --reales`: el entrenamiento elegiría el modelo con ellas y la medida dejaría de ser independiente. Úsalas solo con `evaluar.py`.

5. **Entrena.**
   ```bash
   python ml/entrenar.py --paquete samples/cinco-letras --voces ml/datos/voces --percusion ml/datos/percusion --reales ml/datos/reales
   ```
   Guarda en `ml/runs/<fecha>/` el mejor modelo (`mejor.pt`), el último (`ultimo.pt`) y `registro.csv` con la pérdida y el F1 cada 1 000 pasos. Por defecto son 40 000 pasos; puedes cortarlo con Ctrl+C y usar `mejor.pt`, o seguir otro día con `--continuar ml/runs/<fecha>/ultimo.pt`.

   **Si ya tienes un modelo entrenado, sigue desde él** en lugar de empezar de cero: aprende las mezclas nuevas en menos pasos.
   ```powershell
   $env:PYTHONUTF8=1
   python ml/entrenar.py --paquete samples/cinco-letras --voces ml/datos/voces --percusion ml/datos/percusion --continuar ml\runs\<fecha>\mejor.pt --lr 1e-3 --pasos 20000
   ```
   Siguiendo desde un modelo, la validación difícil deja de subir hacia los 15 000–20 000 pasos (corrida del 14 dic.: 0,55 → 0,61), así que 20 000 bastan (unas 2 h en la RTX 4050). Cada 1 000 pasos verás dos validaciones: la normal y la **difícil** (voz fuerte y una guitarra o un bajo eléctrico en todas las mezclas), con su exhaustividad. La difícil es la que se parece a las canciones donde la red pierde notas. El mejor modelo se elige con las dos. Al final busca tres juegos de umbrales (sensibilidad baja, normal y alta) y los guarda en `mejor.pt`; `exportar.py` los pasa a la app.

6. **Mide con canciones reales.**
   ```bash
   python ml/evaluar.py ml/runs/<fecha>/mejor.pt --reales ml/datos/reales
   python ml/evaluar.py ml/runs/<fecha>/mejor.pt --audio una-cancion.mp4   # transcribe a CSV
   ```

7. **Exporta y publica.**
   ```bash
   python ml/exportar.py ml/runs/<fecha>/mejor.pt
   ```
   Crea `models/acordnet.onnx` y `models/acordnet.json` y comprueba que ONNX da lo mismo que PyTorch. Súbelos al repositorio: la página **Sacar de un video** mostrará **Red neuronal (modelo entrenado)**.

8. **Verifica la paridad con el navegador (si cambiaste código).**
   ```bash
   python ml/paridad.py models una-cancion.wav ml/datos/paridad
   node tools/test-neural.mjs ml/datos/paridad
   ```

## Afinación de la grabación

Muchas grabaciones viejas no están en La 440: la cinta corría un poco más rápido o más lento y todo suena corrido unos cents. La app mide esa desviación y remuestrea el audio antes de buscar las notas (`js/pitch/tuning.js`); `evaluar.py` y la validación real hacen lo mismo con `ml/afinacion.py`, que es una copia exacta. Para ver cuánto se corre una canción:

```bash
python ml/afinacion.py "C:\ruta\cancion.mp4"
```

El acordeón vallenato de tres voces tiene trémolo (una lengüeta afinada y otras dos unos 15–20 cents por debajo y por encima): la estimación busca el centro de ese grupo.

**Con la red: el espectro mide y la red decide, en cada mano, si corregir.** La red no sirve para medir los cents: entrenada para tolerar desafinación, su confianza forma una meseta de 30–50 cents de ancho y, con el trémolo extra cargado hacia arriba de los aumentos v3, aprendió a preferir el audio subido unos 20 cents. Pero sí sirve para decidir si corregir le ayuda: la app compara su confianza sin corregir y corrigiendo, sobre tres tramos de 8 s, para la melodía y para los bajos por separado, porque en acordeones viejos la caja de los bajos puede estar afinada distinto. Si solo conviene en una mano, analiza dos veces. Para verlo desde Python:

```bash
python ml/afinacion.py "C:\ruta\cancion.mp4" --modelo ml\runs\<fecha>\mejor.pt
```

## Muestras de otro acordeón (grabación tocada botón por botón)

Si tienes una grabación larga donde alguien toca los botones uno por uno (con su permiso), `ml/muestras_de_grabacion.py` busca con la red la mejor toma de cada uno de los 86 sonidos: la más larga, sin otra nota encima y que pase los mismos controles de `tools/pulir-muestras.py`. Luego se pule igual que las grabaciones propias:

```powershell
python ml/muestras_de_grabacion.py "C:\ruta\grabacion.flac" --modelo ml\runs\<fecha>\mejor.pt --salida ml\datos\paquete-crudo --desde 2:55 --hasta 15:53 --sensibilidad alta --min 0.35
python tools/pulir-muestras.py ml\datos\paquete-crudo samples\cinco-letras-afinado
```

`--desde`/`--hasta` dejan por fuera las partes que no son botón por botón (una canción de entrada, por ejemplo). Las notas que no tengan toma limpia quedan sin muestra y la app usa la más cercana, transpuesta. La separación bajo/acorde la decide la red: revísala a oído en la Botonera.

**Para entrenar con varios acordeones**, pásalos separados por coma; cada mezcla usa uno al azar:

```powershell
python ml/entrenar.py --paquete samples/cinco-letras,samples/cinco-letras-afinado --voces ml/datos/voces --percusion ml/datos/percusion --continuar ml\runs\<fecha>\mejor.pt --lr 1e-3 --pasos 20000
```

Con un solo acordeón la red aprende su timbre: la red del 14 dic. da F1 de bajos 0,95 con mezclas del acordeón propio y 0,59 con las del acordeón afinado (la melodía generaliza mejor: 0,88 → 0,81).

## Opciones útiles de `entrenar.py`

| Opción | Por defecto | Para qué |
|---|---|---|
| `--ancho` | 16 | Tamaño de la red. 24 aprende más pero es ~2× más lento en el navegador. |
| `--lote` | 16 | Ejemplos por paso. Con 6 GB de VRAM, 16–32 caben de sobra. |
| `--trabajadores` | núcleos − 1 | Procesos que generan mezclas. Si la GPU está ociosa (`nvidia-smi` muestra bajo uso), el cuello de botella es la CPU: súbelo. |
| `--seg` | 6 | Duración de cada mezcla en segundos. |
| `--pasos` | 40000 | Duración del entrenamiento. |
| `--continuar` | — | Sigue desde un `.pt` (toma su ancho). Úsalo con `--lr 1e-3`. |
| `--distractores` | — | Carpeta con pistas **sin acordeón** (guitarra, bajo eléctrico, piano…) que el modelo debe ignorar. No uses el stem "bass" de Demucs: en vallenato suele traer los bajos del acordeón. |
| `--paciencia` | 0 | Para antes si la validación no mejora en tantas validaciones seguidas (0 = nunca). |

### Qué trae cada mezcla (versión 4 de los aumentos)

- **Desafinación leve:** toda la mezcla corrida unos cents (normalmente menos de ±30, a veces hasta ±40) y cada nota ±4 cents. Es lo que queda después de que la app corrige la afinación; más allá de ±50 una nota se confunde con la del lado, así que no se usa.
- **Otros acordeones:** en 4 de cada 10 mezclas, una lengüeta de trémolo extra 8–25 cents por encima o por debajo (mitad y mitad) de cada nota de la melodía, y en todas una pequeña diferencia de afinación entre la caja de los bajos y la de la melodía. Las grabaciones reales lo mostraron (ver "Afinación de la grabación").
- **Voz:** en el 85 % de las mezclas, y en 4 de cada 10 de esas, fuerte (4–12 dB por encima del acordeón).
- **Instrumentos que estorban:** guitarra rasgueada y bajo eléctrico sintéticos que siguen la armonía del bajo del acordeón (cada uno en el 35 % de las mezclas).
- **Grabación:** sala, ecos de parlante, ecualización de celular, ruido, compresión tipo MP3 de baja calidad y saturación.

Para escuchar las mezclas difíciles: `python ml/sintetizar.py --paquete samples/cinco-letras --voces ml/datos/voces --dificil -n 5`.

Los rasgos (espectrograma) se calculan en la GPU, así los procesos de la CPU solo arman mezclas.

## Qué predice el modelo

Por cuadro de 11,6 ms: qué notas de la mano derecha suenan y cuáles atacan (puede haber dos a la vez: terceras y sextas), y en la mano izquierda el bajo o el acorde (mayor o menor) con su nota, y sus golpes. La app toma la voz más aguda como melodía, la lleva al teclado y digita botón y fuelle como antes.

El generador transpone tus muestras a las 11 afinaciones de la app, así un solo modelo sirve para todas.

## Solución de problemas

- **`torch.cuda.is_available()` da False:** instalaste PyTorch sin CUDA. Desinstálalo (`pip uninstall torch`) y usa el comando del selector de pytorch.org.
- **`ffmpeg` no se reconoce:** cierra y abre la terminal después de instalarlo, o agrega su carpeta `bin` al PATH.
- **Memoria de GPU insuficiente:** baja `--lote` o `--seg`.
- **En Windows se queda quieto al arrancar:** baja `--trabajadores` a 2–4.
- **F1 alto en validación sintética pero bajo en la real:** faltan voces o variedad; agrega más videos en el paso 2 y revisa que las muestras se hayan grabado bien (el reporte de la página Grabar).
- **La app no muestra "Red neuronal":** revisa que `models/acordnet.json` y `models/acordnet.onnx` estén publicados y recarga la página (el modo sin conexión puede servir la versión anterior una vez).

## Consideraciones

- Las pistas de voz salen de videos de terceros: úsalas solo para entrenar en tu equipo y **no las subas** (`ml/datos/` está en `.gitignore`). El modelo publicado no contiene audio.
- Las cifras de F1 sintéticas no equivalen a precisión en videos reales. Repórtalas por separado y mide siempre con el conjunto real del paso 4.
