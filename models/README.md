# Modelo de extracción (AcordNet)

Aquí van los dos archivos que produce `python ml/exportar.py`:

- `acordnet.onnx`: la red (unos 100–300 KB).
- `acordnet.json`: configuración de los rasgos, banco de filtros, umbrales y resultados de validación.

Si existen, la página **Sacar de un video** ofrece el detector **Red neuronal (modelo entrenado)** y lo deja elegido. Si no, la app usa los detectores clásicos. El motor (onnxruntime-web) se descarga del CDN jsDelivr la primera vez (unos 15 MB) y queda en caché.

Cómo entrenarlo: ver [`ml/README.md`](../ml/README.md).
