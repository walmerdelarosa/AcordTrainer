# AcordTrainer

Creado por **Walmer De la Rosa Guerrero**.

Aplicación web para aprender **acordeón diatónico colombiano** (vallenato) desde cero, con el acordeón **Cinco Letras** (B♭–E♭–A♭). Funciona en el navegador, sin instalación y sin servidor: se publica tal cual en GitHub Pages.

## Qué hace

| Sección | Descripción |
|---|---|
| **Aprender** | 14 lecciones en 6 unidades para principiantes absolutos: partes del instrumento, hileras del Cinco Letras, cifrado, tonos y semitonos, escalas, grados, tríadas, I–IV–V y técnica. Con ejemplos sonoros y preguntas. |
| **Escalas y acordes** | Cualquier escala, acorde o ejercicio de intervalos en cualquier tónica, con la digitación sugerida. |
| **Botonera** | Los 31 botones y los 12 bajos con sonido. Se toca con el mouse, con el dedo o con el **teclado del PC**: fila Q = afuera, fila A = medio, fila Z = adentro, números = bajos y **barra espaciadora = fuelle** (mano izquierda). Si mantienes un botón y cambias el fuelle, cambia la nota, igual que en el instrumento. |
| **Sacar de un video** | Detecta la melodía **y la mano izquierda** (bajo y acorde), estima el tempo y arma una canción con **partitura + tablatura** sincronizada con el video. Si la grabación es de un acordeón de otra afinación, la canción se **transporta** al tono donde se puede tocar en el Cinco Letras (las notas sueltas que no existen se cambian de octava), respetando el fuelle de los bajos; un botón deja verla como suena en la grabación. Si hay un modelo entrenado publicado (`models/`), usa la **red neuronal**, que tolera el canto. |
| **Grabar mi acordeón** | Desde la Botonera: graba botón por botón (cerrando y abriendo); con **Sonido: Mis grabaciones** arriba, la app suena con estas grabaciones (lo que no se grabe suena con el acordeón afinado). Por defecto suena **Acordeón afinado**: un Cinco Letras afinado grabado botón por botón (`samples/cinco-letras-afinado/`, con trémolo de vallenato). **Referencia sintetizada** es un acordeón de 31 botones calculado en La 440 exacto, sin trémolo, para comparar a oído. Verifica cada nota, prepara el sostenido en bucle y exporta un paquete (para otro dispositivo o para entrenar el modelo). |
| **Canciones** | Partitura y tablatura con reproducción (velocidad, bucle por compases, guacharaca de metrónomo, bajos), edición nota por nota y descarga en **MusicXML**, **MIDI** o CSV. Se guardan en el navegador. Incluye de ejemplo la **marcación de paseo** (solo bajos, I–IV–V–I) para practicar la mano izquierda. |
| **Practicar** | Ejercicios, canciones y **calentamientos de destreza con digitación** (traslados por hilera y entre hileras, escala con repeticiones y agilidad, con el dedo de cada nota y una guía de cómo poner los dedos). Con el teclado del PC/pantalla o con el **acordeón real por micrófono**. Paso a paso o **con ritmo**. Se repite sin parar, con racha, vueltas limpias y **metas** para saber cuándo parar. En escritorio la botonera va grande a la derecha y cambia sola a la cara del fuelle de la nota que sigue. Fuelle en modo mantener o alternar, y **periodo de gracia** ajustable al mover el fuelle. |

### Tablatura

Debajo del pentagrama hay tres líneas, una por hilera (**af** afuera, **me** medio, **ad** adentro), con el número de botón (1 = arriba). El carril **fu** muestra el fuelle (rojo = cerrando, verde = abriendo) y el carril **bj** los bajos (**Sib** = bajo, *sib* = acorde, con el número de botón de bajo).

En MusicXML la tablatura va como letra bajo cada nota (`af2`, `me5`… y `C`/`A` para el fuelle), así se ve en MuseScore, Finale, Sibelius, Dorico o Guitar Pro.

La app cubre solo el **Cinco Letras**. Las canciones guardadas con versiones anteriores (otras afinaciones o compás 4/4) se adaptan solas al abrirlas.

## Cómo analizar videos

No hace falta subir nada a un servidor. En la pestaña **Video**, el botón *Elegir archivo* abre el selector del teléfono o del computador; el archivo se procesa **localmente en el navegador** y nunca sale del dispositivo.

- Sirven `.mp4`, `.mov`, `.webm`, `.m4a`, `.mp3`, `.wav` (lo que el navegador pueda reproducir).
- Desde el celular puedes grabar directamente con la cámara o elegir un video de la galería.
- Los enlaces de YouTube no se pueden analizar desde el navegador (la plataforma no da acceso al audio). Usa videos propios o descargados.
- Mejores resultados: acordeón al frente, poco eco y fragmentos cortos (30 s – 2 min).

### Verificar contra el video

Después de analizar, el video queda junto a un **espectrograma** (lo que suena, nota por nota) con las notas extraídas encima, y ambos se mueven con el video. Se puede:

- escuchar *solo el video*, *video + extracción* (la melodía extraída suena encima, con su volumen y opcionalmente los bajos) o *solo la extracción*;
- tocar una nota para editarla (el video salta a ella) o el fondo para saltar a ese momento; la rueda del ratón mueve el tiempo;
- ver en gris las notas que la limpieza descartó;
- fijarlo arriba mientras se baja por la partitura.

Una canción corregida así y descargada en CSV sirve como validación real para el entrenamiento (`ml/datos/reales/`, ver `ml/README.md`).

### Limpieza y relleno de la melodía

Con los detectores clásicos (no con la red neuronal, que ya se entrena para ignorar el canto) la melodía pasa por `js/pitch/refine.js`:

