# Plan del proyecto — AcordTrainer

Creado por Walmer De la Rosa Guerrero.

## Alcance

| Fase | Estado | Contenido |
|---|---|---|
| 0. Modelo del instrumento | ✅ | Mapa de 31 botones (cerrando/abriendo) transcrito del método de referencia; solo Cinco Letras (dic. 2026); 12 bajos; digitación automática; las canciones de otras afinaciones se transportan (`adapt.js`). |
| 1. Teoría | ✅ base | 14 lecciones, explorador de escalas/acordes/intervalos, teclado con sonido, progreso local. |
| 2. Micrófono | ✅ base | Práctica guiada con detección de notas y afinador. |
| 3. Video | ✅ base | Extracción de melodía, botón + fuelle, sincronía, velocidad, bucle A–B, CSV. |
| Cámara | ❌ descartada | — |
| 4. Mano izquierda | ✅ base | Detección de bajo/acorde; el fuelle compartido corrige la digitación de la melodía. |
| 5. Canción | ✅ base | Tempo, cuantización, partitura + tablatura con reproducción, edición, MusicXML/MIDI/CSV, biblioteca local. |
| 6. Teclado de PC | ✅ | QWERTY como botonera, espacio = fuelle, bajos en la fila de números. |
| 7. Práctica con ritmo | ✅ base | Metrónomo de guacharaca, bajos de acompañamiento, medición adelantado/atrasado. |

## Decisiones de diseño

1. **Un solo acordeón: Cinco Letras.** Desde dic. 2026 la app no ofrece otras afinaciones. Como todas tienen la misma forma (hileras a una cuarta), una canción grabada con otro acordeón se transporta al Cinco Letras: se busca el desplazamiento con menos notas sin botón, menos cambios de octava, bajos que existan y melodía en el mismo fuelle que el bajo; si ya se puede tocar tal cual, no se transporta. La red sí se sigue entrenando con las 11 afinaciones, para reconocer esas grabaciones.
2. **Botones auxiliares por clase de nota.** El método de referencia usa el primer botón de cada hilera en cualquier octava (p. ej. el Si de Do mayor y el de la cromática de Do, una octava más arriba). La digitación los acepta así.
3. **Digitación = camino de menor costo (Viterbi).** Se penaliza cambiar el fuelle (más que cambiar de hilera, como hace el método de referencia), saltar botones y usar auxiliares. Coincide con el método de referencia en Do mayor y en las escalas por hilera, pero en la cromática de Do solo en 7 de 13 notas (elige menos cambios de fuelle). Es una sugerencia, no una regla.
4. **Comparación por clase de nota.** Muchos acordeones tienen una lengüeta una octava abajo; el detector "oye" esa octava, y eso es físicamente correcto. La app compara la clase de nota (Do, Re…) y la lleva a la octava disponible en el teclado.
5. **Fuelle único.** Los bajos también son bisonoros: si el bajo que suena solo existe abriendo (o cerrando), la melodía tiene que ir en la misma dirección. El análisis usa esa pista al digitar.
6. **Tablatura propia.** Tres líneas (una por hilera) con el número de botón, carril de fuelle y carril de bajos. En MusicXML va como letra bajo las notas, para que la lean los programas de partituras.
7. **Teclado del PC.** Se usa la posición física de la tecla (funciona con distribución latinoamericana, de España o de EE. UU.). Las filas QWERTY son las hileras; la mano izquierda maneja el fuelle con el espacio.
8. **Todo en el dispositivo.** Sin servidor: privacidad (importante si hay menores usando el micrófono) y hosting gratis en GitHub Pages.

## Motor de pitch: estado y cómo afinarlo

Dos detectores con la misma interfaz (`detect(frame) → { freq, clarity, rms }`):

- **YIN**: excelente con el acordeón solo. Falla con acompañamiento.
- **Saliencia armónica**: busca la fundamental que explica más armónicos, prefiere la voz aguda (melodía) y corrige la octava cuando el **trémolo** anula la fundamental por batido (se revisan los armónicos impares de la octava de abajo).

Resultados con señales sintéticas (`node tools/eval-pitch.mjs`), % de cuadros con la nota exacta:

| Escenario | YIN | Saliencia |
|---|---|---|
| Acordeón solo, trémolo | 99.7 | 99.1 |
| + bajos de la mano izquierda | 72.7 | 99.1 |
| + caja y guacharaca | 96.9 | 99.2 |
| Conjunto + ruido 15 dB | 57.7 | 99.2 |
| Conjunto + ruido 5 dB | 7.1 | 99.2 |

Mano izquierda (eventos con tipo y nota correctos, progresión I–IV–V–I): **85 %** con bajos solos o con conjunto a 15 dB; **79 %** a 5 dB. La caja agrega ataques de más en la banda grave.

