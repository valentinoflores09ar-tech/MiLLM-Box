# MiLLM-Box (`v1.2.0`)

**Aplicación móvil ejecutora oficial de [MiLLM Studio](https://millm-studio-web.web.app)** para correr modelos de lenguaje locales en formato **GGUF** en Android (Android 8.0 a Android 16, `arm64-v8a`), conectada de forma nativa con **MiLLM Studio**, **Google Colab Live QR** y **Hugging Face Hub**.

> Especificación técnica maestra: [`docs/MILLM_BOX_SPEC.md`](docs/MILLM_BOX_SPEC.md) · Bitácora Obsidian & Handoff Colab: [`MILLM_BOX_v1.2.0_OBSIDIAN.md`](MILLM_BOX_v1.2.0_OBSIDIAN.md)

---

## Características (`v1.2.0` — Fases 1 a 4 auditadas y pulidas)

- **Motor nativo GGUF (`llama.rn` / `llama.cpp`)** — `use_mmap: true`, `use_mlock: false`, mutex de ciclo de vida con descarga obligatoria de RAM (`unload()` + `releaseMultimodal()`) antes de montar otro modelo, modo **`auto` (plantilla Jinja embebida del GGUF)** + plantilla exacta **`millm`** sincronizada 1:1 con `MiLLM-Studio` (`<|system|>`, `<|user|>`, `<|assistant|>...<|end|>` y `<|eos|>`), KV Cache cuantizado (`f16` / `q8_0` / `q4_0`), cancelación inmediata (`stopCompletion`) y métricas reales por respuesta (`tok/s`, `TTFT`, `RAM MB`).
- **Descargas rápidas sin bloqueo post-descarga:**
  - Validación **O(1) instantánea (~2 ms)** de cabecera binaria `"GGUF"` (v2/v3) y tamaño al completar cada descarga o importación (sin escaneos SHA-256 lentos en JS que bloqueen el teléfono).
  - **Pausa y reanudación persistida en SQLite (`sync_meta`)** para sobrevivir cierres de la app en segundo plano + verificación previa de espacio libre en disco.
  - **Importación local `.gguf` / `mmproj` sin duplicar GB en caché** (`moveAsync` directo desde `cacheDirectory` con limpieza garantizada).
- **Compatibilidad universal Android (API 26–36) y 4 GB a 16+ GB RAM:**
  - `package`: `com.millm.box` · `version: 1.2.0` (`versionCode: 4`) · Deep Link Scheme: `millmbox://`
  - Plugin nativo [`plugins/withMillmBoxAndroid.js`](plugins/withMillmBoxAndroid.js): `android:largeHeap="true"`, alineación **ELF 16 KB** (`-Wl,-z,max-page-size=16384` + `useLegacyPackaging = false` para Android 15/16) y `SafeAreaProvider` edge-to-edge.
- **Semáforo de RAM en vivo (`src/utils/ramEstimator.ts`)** — Fórmula `RAM = ((gguf_GB + mmproj_GB) * 1.22) + overhead_kv + 0.35` con refresco real de RAM libre, peso real de `mmproj` local y botón **Auto-ajustar** inteligente (`optimal < 60%`, `tight 60–82%`, `danger > 82%`).
- **Hub Dual (`app/(tabs)/explore.tsx`):**
  - **MiLLM Studio:** sincroniza `https://millm-studio-web.web.app/catalog.json` con `If-None-Match` (ETag 304), caché offline en SQLite, deep links con variante `quant` y badge **Actualizar**.
  - **Hugging Face Hub:** búsqueda combinada (`texto` + 6 chips: `< 1 GB`, `1–2 GB`, `Visión (VL)`, `Código`, `Thinking`, `Uncensored / Abliterated`), detección automática de `mmproj` y filtrado dinámico honesto por tamaño.
- **Chat fluido, Cámara Multimodal y Laboratorio:**
  - **Streaming suavizado (~45 ms)** sin tirones en teléfonos de 4 GB RAM, **Selector Rápido de Modelo** sin salir del Chat, botón **Regenerar** y renombrado de conversaciones.
  - **Visión (`mmproj`) con Cámara + Galería** (`expo-camera` integrado directo en el compositor del Chat).
  - **RAG local offline (`src/engine/ragParser.ts`)** para adjuntar `.txt`, `.md`, `.json`, `.py`, `.ts`, `.rs` (chunks de ~500 palabras).
  - **APIs Remotas (BYOK) + `millm.exe` LAN (`src/engine/remoteApi.ts`)** compatible con `millm.exe keygen` + `millm.exe serve --allow-lan`, OpenAI, Gemini, DeepSeek y endpoints custom (`expo-secure-store`).
  - **Laboratorio (`app/(tabs)/lab.tsx`):** Perfiles creables/editables con `default_model_id`, Benchmark estándar de 128 tokens con nombres legibles y **Comparador A/B secuencial** (`app/modal/compare-ab.tsx`).

---

## Verificación rápida en PC local (sin consumir RAM de Android SDK)

```bash
npm run check:configs
npm test
```

*(Ejecuta 9 suites de verificación sobre los módulos TypeScript reales en `< 1 s` sin requerir JDK ni Android SDK en PCs de 4 GB RAM).*

---

## Compilación de APK Release en la Nube (Google Colab / GitHub Actions)

### Opción 1: Google Colab (Linux x86_64 — recomendado)
Sube el repositorio (o clónalo en Colab / usa `MiLLM_Build_All_Colab.ipynb`) y ejecuta:

```bash
bash scripts/build_apk_colab.sh --output-dir /content/drive/MyDrive/MiLLM-Box
```

El script instala Node 20, OpenJDK 17, `ninja-build`, Android SDK 35, NDK `27.1.12297006` (16 KB ELF), valida configs + `npm test` + `npx tsc --noEmit`, ejecuta `npx expo prebuild --platform android --clean --no-install`, firma el APK release y genera:
- `MiLLM-Box-arm64-v8a-release.apk`
- `SHA256SUMS.txt`

### Opción 2: GitHub Actions (`ubuntu-latest`)
El workflow [`.github/workflows/build-android-apk.yml`](.github/workflows/build-android-apk.yml) compila automáticamente el APK firmado en cada push a `main`, Pull Request, ejecución manual (`workflow_dispatch`) o tag `v*`.
