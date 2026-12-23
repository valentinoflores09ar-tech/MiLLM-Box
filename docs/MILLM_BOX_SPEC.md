# MiLLM-Box — Especificación Técnica Maestra (SPEC)

> **Propósito del documento:** Fuente única de verdad para el desarrollo de **MiLLM-Box**, una aplicación móvil Android (con arquitectura portable a iOS) para ejecutar modelos de lenguaje locales en formato **GGUF**, conectada de forma nativa con **Hugging Face Hub**, **MiLLM Studio** (`https://millm-studio-web.web.app`) y **Google Colab**.
>
> **Regla para el agente de desarrollo (Antigravity):** Respetar estrictamente el stack, las interfaces, el esquema de base de datos y las fases definidas en este documento. No sustituir `llama.rn` por motores web/WASM ni omitir las validaciones de RAM e integridad SHA-256.

---

## 1. Identidad del Proyecto y Diseño Visual

* **Nombre oficial:** `MiLLM-Box`
* **Package ID (Android):** `com.millm.box`
* **Deep Link Scheme:** `millmbox://`
* **Ecosistema:** App ejecutora oficial de **MiLLM Studio**.
* **Estilo visual:** Minimalista técnico, modo oscuro AMOLED por defecto, sin efectos neón excesivos, inspirado en el ícono oficial de MiLLM-Box.

### Paleta de colores oficial
| Token | Hex | Uso |
|---|---|---|
| `bg-primary` | `#0B0E14` | Fondo principal AMOLED |
| `bg-surface` | `#151A23` | Tarjetas, modales, burbujas de IA |
| `bg-elevated` | `#1E2532` | Inputs, chips inactivos, bordes sutiles |
| `accent-cyan` | `#00E5FF` | Acción principal, indicador Local, enlaces |
| `accent-orange` | `#FF6B2B` | Acento "BOX", modelos propios/Colab, alertas medias |
| `text-primary` | `#F3F6FA` | Texto principal |
| `text-secondary` | `#94A3B8` | Metadatos (`tok/s`, tamaños, etiquetas) |
| `status-green` | `#22C55E` | Semáforo RAM Óptimo |
| `status-yellow` | `#F59E0B` | Semáforo RAM Ajustado |
| `status-red` | `#EF4444` | Semáforo RAM Riesgo OOM |

---

## 2. Stack Tecnológico Definido

* **Framework:** React Native (Expo Bare / Prebuild con `expo-dev-client`) + TypeScript en modo `strict: true`.
* **Navegación:** `expo-router` (4 pestañas principales + modales).
* **Motor de inferencia local:** `llama.rn` (binding nativo de `llama.cpp` con soporte GGUF, cuantizaciones `Q2_K` a `Q8_0`, `mmap`, KV Cache cuantizado y visión `mmproj`).
* **Estado global:** `zustand` (stores separados por dominio).
* **Base de datos local:** `expo-sqlite` (modo síncrono/async moderno con migraciones versionadas).
* **Credenciales seguras:** `expo-secure-store` (API keys BYOK y token opcional de Hugging Face).
* **Sistema de archivos y descargas:** `expo-file-system` / `react-native-fs` (descargas en segundo plano, pausa/reanudación con `Range` headers e importación desde almacenamiento interno).
* **Hardware y telemetría:** `react-native-device-info` (RAM total, RAM libre, ABI/arquitectura, número de núcleos).
* **Cámara / QR:** `expo-camera` (escaneo exclusivo para *Colab Live QR* y Deep Links de MiLLM Studio).
* **Estilos:** NativeWind (Tailwind CSS para React Native) + `lucide-react-native` para iconografía.

### Requisitos de Android (`app.config.ts` / `AndroidManifest.xml`)
* `minSdkVersion`: 26 (Android 8.0+)
* `targetSdkVersion`: 35
* `android:largeHeap="true"` (habilitado para reducir riesgo de OOM en carga de tensores).
* Arquitecturas nativas: `arm64-v8a` (obligatoria para rendimiento real con NEON/dotprod).
* Permisos: `INTERNET`, `CAMERA` (solo al usar QR), `FOREGROUND_SERVICE` / `POST_NOTIFICATIONS` (descargas en segundo plano).

---

## 3. Arquitectura de Carpetas