Tempo: acierta entre 80 y 165 pulsos/min en pruebas sintéticas; puede confundir 3:2 a tempos extremos (≈180). El panel de canción tiene botones ×2, ÷2, ×1,5 y ÷1,5 para corregirlo.

**Limitación importante:** las señales sintéticas no reemplazan grabaciones reales. Pasos para afinarlo de verdad:

1. **Corpus etiquetado.** 20–30 fragmentos reales (videos de referencia, grabaciones propias) con las notas anotadas a mano (CSV: inicio, fin, nota). La app ya exporta CSV: se corrige el CSV y queda como referencia.
2. **Evaluación con audio real.** Extender `eval-pitch.mjs` para leer WAV + CSV y reportar F1 por nota y errores de octava.
3. **Ajuste de parámetros** (`oddRatio`, `melodyBias`, `harmonicDecay`, `minClarity`, `minNoteSec`) con barrido automático sobre ese corpus.
4. **Voz cantada.** En vallenato la voz suele ir más alta que el acordeón. Cuando haya canto, el sesgo hacia la voz aguda la puede confundir con la melodía. *Abordado con el modelo neuronal (ver abajo), entrenado con voces reales separadas con Demucs.*
5. **Notas simultáneas.** Hoy se extrae una sola línea melódica. Las terceras y sextas paralelas (muy típicas) requieren un detector polifónico.

## Sonido

La app suena **solo con grabaciones del acordeón real**; el sintetizador se eliminó. La página *Grabar mi acordeón* graba cada botón (31 pitos y 12 bajos, cerrando y abriendo), comprueba la nota (y su octava real, o la calidad del acorde), recorta, iguala el nivel y busca un bucle de sostenido con fundido. El paquete (WAV 32 kHz + `manifest.json`) del acordeón del autor está en `samples/cinco-letras/` y se usa para entrenar; la página suena con `samples/cinco-letras-afinado/` y, con *Sonido: Mis grabaciones*, con las tomas del usuario. Un botón sin grabar suena con la grabación más cercana; si un tipo (pitos, bajos o acordes) no tiene ninguna, no suena y la app avisa.

Las grabaciones caseras se pulen con `tools/pulir-muestras.py` (paso alto contra el retumbo, reducción de ruido entre armónicos, sostenido aplanado, bucle que respeta el latido del trémolo con fundido de 80 ms). La grabadora hace lo mismo al grabar, salvo la reducción de ruido, y rechaza las tomas donde el retumbo tapa la nota. Paquete completo (dic. 2026): los 86 sonidos, pulidos. Las 5 tomas que el retumbo tapaba se regrabaron con el portátil lejos del fuelle. La guacharaca y la caja del metrónomo siguen generadas por código.

## Modelo neuronal (AcordNet)

- **Datos:** mezclas sintéticas generadas al vuelo con las muestras reales (melodía que respeta el fuelle, terceras y sextas, bajo–acorde en la misma dirección, caja y guacharaca, voces reales separadas con Demucs, sala y ruido), transpuestas a las 11 afinaciones. Etiquetas exactas por cuadro.
- **Modelo:** CNN pequeña con apilado armónico (idea tipo Basic Pitch) y convoluciones dilatadas en el tiempo; ~67 mil parámetros con ancho 16, ~7 millones de operaciones por cuadro. Predice notas de la mano derecha (sonando y ataque, polifónico) y la mano izquierda (bajo / acorde mayor / menor × 12, y golpes).
- **Navegador:** onnxruntime-web desde jsDelivr; los rasgos y la decodificación en JS son idénticos a Python (`tools/test-neural.mjs` lo comprueba: diferencias < 2·10⁻⁶).
- **Estado:** canalización completa y probada con un paquete sintético en CPU. Falta: grabar el acordeón, separar voces de 20–50 videos, entrenar en la RTX 4050 y medir con 5–10 fragmentos reales corregidos.
- **Siguiente:** usar las terceras y sextas que ya detecta el modelo (hoy la app se queda con la voz aguda) y predecir el fuelle directamente.

## Práctica (dic. 2026)

- Bucle continuo: al terminar una vuelta empieza la siguiente sin presionar nada; con teclado arranca sola. Racha, vueltas, vueltas limpias seguidas y metas (3/5/10 vueltas limpias o racha de 25/50/100); la mejor racha se guarda por ejercicio.
- Periodo de gracia del fuelle (0–400 ms, 150 por defecto): al mover el fuelle con un botón presionado, la nota nueva espera la gracia; si el botón se suelta antes, no suena ni cuenta. Se aplica en todo el instrumento (`controller.js`).
- Vista automática: la botonera muestra la cara (cerrando/abriendo) de la nota que sigue y avisa cuándo mover el fuelle.
- Teclado del PC girado 90°: a la derecha, Q arriba (Q = botón 1 de afuera, W = botón 2); a la izquierda, P arriba (P = botón 1, O = botón 2). La vista del acordeón no se voltea; solo cambian las letras. Opción aparte para que la fila Q sea la hilera de adentro.
- Calentamientos del curso básico: ejercicios 1 (traslados verticales), 2 (traslados entre hileras), 3/9 (escala con repeticiones) y 7 (agilidad), con el dedo de cada nota (`js/warmups.js`). Faltan por pasar los ejercicios 4, 5, 6, 8 y 10 (intervalos y posiciones) con su digitación.