1. **Quitar lo que no suena a acordeón.** Cada nota recibe una probabilidad de ser acordeón con un clasificador logístico pequeño (vibrato en cents, registro, claridad, estabilidad del tono y duración). Se unen las notas partidas y los saltos a armónicos (quinta o tercera de una nota que sigue sonando en el espectro) y se descartan las dudosas y las que se salen de la escala de la canción. La casilla *Limpieza* (suave, normal, fuerte) mueve el umbral.
2. **Rellenar huecos (predicción).** Donde falta acordeón (normalmente tapado por la voz):
   - se vuelve a escuchar el hueco con más sensibilidad;
   - con el cromagrama (*chromagram*) del audio se buscan las repeticiones de la canción (estrofas y coros que vuelven) y se copia la misma parte de otra repetición, siempre que la nota tenga energía en el hueco;
   - las notas descartadas que la repetición confirma se recuperan.

Las notas predichas se ven en **morado con borde punteado** en la tablatura. Al tocar una, el editor permite *Confirmar*, cambiarla o borrarla. Es una propuesta: hay que comprobarla a oído.

## Ejecutar en local

Los módulos ES necesitan servirse por HTTP (no abrir `index.html` con doble clic):

```bash
python3 -m http.server 8000
# abrir http://localhost:8000
```

## Publicar en GitHub Pages

*Settings → Pages → Deploy from a branch → `main` / root*. No hay paso de compilación.

## Estructura

```
index.html, css/styles.css
js/
  theory.js        notas, deletreo, escalas, acordes, grados (sin DOM)
  instrument.js    mapa de botones del Cinco Letras, digitación (Viterbi)
  adapt.js         adaptación de canciones al Cinco Letras (transporte, octavas, fuelle)
  exercises.js     generadores de ejercicios
  lessons.js       currículo
  keyboard.js      teclado SVG
  audio.js         sonido: grabaciones del acordeón real y percusión del metrónomo
  refsound.js      acordeón de referencia sintetizado (La 440 exacto)
  sampler.js       reproductor de muestras con bucle y transposición
  recorder.js      página Grabar mi acordeón
  sampleproc.js    verificación, recorte y bucle de cada toma
  samplestore.js   grabaciones guardadas en el navegador (IndexedDB)
  zip.js           WAV y ZIP para exportar el paquete
  practice.js      práctica con micrófono
  video.js         análisis de videos
  verify.js        verificación contra el video (espectrograma, notas y audio sincronizados)
  surface.js       botonera + teclado del PC + fuelle
  pckeys.js        mapa QWERTY (latinoamericano, España, EE. UU.)
  rhythm.js        tempo, compás y cuantización
  song.js          modelo de canción y exportadores (MusicXML, MIDI, CSV)
  notation.js      partitura + tablatura en SVG
  player.js        reproductor con metrónomo de guacharaca y caja
  songview.js      panel de canción (reproducir, editar, exportar)
  library.js       Mis canciones (guardado local)
  pitch/           motor de detección de altura
    yin.js         YIN (una voz, muy preciso)
    salience.js    saliencia armónica espectral (tolera bajos, caja y guacharaca)
    bass.js        mano izquierda: bajo y acorde
    tracker.js     seguimiento de notas y análisis fuera de línea
    features.js    rasgos del modelo neuronal (iguales a ml/comun.py)
    neural.js      detector neuronal (onnxruntime-web) y decodificación
    refine.js      limpieza (¿suena a acordeón?) y relleno de huecos por predicción
sw.js, manifest    funciona sin conexión e instalable
samples/           muestras del acordeón real (paquete exportado por la app)
models/            modelo neuronal exportado (acordnet.onnx + acordnet.json)
ml/                entrenamiento del modelo en Python/PyTorch (ver ml/README.md)
tools/
  test-model.mjs   pruebas del modelo musical
  test-samples.mjs pruebas de la grabadora (detección, bucle, WAV, ZIP)
  test-neural.mjs  paridad del detector neuronal Python ↔ navegador
  eval-pitch.mjs   banco de pruebas del detector
  test-refine.mjs  pruebas de la limpieza y el relleno de la melodía
  eval-canciones.mjs  precisión de la melodía en canciones sintéticas (acordeón + voz + percusión)
  banco/hacer_banco.py  genera esas canciones con las muestras reales
docs/PLAN.md       plan, decisiones y pendientes
```

## Pruebas

```bash
node tools/test-model.mjs                    # botones, teoría, tempo, exportadores
node tools/test-adapt.mjs                    # adaptación de canciones al Cinco Letras
node tools/test-samples.mjs                  # grabadora: nota, octava, acordes, bucle, WAV, ZIP
node tools/eval-pitch.mjs --algo salience    # precisión del detector con señales sintéticas
node tools/eval-pitch.mjs --algo yin
node tools/test-refine.mjs                   # limpieza y relleno de la melodía

# Canciones sintéticas con voz y percusión (necesita numpy/scipy; ver ml/README.md)
python tools/banco/hacer_banco.py /tmp/banco -n 12 --semilla 99
node tools/eval-canciones.mjs /tmp/banco                 # con limpieza y relleno
node tools/eval-canciones.mjs /tmp/banco --sin-refinar   # sin ellos, para comparar
```

## Sonido real y modelo neuronal

1. **Sonido:** en *Botonera → Grabar mi acordeón* graba los 86 sonidos, descarga el paquete y descomprímelo en `samples/cinco-letras/` (ver `samples/README.md`); ese paquete se usa para entrenar el modelo. La página suena con `samples/cinco-letras-afinado/`.
2. **Extracción:** con esas muestras se entrena el modelo en tu GPU y se exporta a `models/` (ver [`ml/README.md`](ml/README.md)).

## Autor

Creado por **Walmer De la Rosa Guerrero**.