```text
millm-box/
├── app/
│   ├── _layout.tsx                  # Root layout, carga de SQLite y listener de Deep Links
│   ├── (tabs)/
│   │   ├── _layout.tsx              # Bottom Tabs (Chat, Explorar, Modelos, Lab)
│   │   ├── chat.tsx                 # Chat principal con streaming y métricas
│   │   ├── explore.tsx              # Hub dual: MiLLM Studio + Hugging Face
│   │   ├── models.tsx               # Biblioteca local, importador y estado de RAM
│   │   └── lab.tsx                  # Perfiles/Modos, BYOK APIs, Comparador A/B, Ajustes
│   └── modal/
│       ├── model-settings.tsx       # Parámetros finos (n_ctx, threads, temp, KV cache)
│       ├── colab-import.tsx         # Escáner QR + confirmación de descarga verificada
│       └── compare-ab.tsx           # Ejecución lado a lado de dos modelos
├── src/
│   ├── engine/
│   │   ├── types.ts                 # Interfaz común InferenceEngine
│   │   ├── localLlama.ts            # Wrapper de llama.rn (GGUF + mmproj + stats)
│   │   ├── remoteApi.ts             # Cliente OpenAI / Gemini / DeepSeek compatible
│   │   └── ragParser.ts             # Lectura y chunking simple de archivos adjuntos
│   ├── sync/
│   │   ├── types.ts                 # Contratos de catalog.json y Deep Links
│   │   ├── studioCatalog.ts         # Sync con ETag de millm-studio-web.web.app/catalog.json
│   │   ├── deepLinkHandler.ts       # Parser de millmbox://import y millmbox://catalog
│   │   └── integrity.ts             # Verificación SHA-256 post-descarga
│   ├── services/
│   │   ├── huggingface.ts           # API HF (search, tree/main, detección GGUF y mmproj)
│   │   ├── downloadManager.ts       # Cola de descargas, pausa/resume y progreso
│   │   └── database.ts              # Inicialización SQLite y repositorios CRUD
│   ├── utils/
│   │   ├── ramEstimator.ts          # Fórmula del Semáforo de RAM + auto-ajuste
│   │   └── chatTemplates.ts         # Fallback de plantillas (ChatML, Llama3, Gemma, Qwen)
│   ├── store/
│   │   ├── useChatStore.ts
│   │   ├── useModelStore.ts
│   │   └── useSettingsStore.ts
│   └── components/
│       ├── RamBadge.tsx             # Semáforo Verde / Amarillo / Rojo
│       ├── MessageBubble.tsx        # Markdown, bloques de código copiables y tok/s
│       └── DownloadProgress.tsx
└── docs/
    └── MILLM_BOX_SPEC.md
```

---

## 4. Motor de Inferencia Híbrido (`src/engine/`)

Toda inferencia en la app pasa por una única interfaz para permitir cambiar entre un modelo local y una API remota sin romper el historial del chat.

```ts
export interface ChatMessageInput {
  role: 'system' | 'user' | 'assistant';
  content: string;
  imageUri?: string; // Solo si el modelo soporta mmproj o API multimodal
}

export interface GenerationParams {
  n_ctx: number;          // Default: 2048 (4096 en dispositivos >= 8GB RAM)
  n_threads: number;      // Default: Math.max(2, Math.floor(cpuCores / 2))
  temperature: number;    // Default: 0.7
  top_p: number;          // Default: 0.9
  min_p: number;          // Default: 0.05
  repeat_penalty: number; // Default: 1.1
  max_tokens: number;     // Default: 1024
  cache_type_k: 'f16' | 'q8_0' | 'q4_0';
  cache_type_v: 'f16' | 'q8_0' | 'q4_0';
}

export interface GenerationStats {
  tokensPerSecond: number;
  ttftMs: number;
  totalTokens: number;
  ramUsedMb: number;
}

export interface InferenceEngine {
  readonly kind: 'local' | 'remote';
  load(modelId: string, params: GenerationParams): Promise<void>;
  unload(): Promise<void>;
  streamChat(
    messages: ChatMessageInput[],
    params: Partial<GenerationParams>,
    onToken: (token: string) => void,
    signal?: AbortSignal
  ): Promise<GenerationStats>;
}
```

### Reglas críticas para `localLlama.ts`
1. Usar siempre `use_mmap: true` y `use_mlock: false` en Android para evitar que el sistema mate la app por presión de memoria.
2. Nunca mantener dos modelos locales cargados en RAM al mismo tiempo: antes de cargar un modelo nuevo, llamar obligatoriamente a `unload()`.
3. Si el modelo tiene un `mmproj_path` asociado, inicializar el contexto multimodal automáticamente y habilitar el botón de cámara/galería en el chat.
4. Soportar cancelación inmediata (`stopCompletion`) al tocar el botón "Detener".