## Reconocimiento de canciones: limpieza y relleno (dic. 2026)

`js/pitch/refine.js`, después de `foldToInstrument(cleanNotes(...))` y solo con los detectores clásicos:

- **¿Suena a acordeón?** Regresión logística sobre 5 rasgos por nota: desviación del tono en cents (vibrato), distancia bajo MIDI 72, claridad, fracción de cuadros en el tono y log-duración. Pesos ajustados con el banco sintético. Umbral por fuerza: suave 0,28, normal 0,4, fuerte 0,55.
- **Ruido que queda tras el filtro**:
  - unión de pedazos;
  - absorción de saltos a armónicos: una nota a +7 o +4 semitonos, o la misma nota, justo después de otra que sigue sonando en el espectro;
  - filtro de escala cuando la canción se ajusta bien a una escala mayor.
- **Relleno**:
  - re-escucha del hueco con umbral bajo;
  - repetición por cromagrama: desfases con mayor autosimilitud, alineación por tramos de 3 s y aceptación si el parecido local supera la base de la canción. Cada nota copiada debe tener energía en el hueco;
  - rescate de notas filtradas que la repetición confirma.
- **Marcado**: las notas predichas se guardan con `pred` (`'repeticion'` o `'reescucha'`) y se ven en morado. Se pueden confirmar en el editor.

**Medición en el banco sintético.** 12 canciones por banco. La estructura es A B A B. El acordeón viene de las muestras reales; la voz es sintética, con vibrato, y canta en las secciones 2–3. Hay caja, guacharaca y mano izquierda. Precisión de nota: inicio ±80 ms y misma clase de nota.

| Banco | Sin refinar (P / R / F1) | Con limpieza y relleno (P / R / F1) | Notas de voz que se cuelan |
|---|---|---|---|
| semilla 7 | 0,26 / 0,37 / 0,30 | 0,37 / 0,33 / 0,34 | 193 → 59 |
| semilla 99 | 0,34 / 0,51 / 0,40 | 0,52 / 0,50 / 0,50 | 182 → 33 |

**Limitaciones:**
- Son números sintéticos, así que faltan pruebas con grabaciones reales.
- Solo 35–40 % de las notas predichas aciertan dentro de ±80 ms. Por eso se marcan y no se dan por buenas.
- La mayoría de lo que falta son notas que el detector nunca ve bajo la voz. Para eso la vía es la red neuronal entrenada con voz mezclada.

## Pendiente de validar con un acordeonero

- [x] Octava real de los botones auxiliares en Cinco Letras, medida con un acordeón real (dic. 2026): el auxiliar de adentro suena Fa♯5 / Mi5 (una octava arriba de lo que decía el mapa; corregido en `BASE`). Los de afuera y del medio coinciden.
- [x] Bajos y acordes de Cinco Letras: coinciden con el mapa y con la tabla de referencia del instrumento; los 12 acordes son mayores. *(El primer reporte de la grabadora marcaba bajos "distintos" por un error de medición: el micrófono no capta la fundamental y se tomaba un armónico. Corregido con suma de armónicos.)*
- [ ] Posible lengüeta una octava más grave en los pitos (acordeón de tres voces): confirmar con el fabricante o el afinador. La medición ya no la confunde con un error de octava.
- [ ] Digitaciones sugeridas frente a las del método de referencia, sobre todo la cromática.
- [ ] Unidad 6 (paseo, merengue, son, puya): compás, patrones de bajo, caja y guacharaca.

## Próximos pasos sugeridos

0. Validar el análisis de bajos con grabaciones reales (en especial la calidad mayor/menor de los acordes).

1. Probar con 3–5 videos reales de acordeoneros y revisar las notas detectadas.
2. Agregar los 10 ejercicios técnicos del método como ejercicios interactivos (traslados, posiciones principales, agilidad).
3. Numeración de dedos (el método indica dedo 1–4 por nota).
4. Modo "canción": importar el CSV corregido y practicarlo con el micrófono.
5. Hacer la web instalable (PWA) para usarla sin conexión.

## Consideraciones

- **Repertorio:** no incluir canciones comerciales completas sin licencia.
- **Menores:** si la app se usa en escuelas, pedir el consentimiento de padres o acudientes para el uso del micrófono, aunque el audio no salga del dispositivo.
- **Licencia:** falta elegirla (p. ej. MIT para el código; el contenido pedagógico podría ir con otra licencia).
