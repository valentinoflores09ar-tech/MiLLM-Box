# MiLLM-Box

**Aplicación móvil ejecutora oficial de [MiLLM Studio](https://millm-studio-web.web.app)** para correr modelos de lenguaje locales en formato **GGUF** en Android (Android 10 a Android 16, `arm64-v8a`), conectada de forma nativa con **MiLLM Studio**, **Google Colab Live QR** y **Hugging Face Hub**.

> Especificación técnica maestra completa: [`docs/MILLM_BOX_SPEC.md`](docs/MILLM_BOX_SPEC.md)

---

## Características (Fases 1 a 4 completas)

- **Motor nativo GGUF (`llama.rn` / `llama.cpp`)** — `use_mmap: true`, `use_mlock: false`, descarga obligatoria de RAM (`unload()`) antes de montar otro modelo, KV Cache cuantizado (`f16` / `q8_0` / `q4_0`), cancelación inmediata (`stopCompletion`) y métricas reales por respuesta (`tok/s`, `TTFT`, `RAM MB`).
- **Compatibilidad universal Android 10–16 (API 26–36) y 4 GB a 16+ GB RAM:**
  - `package`: `com.millm.box` · Deep Link Scheme: `millmbox://`
  - `minSdkVersion: 26`, `compileSdkVersion: 35`, `targetSdkVersion: 35`, `abiFilters: ["arm64-v8a"]`
  - Plugin nativo [`plugins/withMillmBoxAndroid.js`](plugins/withMillmBoxAndroid.js): `android:largeHeap="true"`, alineación **ELF 16 KB** (`-Wl,-z,max-page-size=16384` + `useLegacyPackaging = false` para Android 15/16), `FOREGROUND_SERVICE_DATA_SYNC` + `foregroundServiceType="dataSync"` (Android 14–16), `POST_NOTIFICATIONS` (Android 13+), `SafeAreaProvider` edge-to-edge y adaptación automática de `n_ctx`/`n_threads`/KV cache según la RAM del teléfono.
- **Semáforo de RAM (`src/utils/ramEstimator.ts`)** — Fórmula exacta `RAM = (gguf_GB * 1.22) + overhead_kv + 0.35` con estados **Óptimo (`<60%`)**, **Ajustado (`60–82%` + Auto-ajustar)** y **Riesgo OOM (`>82%`)**.
- **Hub Dual (`app/(tabs)/explore.tsx`):**
  - **MiLLM Studio:** sincroniza `https://millm-studio-web.web.app/catalog.json` con cabecera `If-None-Match` (ETag 304), caché offline en SQLite y badge **Actualizar** comparando `version` y `sha256`.
  - **Hugging Face Hub:** búsqueda `filter=gguf`, inspección de `tree/main`, detección automática de proyectores de visión **`mmproj`**, tamaño exacto + `lfs.oid` SHA-256 y los 6 chips de filtro rápido (`< 1 GB`, `1–2 GB`, `Visión (VL)`, `Código`, `Thinking`, `Uncensored / Abliterated`).
- **Colab Live QR & Seguridad (`app/modal/colab-import.tsx`, `src/sync/`):**
  - Escáner QR para `millmbox://import?...` y deep links `millmbox://catalog?modelId=...&quant=...`.
  - **Solo HTTPS** (rechaza cualquier URL `http://` o esquema inseguro), modal obligatorio de confirmación (nombre, dominio, MB, Semáforo RAM, SHA-256) y verificación **SHA-256 en streaming por bloques de 1 MB** que elimina automáticamente archivos corruptos.
- **Funciones diferenciales:**
  - **Visión automática (`mmproj`)** al detectar proyector VL.
  - **RAG local offline (`src/engine/ragParser.ts`)** para adjuntar `.txt`, `.md`, `.json`, `.py`, `.ts`, `.rs` (chunks de ~500 palabras con selección por relevancia).
  - **APIs Remotas (BYOK) + `millm.exe` LAN (`src/engine/remoteApi.ts`)** para OpenAI, Gemini, DeepSeek, endpoints compatibles y tu PC local con `millm.exe serve --allow-lan`, guardando llaves exclusivamente en `expo-secure-store`.
  - **Laboratorio (`app/(tabs)/lab.tsx`):** Perfiles/Modos, Benchmark estándar de 128 tokens guardado en SQLite y **Comparador A/B secuencial** (`app/modal/compare-ab.tsx`).

---

## Compilación de APK Release en la Nube (Sin Android SDK local)

### Opción 1: Google Colab (Linux x86_64)
Sube el repositorio (o clónalo en Colab) y ejecuta:

```bash
bash scripts/build_apk_colab.sh --output-dir /content/drive/MyDrive/MiLLM-Box
```

El script instala Node 20, OpenJDK 17, Android SDK 35, NDK `27.1.12297006` (16 KB ELF), valida TypeScript (`tsc --noEmit`), corre `npx expo prebuild --platform android --clean`, firma el APK release y genera:
- `MiLLM-Box-arm64-v8a-release.apk`
- `SHA256SUMS.txt`

### Opción 2: GitHub Actions (`ubuntu-latest`)
El workflow [`.github/workflows/build-android-apk.yml`](.github/workflows/build-android-apk.yml) compila automáticamente el APK firmado en cada push a `main`, Pull Request, ejecución manual (`workflow_dispatch`) o tag `v*` (publicando GitHub Release).

Secretos opcionales en GitHub Actions para firma de producción (si no están definidos, genera un keystore temporal para pruebas/sideloading):
- `ANDROID_KEYSTORE_BASE64`
- `MILLM_KEYSTORE_PASSWORD`
- `MILLM_KEY_ALIAS`
- `MILLM_KEY_PASSWORD`

---

## Estructura del Proyecto

```text
MiLLM-Box/
├── app/
│   ├── _layout.tsx                 # SafeAreaProvider + SQLite + Deep Link listener
│   ├── index.tsx                   # Redirect -> /(tabs)/chat
│   ├── (tabs)/
│   │   ├── _layout.tsx             # 4 tabs AMOLED edge-to-edge
│   │   ├── chat.tsx                # Chat streaming, Markdown, <think>, RAG, Visión
│   │   ├── explore.tsx             # Hub dual: MiLLM Studio (ETag) + Hugging Face
│   │   ├── models.tsx              # Biblioteca GGUF local, RAM, mmproj, descargas
│   │   └── lab.tsx                 # Perfiles, BYOK/LAN, Benchmark 128 tok, A/B
│   └── modal/
│       ├── model-settings.tsx      # n_ctx, threads, temp, KV cache + RAM live
│       ├── colab-import.tsx        # Escáner QR Colab Live + confirmación segura
│       └── compare-ab.tsx          # Comparador A/B secuencial
├── plugins/
│   └── withMillmBoxAndroid.js      # Plugin Android 10-16 (largeHeap, 16KB ELF, dataSync)
├── scripts/
│   └── build_apk_colab.sh          # Script turnkey para compilar APK en Google Colab
├── src/
│   ├── constants/theme.ts          # Paleta AMOLED oficial
│   ├── engine/                     # types, localLlama (llama.rn), remoteApi, ragParser
│   ├── sync/                       # types, studioCatalog (ETag), deepLinkHandler, integrity
│   ├── services/                   # database (6 tablas SQLite), huggingface, downloadManager
│   ├── utils/                      # hardware, ramEstimator, chatTemplates
│   ├── store/                      # useSettingsStore, useModelStore, useChatStore
│   └── components/                 # RamBadge, MessageBubble, DownloadProgress
├── docs/MILLM_BOX_SPEC.md          # Especificación maestra
└── .github/workflows/build-android-apk.yml
```

## Paleta Oficial AMOLED

| Token | Hex |
|---|---|
| `bg-primary` | `#0B0E14` |
| `bg-surface` | `#151A23` |
| `bg-elevated` | `#1E2532` |
| `accent-cyan` | `#00E5FF` |
| `accent-orange` | `#FF6B2B` |
| `text-primary` | `#F3F6FA` |
| `text-secondary` | `#94A3B8` |
| `status-green` | `#22C55E` |
| `status-yellow` | `#F59E0B` |
| `status-red` | `#EF4444` |