---

## 5. Semáforo de Compatibilidad de RAM (`src/utils/ramEstimator.ts`)

Antes de descargar o montar cualquier `.gguf`, se estima su consumo real en memoria:

```ts
export type RamStatus = 'optimal' | 'tight' | 'danger';

export interface RamEstimate {
  estimatedRamGb: number;
  availableRamGb: number;
  ratio: number;
  status: RamStatus;
  suggestedParams?: {
    n_ctx: number;
    cache_type_k: 'q8_0' | 'q4_0';
    cache_type_v: 'q8_0' | 'q4_0';
  };
}
```

### Fórmula de cálculo
* `overhead_kv_gb`:
  * `n_ctx <= 2048`: `0.15` GB (con `q8_0`: `0.08` GB)
  * `n_ctx == 4096`: `0.30` GB (con `q8_0`: `0.16` GB)
  * `n_ctx >= 8192`: `0.60` GB (con `q8_0`: `0.32` GB)
* `RAM_estimada_GB = (gguf_size_GB * 1.22) + overhead_kv_gb + 0.35`
* **Umbrales sobre RAM asignable/libre:**
  * **Verde (`optimal`):** `ratio < 0.60` — Ejecución fluida recomendada.
  * **Amarillo (`tight`):** `0.60 <= ratio <= 0.82` — Mostrar aviso y botón **Auto-ajustar** (`n_ctx: 2048`, KV cache `q8_0`).
  * **Rojo (`danger`):** `ratio > 0.82` — Advertencia de posible cierre OOM (permite descargar bajo responsabilidad del usuario).

---

## 6. Buscador de Hugging Face (`src/services/huggingface.ts`)

* **Búsqueda:** `GET https://huggingface.co/api/models?search={query}&filter=gguf&sort=downloads&direction=-1&limit=20`
* **Inspección de archivos:** `GET https://huggingface.co/api/models/{repo_id}/tree/main`
  * Filtrar archivos terminados en `.gguf`.
  * Detectar automáticamente archivos `mmproj` (`filename.toLowerCase().includes('mmproj')`) y agruparlos como complemento de visión del repo.
  * Extraer `size` exacto y `lfs.oid` (SHA-256) para alimentar el Semáforo de RAM y la verificación de integridad.
* **URL de descarga:** `https://huggingface.co/{repo_id}/resolve/main/{filename}`
* **Chips de filtro rápido:** `< 1 GB`, `1–2 GB`, `Visión (VL)`, `Código`, `Thinking`, `Uncensored / Abliterated`.

---

## 7. Sincronización con MiLLM Studio y Google Colab (`src/sync/`)

### Canal 1: Catálogo Unificado (`catalog.json`)
* **Endpoint:** `https://millm-studio-web.web.app/catalog.json`
* **Caché inteligente:** Enviar cabecera `If-None-Match` con el último `ETag` guardado en SQLite. Si responde `304 Not Modified`, servir catálogo local offline.
* **Detección de actualizaciones:** Comparar `version` y `sha256` de modelos locales con `origin = 'colab-custom'` o `'studio-official'` para mostrar badge **Actualizar**.

### Canal 2: Colab Live QR (Pruebas instantáneas sin subir al catálogo)
* Desde Google Colab se ejecuta un túnel temporal (`cloudflared tunnel --url http://localhost:8765`) y se genera un QR con el formato:
  ```text
  millmbox://import?name={name}&quant={quant}&url={https_url}&size={bytes}&sha256={hash}&template={chat_template}&source=colab-live
  ```
* **Deep Link desde MiLLM Studio Web:**
  ```text
  millmbox://catalog?modelId={id}&quant={quant}
  ```

### Reglas de seguridad del importador
1. Solo aceptar descargas desde URLs `https://`.
2. Mostrar siempre modal de confirmación con: nombre, dominio de origen, peso en MB y **Semáforo de RAM**.
3. Verificar `SHA-256` al finalizar la descarga; si no coincide, eliminar el archivo corrupto y notificar al usuario.

---

## 8. Esquema de Base de Datos SQLite (`src/services/database.ts`)

```sql
CREATE TABLE IF NOT EXISTS models (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  version TEXT DEFAULT '1.0.0',
  origin TEXT NOT NULL,            -- 'studio' | 'colab-live' | 'huggingface' | 'local-file' | 'remote-api'
  quant TEXT,
  file_path TEXT,
  mmproj_path TEXT,
  size_bytes INTEGER DEFAULT 0,
  sha256 TEXT,
  chat_template TEXT DEFAULT 'chatml',
  recommended_params_json TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,              -- Ej: "Programador", "Sin Filtros", "Analizador"
  system_prompt TEXT NOT NULL,
  default_model_id TEXT,
  params_json TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  model_id TEXT,
  profile_id TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  role TEXT NOT NULL,              -- 'system' | 'user' | 'assistant'
  content TEXT NOT NULL,
  image_uri TEXT,
  tok_per_sec REAL,
  ttft_ms INTEGER,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS benchmarks (
  id TEXT PRIMARY KEY,
  model_id TEXT NOT NULL,
  tok_per_sec REAL NOT NULL,
  ttft_ms INTEGER NOT NULL,
  ram_used_mb INTEGER NOT NULL,
  n_ctx INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
```

---

## 9. Funciones Diferenciales (Más allá de PocketPal)

1. **Importador múltiple:** Local (`.gguf` desde el teléfono), URL directa, *Colab Live QR* y *MiLLM Studio*.
2. **Visión automática:** Detección y vínculo automático de `mmproj` para modelos VL (ej. LFM2.5-VL, Qwen-VL).
3. **RAG Local Ligero (`ragParser.ts`):** Adjuntar `.txt`, `.md`, `.json`, `.py`, `.ts`, `.rs` para extraer texto en local, dividir en chunks de ~500 palabras e inyectar los más relevantes al prompt.
4. **Perfiles / Modos:** Presets reutilizables de System Prompt + temperatura + modelo preferido.
5. **Telemetría y Benchmark rápido:** Métricas `tok/s` y `TTFT` por mensaje + prueba estándar de 128 tokens guardada en SQLite.
6. **Comparador A/B:** Enviar un mismo prompt a dos modelos (local vs local, o local vs API) y comparar calidad y velocidad lado a lado.

---

## 10. Plan de Ejecución por Fases

* **Fase 1 (MVP Ejecutable):** Inicializar proyecto Expo Bare + TypeScript + NativeWind + SQLite + `llama.rn`. Implementar importación de `.gguf` local, pantalla de Chat con streaming de tokens, botón detener y métricas `tok/s` + `TTFT`.
* **Fase 2 (Hub + Semáforo RAM):** Implementar `ramEstimator.ts` + `RamBadge`, buscador de Hugging Face, gestor de descargas con pausa/reanudación y verificación SHA-256.
* **Fase 3 (Sync MiLLM Studio + Colab + Diferenciales):** Implementar `studioCatalog.ts` con ETag, `deepLinkHandler.ts` (`millmbox://`), escáner *Colab Live QR*, soporte `mmproj` (visión), RAG local de archivos y conector BYOK (`remoteApi.ts`).
* **Fase 4 (Laboratorio y Release):** Implementar Perfiles/Modos, Comparador A/B, Benchmark automático, optimización de memoria y generación de APK firmado (`release`).

---

## 11. Prompt de Arranque para Antigravity (Copiar y Pegar)

```text
Lee el archivo docs/MILLM_BOX_SPEC.md por completo antes de escribir código.
Vamos a construir MiLLM-Box siguiendo estrictamente esa especificación.

Empieza únicamente por la FASE 1 (MVP Ejecutable):
1. Inicializa la estructura de carpetas exacta del SPEC con Expo Bare (TypeScript strict), expo-router (4 pestañas: chat, explore, models, lab), NativeWind con la paleta AMOLED oficial (#0B0E14, #00E5FF, #FF6B2B), Zustand y expo-sqlite.
2. Crea src/services/database.ts con todas las tablas definidas en la sección 8.
3. Implementa src/engine/types.ts y src/engine/localLlama.ts usando llama.rn (con use_mmap: true, use_mlock: false, streaming de tokens, cancelación y cálculo real de tok/s y TTFT).
4. En la pestaña Modelos, permite importar un archivo .gguf desde el almacenamiento del dispositivo y cargarlo/descargarlo de memoria.
5. En la pestaña Chat, implementa el chat funcional con Markdown, bloques de código copiables, selector del modelo cargado y métricas de velocidad al pie de cada respuesta.

No avances a la Fase 2 hasta que la Fase 1 compile limpio en TypeScript sin errores.
```