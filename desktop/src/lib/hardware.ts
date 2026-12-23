/**
 * Platform-free PC hardware classification and local LLM tier catalog.
 *
 * Classifies consumer PCs into 4 clear buckets (No GPU, Old/Weak GPU,
 * Moderate GPU, Strong GPU) while reserving ~1.5 GB headroom for the Three.js
 * avatar stage, OS, and on-CPU Whisper + Pocket TTS voice stack.
 *
 * Pure TypeScript — zero Node or Electron imports so renderer pages can import it.
 */

export type HardwareTierId = 'no_gpu' | 'weak_gpu' | 'moderate_gpu' | 'strong_gpu';
export type LocalLlmBackend = 'ollama' | 'llama_server';
export const DEFAULT_LOCAL_LLM_BACKEND: LocalLlmBackend = 'llama_server';

export interface ReleaseAssetRef {
  name: string;
  browser_download_url: string;
}

/**
 * Picks the best prebuilt `ggml-org/llama.cpp` GitHub release archive for a
 * given OS, CPU architecture, and GPU preference.
 *
 * - Windows GPU: Vulkan (`win-vulkan-x64.zip`) works across NVIDIA, AMD, and
 *   Intel GPUs without requiring a multi-hundred-MB CUDA toolkit install.
 * - Windows CPU: `win-cpu-x64.zip` (falls back to Vulkan zip which also runs CPU).
 * - macOS: `macos-arm64` (Apple Metal built-in) or `macos-x64`.
 * - Linux: `ubuntu-vulkan-x64` for GPUs or `ubuntu-x64` for CPU-only.
 */
export function selectLlamaCppAsset(
  assets: readonly ReleaseAssetRef[],
  target: { platform: string; arch: string; preferGpu: boolean },
): ReleaseAssetRef | null {
  const { platform, arch, preferGpu } = target;
  const patterns: RegExp[] = [];

  if (platform === 'win32') {
    if (arch === 'arm64') {
      patterns.push(
        ...(preferGpu
          ? [/^llama-.*-bin-win-vulkan-arm64\.zip$/i, /^llama-.*-bin-win-cpu-arm64\.zip$/i]
          : [/^llama-.*-bin-win-cpu-arm64\.zip$/i, /^llama-.*-bin-win-vulkan-arm64\.zip$/i]),
      );
    } else if (preferGpu) {
      patterns.push(/^llama-.*-bin-win-vulkan-x64\.zip$/i, /^llama-.*-bin-win-cpu-x64\.zip$/i);
    } else {
      patterns.push(/^llama-.*-bin-win-cpu-x64\.zip$/i, /^llama-.*-bin-win-vulkan-x64\.zip$/i);
    }
  } else if (platform === 'darwin') {
    if (arch === 'arm64') {
      patterns.push(/^llama-.*-bin-macos-arm64\.(tar\.gz|zip)$/i);
    } else {
      patterns.push(/^llama-.*-bin-macos-x64\.(tar\.gz|zip)$/i);
    }
  } else if (platform === 'linux') {
    if (arch === 'arm64') {
      patterns.push(
        ...(preferGpu
          ? [/^llama-.*-bin-ubuntu-vulkan-arm64\.(tar\.gz|zip)$/i, /^llama-.*-bin-ubuntu-arm64\.(tar\.gz|zip)$/i]
          : [/^llama-.*-bin-ubuntu-arm64\.(tar\.gz|zip)$/i, /^llama-.*-bin-ubuntu-vulkan-arm64\.(tar\.gz|zip)$/i]),
      );
    } else if (preferGpu) {
      patterns.push(/^llama-.*-bin-ubuntu-vulkan-x64\.(tar\.gz|zip)$/i, /^llama-.*-bin-ubuntu-x64\.(tar\.gz|zip)$/i);
    } else {
      patterns.push(/^llama-.*-bin-ubuntu-x64\.(tar\.gz|zip)$/i, /^llama-.*-bin-ubuntu-vulkan-x64\.(tar\.gz|zip)$/i);
    }
  }

  for (const re of patterns) {
    const match = assets.find((a) => re.test(a.name) && typeof a.browser_download_url === 'string' && a.browser_download_url.length > 0);
    if (match) return match;
  }
  return null;
}

export interface HardwareProfile {
  platform: string;
  arch: string;
  cpuModel: string;
  cpuCores: number;
  ramGb: number;
  gpuName: string;
  gpuVendor: 'nvidia' | 'amd' | 'intel' | 'apple' | 'none' | 'unknown';
  vramGb: number;
  unifiedMemory: boolean;
  freeDiskGb: number;
  recommendedTier: HardwareTierId;
  summary: string;
}

export interface GgufShardSpec {
  filename: string;
  url: string;
}

export interface HardwareModelOption {
  id: string;
  name: string;
  ollamaTag: string;
  ggufFilename: string;
  ggufUrl: string;
  /** Additional split-GGUF shard files (e.g. `*-00002-of-00002.gguf`) downloaded alongside `ggufFilename`. */
  extraShards?: readonly GgufShardSpec[];
  /** Companion multimodal projector GGUF required by llama-server for vision models. */
  mmprojFilename?: string;
  mmprojUrl?: string;
  downloadGb: number;
  ramOrVramGb: number;
  supportsVision: boolean;
  isMoE?: boolean;
  /** True for community refusal-removed (abliterated) open-weight variants. */
  uncensored?: boolean;
  ctxSize: number;
  estimatedTokPerSec?: string;
  notes: string;
  pros: readonly string[];
  cons: readonly string[];
}

export interface HardwareTierSpec {
  id: HardwareTierId;
  label: string;
  badge: string;
  hardwareHint: string;
  primary: HardwareModelOption;
  alternative: HardwareModelOption;
  /** Full ordered list of curated models for this tier (`models[0] === primary`). A model can be in several tiers. */
  models: readonly HardwareModelOption[];
  estimatedTokPerSec: string;
  recommendedForGames: boolean;
}

export interface BackendComparison {
  id: LocalLlmBackend;
  title: string;
  summary: string;
  bestFor: string;
  pros: readonly string[];
  cons: readonly string[];
}

export const BACKEND_COMPARISON: readonly BackendComparison[] = [
  {
    id: 'llama_server',
    title: 'Built-in (llama-server)',
    summary: 'Default local engine managed directly by HeySimp — zero separate installs.',
    bestFor: 'Everyone — one-click local setup and automatic VRAM sleep while gaming.',
    pros: [
      'No separate app install required — HeySimp downloads and runs it automatically',
      'Vulkan accelerates NVIDIA, AMD, and Intel GPUs; Metal on Apple Silicon',
      'HeySimp unloads VRAM automatically when idle or Save GPU for games is on',
    ],
    cons: [
      'Stores its own GGUF model files inside HeySimp’s local models folder',
      'Downloads a ~25–40 MB runtime archive on first setup',
    ],
  },
  {
    id: 'ollama',
    title: 'Ollama (Advanced)',
    summary: 'Connect to an existing Ollama installation on your PC.',
    bestFor: 'Power users who already run Ollama and share models across apps.',
    pros: [
      'Shares models you already pulled in Ollama with zero duplicate disk use',
      'Automatic CUDA / Metal / ROCm handling inside Ollama',
      '1-click model pull via localhost API',
    ],
    cons: [
      'Requires installing and running the separate Ollama app',
      'Ollama daemon manages its own VRAM unload timing',
    ],
  },
];

/** Measured best on small cards and with no card. Listed in several tiers. */
const GEMMA4_E2B: HardwareModelOption = {
  id: 'gemma4-e2b',
  name: 'Gemma 4 E2B',
  ollamaTag: 'gemma4:e2b',
  ggufFilename: 'gemma-4-e2b-it-Q4_K_M.gguf',
  ggufUrl: 'https://huggingface.co/bartowski/google_gemma-4-E2B-it-GGUF/resolve/main/google_gemma-4-E2B-it-Q4_K_M.gguf',
  mmprojFilename: 'mmproj-google_gemma-4-E2B-it-f16.gguf',
  mmprojUrl: 'https://huggingface.co/bartowski/google_gemma-4-E2B-it-GGUF/resolve/main/mmproj-google_gemma-4-E2B-it-f16.gguf',
  downloadGb: 3.2,
  ramOrVramGb: 4.4,
  supportsVision: true,
  ctxSize: 8192,
  estimatedTokPerSec: '25–55 tok/s',
  notes: 'Best pick for smaller cards, PCs without one, and gaming: warm, quick, and reads the screen.',
  pros: ['Warm, expressive character voice and strong vision', 'Leaves about 1.5 GB more graphics memory for games than E4B'],
  cons: ['Weaker at arithmetic than E4B', 'Less coding depth than 8B–12B models'],
};

/** Measured best on an 8 GB card. Listed in several tiers. */
const GEMMA4_E4B: HardwareModelOption = {
  id: 'gemma4-e4b',
  name: 'Gemma 4 E4B',
  ollamaTag: 'gemma4:e4b',
  ggufFilename: 'gemma-4-e4b-it-Q4_K_M.gguf',
  ggufUrl: 'https://huggingface.co/bartowski/google_gemma-4-E4B-it-GGUF/resolve/main/google_gemma-4-E4B-it-Q4_K_M.gguf',
  mmprojFilename: 'mmproj-google_gemma-4-E4B-it-f16.gguf',
  mmprojUrl: 'https://huggingface.co/bartowski/google_gemma-4-E4B-it-GGUF/resolve/main/mmproj-google_gemma-4-E4B-it-f16.gguf',
  downloadGb: 5.0,
  ramOrVramGb: 6.0,
  supportsVision: true,
  ctxSize: 8192,
  estimatedTokPerSec: '55–105 tok/s',
  notes: 'Best 8 GB daily driver: expressive character voice, native Screen Look vision, fast replies.',
  pros: ['Natural roleplay personality + built-in Screen Look vision', 'Fits comfortably in 8 GB VRAM with room to spare'],
  cons: ['Smaller knowledge base than 9B–12B models', 'Slightly lighter on complex coding tasks'],
};

const NO_GPU_MODELS: readonly HardwareModelOption[] = [
  // The speed on its own card is for a graphics card, so the tier's is shown.
  { ...GEMMA4_E2B, estimatedTokPerSec: undefined },
  {
    id: 'qwen3.5-2b',
    name: 'Qwen3.5 2B',
    ollamaTag: 'qwen3.5:2b',
    ggufFilename: 'Qwen3.5-2B-Q4_K_M.gguf',
    ggufUrl: 'https://huggingface.co/bartowski/Qwen_Qwen3.5-2B-GGUF/resolve/main/Qwen_Qwen3.5-2B-Q4_K_M.gguf',
    downloadGb: 1.4,
    ramOrVramGb: 2.5,
    supportsVision: false,
    ctxSize: 4096,
    estimatedTokPerSec: '15–35 tok/s',
    notes: 'Ultra-lightweight daily driver for CPU-only PCs with minimal RAM impact.',
    pros: ['Fast replies on CPU with a small 1.4 GB download', 'Leaves plenty of RAM free while multitasking or gaming'],
    cons: ['Text-only (no Screen Look vision)', 'Lighter knowledge depth than 4B+ models'],
  },
  {
    id: 'lfm3-1.7b',
    name: 'LFM3 1.7B',
    ollamaTag: 'lfm3:1.7b',
    ggufFilename: 'LFM3-1.7B-Q4_K_M.gguf',
    ggufUrl: 'https://huggingface.co/LiquidAI/LFM3-1.7B-GGUF/resolve/main/LFM3-1.7B-Q4_K_M.gguf',
    downloadGb: 1.0,
    ramOrVramGb: 2.0,
    supportsVision: false,
    ctxSize: 4096,
    estimatedTokPerSec: '20–45 tok/s',
    notes: 'Hybrid Liquid architecture tuned for snappy speed on older CPUs and thin laptops.',
    pros: ['Smallest 1.0 GB footprint and fastest CPU token speed', 'Very low latency for quick companion banter'],
    cons: ['Text-only (no Screen Look vision)', 'Best for short chat rather than complex reasoning'],
  },
  {
    id: 'llama3.2-3b',
    name: 'Llama 3.2 3B',
    ollamaTag: 'llama3.2:3b',
    ggufFilename: 'Llama-3.2-3B-Instruct-Q4_K_M.gguf',
    ggufUrl: 'https://huggingface.co/bartowski/Llama-3.2-3B-Instruct-GGUF/resolve/main/Llama-3.2-3B-Instruct-Q4_K_M.gguf',
    downloadGb: 2.0,
    ramOrVramGb: 3.4,
    supportsVision: false,
    ctxSize: 4096,
    estimatedTokPerSec: '10–25 tok/s',
    notes: 'Warm, natural conversational tone for CPU-only PCs and thin laptops.',
    pros: ['Friendly, natural dialogue style for casual companionship', 'Compact 2.0 GB download with steady CPU speed'],
    cons: ['Text-only (no Screen Look vision)', 'Weaker on structured tasks and coding'],
  },
  {
    id: 'phi4-mini',
    name: 'Phi-4-mini',
    ollamaTag: 'phi4-mini',
    ggufFilename: 'microsoft_Phi-4-mini-instruct-Q4_K_M.gguf',
    ggufUrl: 'https://huggingface.co/bartowski/microsoft_Phi-4-mini-instruct-GGUF/resolve/main/microsoft_Phi-4-mini-instruct-Q4_K_M.gguf',
    downloadGb: 2.3,
    ramOrVramGb: 3.6,
    supportsVision: false,
    ctxSize: 4096,
    estimatedTokPerSec: '8–22 tok/s',
    notes: 'Compact Microsoft model with strong instruction following and reasoning.',
    pros: ['Punches above its size on logic, study help, and modules', 'Strong instruction adherence in 2.3 GB'],
    cons: ['Text-only (no Screen Look vision)', 'Slightly more formal tone than Llama or Gemma'],
  },
  {
    id: 'huihui-qwen3.5-2b-abliterated',
    name: 'Qwen3.5 2B Abliterated',
    ollamaTag: 'huihui_ai/qwen3.5-abliterated:2b',
    ggufFilename: 'Huihui-Qwen3.5-2B-abliterated.Q4_K_M.gguf',
    ggufUrl: 'https://huggingface.co/mradermacher/Huihui-Qwen3.5-2B-abliterated-GGUF/resolve/main/Huihui-Qwen3.5-2B-abliterated.Q4_K_M.gguf',
    mmprojFilename: 'mmproj-Huihui-Qwen3.5-2B-abliterated-Q8_0.gguf',
    mmprojUrl: 'https://huggingface.co/mradermacher/Huihui-Qwen3.5-2B-abliterated-GGUF/resolve/main/Huihui-Qwen3.5-2B-abliterated.mmproj-Q8_0.gguf',
    downloadGb: 1.3,
    ramOrVramGb: 2.5,
    supportsVision: true,
    uncensored: true,
    ctxSize: 4096,
    estimatedTokPerSec: '15–35 tok/s',
    notes: 'Refusal-removed Qwen3.5 2B for unfiltered CPU roleplay plus lightweight vision.',
    pros: ['Unfiltered roleplay in a tiny 1.3 GB footprint with vision', 'Fast on CPU-only PCs and thin laptops'],
    cons: ['Lighter depth than 4B–9B models', 'Abliteration can loosen strict formatting'],
  },
];

const WEAK_GPU_MODELS: readonly HardwareModelOption[] = [
  GEMMA4_E2B,
  {
    id: 'qwen3.5-4b',
    name: 'Qwen3.5 4B',
    ollamaTag: 'qwen3.5:4b',
    ggufFilename: 'Qwen3.5-4B-Q4_K_M.gguf',
    ggufUrl: 'https://huggingface.co/bartowski/Qwen_Qwen3.5-4B-GGUF/resolve/main/Qwen_Qwen3.5-4B-Q4_K_M.gguf',
    mmprojFilename: 'mmproj-Qwen_Qwen3.5-4B-f16.gguf',
    mmprojUrl: 'https://huggingface.co/bartowski/Qwen_Qwen3.5-4B-GGUF/resolve/main/mmproj-Qwen_Qwen3.5-4B-f16.gguf',
    downloadGb: 2.8,
    ramOrVramGb: 4.0,
    supportsVision: true,
    ctxSize: 8192,
    estimatedTokPerSec: '30–60 tok/s',
    notes: 'Fits comfortably inside 4–6 GB VRAM alongside the avatar stage, with Screen Look vision.',
    pros: ['Built-in Screen Look vision in a 4–6 GB GPU footprint', 'Balanced everyday chat, coding, and module accuracy'],
    cons: ['Slightly more formal tone than Gemma 4', 'Needs ~4.5 GB VRAM with vision projector loaded'],
  },
  {
    id: 'gemma3-4b',
    name: 'Gemma 3 4B',
    ollamaTag: 'gemma3:4b',
    ggufFilename: 'google_gemma-3-4b-it-Q4_K_M.gguf',
    ggufUrl: 'https://huggingface.co/bartowski/google_gemma-3-4b-it-GGUF/resolve/main/google_gemma-3-4b-it-Q4_K_M.gguf',
    mmprojFilename: 'mmproj-google_gemma-3-4b-it-f16.gguf',
    mmprojUrl: 'https://huggingface.co/bartowski/google_gemma-3-4b-it-GGUF/resolve/main/mmproj-google_gemma-3-4b-it-f16.gguf',
    downloadGb: 2.5,
    ramOrVramGb: 3.8,
    supportsVision: true,
    ctxSize: 8192,
    estimatedTokPerSec: '35–65 tok/s',
    notes: 'Extra-light vision model that leaves extra VRAM headroom while gaming.',
    pros: ['Smallest vision-capable download (2.5 GB)', 'Very fast and leaves more VRAM free for games'],
    cons: ['Older generation than Gemma 4 E2B', 'Less nuanced personality on long chats'],
  },
  {
    id: 'qwen3-4b',
    name: 'Qwen3 4B',
    ollamaTag: 'qwen3:4b',
    ggufFilename: 'Qwen_Qwen3-4B-Q4_K_M.gguf',
    ggufUrl: 'https://huggingface.co/bartowski/Qwen_Qwen3-4B-GGUF/resolve/main/Qwen_Qwen3-4B-Q4_K_M.gguf',
    downloadGb: 2.5,
    ramOrVramGb: 3.5,
    supportsVision: false,
    ctxSize: 8192,
    estimatedTokPerSec: '35–70 tok/s',
    notes: 'Fast text-only model with strong instruction following and low VRAM overhead.',
    pros: ['No vision projector overhead — great for 4 GB cards', 'Sharp reasoning and module callouts at high speed'],
    cons: ['Text-only (no Screen Look vision)', 'Less playful tone than Gemma models'],
  },
  {
    id: 'huihui-qwen3.5-4b-abliterated',
    name: 'Qwen3.5 4B Abliterated',
    ollamaTag: 'huihui_ai/qwen3.5-abliterated:4b',
    ggufFilename: 'Huihui-Qwen3.5-4B-abliterated.Q4_K_M.gguf',
    ggufUrl: 'https://huggingface.co/mradermacher/Huihui-Qwen3.5-4B-abliterated-GGUF/resolve/main/Huihui-Qwen3.5-4B-abliterated.Q4_K_M.gguf',
    mmprojFilename: 'mmproj-Huihui-Qwen3.5-4B-abliterated-Q8_0.gguf',
    mmprojUrl: 'https://huggingface.co/mradermacher/Huihui-Qwen3.5-4B-abliterated-GGUF/resolve/main/Huihui-Qwen3.5-4B-abliterated.mmproj-Q8_0.gguf',
    downloadGb: 2.7,
    ramOrVramGb: 4.0,
    supportsVision: true,
    uncensored: true,
    ctxSize: 8192,
    estimatedTokPerSec: '30–60 tok/s',
    notes: 'Popular refusal-removed Qwen3.5 4B with native vision in a 4–6 GB VRAM budget.',
    pros: ['Avoids false refusals in character roleplay + Screen Look vision', 'Compact 2.7 GB download fits 4–6 GB GPUs'],
    cons: ['Less nuanced than 9B–12B uncensored models', 'Slightly looser tool/format adherence'],
  },
];

const MODERATE_GPU_MODELS: readonly HardwareModelOption[] = [
  GEMMA4_E4B,
  GEMMA4_E2B,
  {
    id: 'qwen3.5-9b',
    name: 'Qwen3.5 9B',
    ollamaTag: 'qwen3.5:9b',
    ggufFilename: 'Qwen3.5-9B-Q4_K_M.gguf',
    ggufUrl: 'https://huggingface.co/bartowski/Qwen_Qwen3.5-9B-GGUF/resolve/main/Qwen_Qwen3.5-9B-Q4_K_M.gguf',
    mmprojFilename: 'mmproj-Qwen_Qwen3.5-9B-f16.gguf',
    mmprojUrl: 'https://huggingface.co/bartowski/Qwen_Qwen3.5-9B-GGUF/resolve/main/mmproj-Qwen_Qwen3.5-9B-f16.gguf',
    downloadGb: 6.0,
    ramOrVramGb: 7.5,
    supportsVision: true,
    ctxSize: 8192,
    estimatedTokPerSec: '35–80 tok/s',
    notes: 'Top community pick for 8–12 GB GPUs: stronger reasoning, coding, and Screen Look vision.',
    pros: ['Major step up in intelligence, coding, and module advice', 'Includes native Screen Look vision'],
    cons: ['Tight fit on 8 GB cards while running heavy 3D games', 'Slightly slower than Gemma 4 E4B'],
  },
  {
    id: 'gemma4-12b',
    name: 'Gemma 4 12B',
    ollamaTag: 'gemma4:12b',
    ggufFilename: 'gemma-4-12b-it-Q4_K_M.gguf',
    ggufUrl: 'https://huggingface.co/unsloth/gemma-4-12b-it-GGUF/resolve/main/gemma-4-12b-it-Q4_K_M.gguf',
    mmprojFilename: 'mmproj-gemma-4-12b-it-f16.gguf',
    mmprojUrl: 'https://huggingface.co/unsloth/gemma-4-12b-it-GGUF/resolve/main/mmproj-F16.gguf',
    downloadGb: 6.6,
    ramOrVramGb: 9.0,
    supportsVision: true,
    ctxSize: 8192,
    estimatedTokPerSec: '30–65 tok/s',
    notes: 'Rich multimodal quality tailored for 12 GB GPUs (RTX 3060 12GB / 4070) and 16 GB Macs.',
    pros: ['Noticeable jump in writing quality + tiny 160 MB vision projector', 'Excellent context efficiency and character consistency'],
    cons: ['Too tight for 8 GB VRAM cards (best on 12 GB+)', 'Slower than E4B on mid-range GPUs'],
  },
  {
    id: 'llama3.1-8b',
    name: 'Llama 3.1 8B',
    ollamaTag: 'llama3.1:8b',
    ggufFilename: 'Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf',
    ggufUrl: 'https://huggingface.co/bartowski/Meta-Llama-3.1-8B-Instruct-GGUF/resolve/main/Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf',
    downloadGb: 4.6,
    ramOrVramGb: 5.8,
    supportsVision: false,
    ctxSize: 8192,
    estimatedTokPerSec: '55–110 tok/s',
    notes: 'Classic conversational companion favorite with low VRAM usage and relaxed tone.',
    pros: ['Fast, natural chat style with fewer rigid refusals', 'Small 4.6 GB footprint leaves extra VRAM while gaming'],
    cons: ['Text-only (no Screen Look vision)', 'Older architecture than Qwen3.5 and Gemma 4'],
  },
  {
    id: 'huihui-qwen3.5-9b-abliterated',
    name: 'Qwen3.5 9B Abliterated',
    ollamaTag: 'huihui_ai/qwen3.5-abliterated:9b',
    ggufFilename: 'Huihui-Qwen3.5-9B-abliterated.Q4_K_M.gguf',
    ggufUrl: 'https://huggingface.co/mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF/resolve/main/Huihui-Qwen3.5-9B-abliterated.Q4_K_M.gguf',
    mmprojFilename: 'mmproj-Huihui-Qwen3.5-9B-abliterated-Q8_0.gguf',
    mmprojUrl: 'https://huggingface.co/mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF/resolve/main/Huihui-Qwen3.5-9B-abliterated.mmproj-Q8_0.gguf',
    downloadGb: 5.6,
    ramOrVramGb: 7.5,
    supportsVision: true,
    uncensored: true,
    ctxSize: 8192,
    estimatedTokPerSec: '35–80 tok/s',
    notes: 'Most-downloaded 8–12 GB abliterated model: strong reasoning, roleplay, and vision.',
    pros: ['Zero preachy refusals with strong Qwen3.5 intelligence + vision', 'Fits 8–12 GB GPUs cleanly'],
    cons: ['Tight alongside heavy 3D games on 8 GB VRAM', 'Slightly looser strict formatting'],
  },
  {
    id: 'gemma4-12b-abliterated',
    name: 'Gemma 4 12B Abliterated',
    ollamaTag: 'gemma4:12b-abliterated',
    ggufFilename: 'gemma-4-12b-heretic-Q4_K_M.gguf',
    ggufUrl: 'https://huggingface.co/culturerevolt/gemma-4-12b-heretic-abliterated-GGUF/resolve/main/gemma-4-12b-heretic-Q4_K_M.gguf',
    mmprojFilename: 'mmproj-gemma-4-12b-heretic-f16.gguf',
    mmprojUrl: 'https://huggingface.co/culturerevolt/gemma-4-12b-heretic-abliterated-GGUF/resolve/main/gemma-4-12b-heretic-mmproj-f16.gguf',
    downloadGb: 7.4,
    ramOrVramGb: 9.2,
    supportsVision: true,
    uncensored: true,
    ctxSize: 8192,
    estimatedTokPerSec: '30–65 tok/s',
    notes: 'Expressive, unfiltered Gemma 4 12B Heretic build with tiny 180 MB vision projector.',
    pros: ['Rich, warm character roleplay without refusals + vision', 'Great fit for 12 GB GPUs and 16 GB Macs'],
    cons: ['Too tight for 8 GB VRAM cards', 'Larger 7.4 GB download'],
  },
];

const STRONG_GPU_MODELS: readonly HardwareModelOption[] = [
  GEMMA4_E4B,
  {
    id: 'gemma4-26b-moe',
    name: 'Gemma 4 26B MoE',
    ollamaTag: 'gemma4:26b',
    ggufFilename: 'gemma-4-26b-a4b-it-Q4_K_M.gguf',
    ggufUrl: 'https://huggingface.co/bartowski/google_gemma-4-26B-A4B-it-GGUF/resolve/main/google_gemma-4-26B-A4B-it-Q4_K_M.gguf',
    mmprojFilename: 'mmproj-google_gemma-4-26B-A4B-it-f16.gguf',
    mmprojUrl: 'https://huggingface.co/bartowski/google_gemma-4-26B-A4B-it-GGUF/resolve/main/mmproj-google_gemma-4-26B-A4B-it-f16.gguf',
    downloadGb: 15.0,
    ramOrVramGb: 16.5,
    supportsVision: true,
    isMoE: true,
    ctxSize: 16384,
    estimatedTokPerSec: '90–170 tok/s',
    notes: 'Mixture-of-Experts (3.8B active): near-cloud roleplay quality at blazing speed + vision.',
    pros: ['Very fast MoE generation with rich personality and vision', 'Fits 16–24 GB GPUs and 32 GB Apple Silicon'],
    cons: ['15 GB download (+1.2 GB vision projector)', 'Tight on 16 GB cards if running heavy games simultaneously'],
  },
  {
    id: 'gpt-oss-20b',
    name: 'gpt-oss-20b',
    ollamaTag: 'gpt-oss:20b',
    ggufFilename: 'gpt-oss-20b-MXFP4.gguf',
    ggufUrl: 'https://huggingface.co/ggml-org/gpt-oss-20b-GGUF/resolve/main/gpt-oss-20b-MXFP4.gguf',
    downloadGb: 11.3,
    ramOrVramGb: 13.5,
    supportsVision: false,
    isMoE: true,
    ctxSize: 16384,
    estimatedTokPerSec: '100–180 tok/s',
    notes: 'OpenAI’s open MXFP4 MoE built to fit 16 GB VRAM cleanly with strong reasoning & tools.',
    pros: ['Comfortably fits 16 GB cards with fast MoE throughput', 'Excels at reasoning, structured modules, and coding help'],
    cons: ['Text-only (no Screen Look vision)', 'More analytical tone than Gemma 4'],
  },
  {
    id: 'qwen3.8-27b',
    name: 'Qwen3.8 27B',
    ollamaTag: 'qwen3.8:27b',
    ggufFilename: 'Qwen3.8-27B-UD-Q4_K_M.gguf',
    ggufUrl: 'https://huggingface.co/unsloth/Qwen3.8-27B-GGUF/resolve/main/Qwen3.8-27B-UD-Q4_K_M.gguf',
    mmprojFilename: 'mmproj-Qwen3.8-27B-f16.gguf',
    mmprojUrl: 'https://huggingface.co/unsloth/Qwen3.8-27B-GGUF/resolve/main/mmproj-F16.gguf',
    downloadGb: 15.4,
    ramOrVramGb: 19.0,
    supportsVision: true,
    ctxSize: 16384,
    estimatedTokPerSec: '40–75 tok/s',
    notes: 'Workhorse 24 GB dense model — top all-rounder for chat, coding, agents, and vision.',
    pros: ['Outstanding dense quality across chat, coding, and Screen Look', 'Community gold standard for RTX 3090 / 4090 (24 GB)'],
    cons: ['Dense 27B generates slower than MoE options', 'Wants 20–24 GB VRAM'],
  },
  {
    id: 'qwen3.6-35b-a3b',
    name: 'Qwen3.6 35B-A3B',
    ollamaTag: 'qwen3.6:35b-a3b',
    ggufFilename: 'Qwen3.6-35B-A3B-UD-Q4_K_M.gguf',
    ggufUrl: 'https://huggingface.co/unsloth/Qwen3.6-35B-A3B-GGUF/resolve/main/Qwen3.6-35B-A3B-UD-Q4_K_M.gguf',
    mmprojFilename: 'mmproj-Qwen3.6-35B-A3B-f16.gguf',
    mmprojUrl: 'https://huggingface.co/unsloth/Qwen3.6-35B-A3B-GGUF/resolve/main/mmproj-F16.gguf',
    downloadGb: 20.6,
    ramOrVramGb: 23.0,
    supportsVision: true,
    isMoE: true,
    ctxSize: 16384,
    estimatedTokPerSec: '95–175 tok/s',
    notes: 'High-speed 3B-active MoE with vision — feels instant on 24 GB+ GPUs.',
    pros: ['Much faster than dense 27B models with only 3B active params', 'Strong general quality + Screen Look vision in a single file'],
    cons: ['Large 20.6 GB download', 'Requires 24 GB+ VRAM or 32 GB+ unified memory'],
  },
  {
    id: 'qwen4-35b-a3b',
    name: 'Qwen4 35B-A3B',
    ollamaTag: 'qwen4:35b-a3b',
    ggufFilename: 'Qwen4-35B-A3B-UD-Q4_K_M-00001-of-00002.gguf',
    ggufUrl: 'https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/main/UD-Q4_K_M/Qwen4-35B-A3B-UD-Q4_K_M-00001-of-00002.gguf',
    extraShards: [
      {
        filename: 'Qwen4-35B-A3B-UD-Q4_K_M-00002-of-00002.gguf',
        url: 'https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/main/UD-Q4_K_M/Qwen4-35B-A3B-UD-Q4_K_M-00002-of-00002.gguf',
      },
    ],
    mmprojFilename: 'mmproj-Qwen4-35B-A3B-f16.gguf',
    mmprojUrl: 'https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/main/mmproj-F16.gguf',
    downloadGb: 32.8,
    ramOrVramGb: 28.0,
    supportsVision: true,
    isMoE: true,
    ctxSize: 16384,
    estimatedTokPerSec: '85–165 tok/s',
    notes: 'Flagship next-gen 3B-active MoE for 32 GB+ GPUs (RTX 5090) and high-RAM Macs.',
    pros: ['Highest local intelligence for chat, agents, coding, and vision', 'Fast 3B-active MoE; 10.7 GB engram shard can offload to RAM'],
    cons: ['Very large 32.8 GB two-part download', 'Best on 32 GB+ VRAM or 48 GB+ Apple Silicon'],
  },
  {
    id: 'huihui-gemma4-26b-abliterated',
    name: 'Gemma 4 26B MoE Abliterated',
    ollamaTag: 'huihui_ai/gemma4-abliterated:26b',
    ggufFilename: 'Huihui-gemma-4-26B-A4B-it-abliterated-UD-Q4_K_M.gguf',
    ggufUrl: 'https://huggingface.co/groxaxo/Huihui-gemma-4-26B-A4B-it-abliterated-GGUF/resolve/main/gemma-4-26B-A4B-it-UD-Q4_K_M.gguf',
    mmprojFilename: 'mmproj-Huihui-gemma-4-26B-A4B-abliterated-F16.gguf',
    mmprojUrl: 'https://huggingface.co/groxaxo/Huihui-gemma-4-26B-A4B-it-abliterated-GGUF/resolve/main/mmproj-F16.gguf',
    downloadGb: 16.9,
    ramOrVramGb: 18.0,
    supportsVision: true,
    isMoE: true,
    uncensored: true,
    ctxSize: 16384,
    estimatedTokPerSec: '90–170 tok/s',
    notes: 'Refusal-removed Gemma 4 26B MoE: fast, expressive unfiltered roleplay + vision.',
    pros: ['Blazing fast MoE roleplay with zero false refusals + vision', 'Great fit for 20–24 GB GPUs and 32 GB Macs'],
    cons: ['16.9 GB download (+1.2 GB vision projector)', 'Tight on 16 GB cards while gaming'],
  },
  {
    id: 'qwen4-35b-a3b-abliterated',
    name: 'Qwen4 35B-A3B Abliterated',
    ollamaTag: 'huihui_ai/qwen4-abliterated:35b-a3b',
    ggufFilename: 'Qwen4-35B-A3B-abliterated-UD-Q4_K_M-00001-of-00002.gguf',
    ggufUrl: 'https://huggingface.co/SC117/Qwen4-35B-A3B-abliterated-UD-GGUF/resolve/main/UD-Q4_K_M/Qwen4-35B-A3B-abliterated-UD-Q4_K_M-00001-of-00002.gguf',
    extraShards: [
      {
        filename: 'Qwen4-35B-A3B-abliterated-UD-Q4_K_M-00002-of-00002.gguf',
        url: 'https://huggingface.co/SC117/Qwen4-35B-A3B-abliterated-UD-GGUF/resolve/main/UD-Q4_K_M/Qwen4-35B-A3B-abliterated-UD-Q4_K_M-00002-of-00002.gguf',
      },
    ],
    mmprojFilename: 'mmproj-Qwen4-35B-A3B-abliterated-BF16.gguf',
    mmprojUrl: 'https://huggingface.co/SC117/Qwen4-35B-A3B-abliterated-UD-GGUF/resolve/main/mmproj-BF16.gguf',
    downloadGb: 35.2,
    ramOrVramGb: 29.0,
    supportsVision: true,
    isMoE: true,
    uncensored: true,
    ctxSize: 16384,
    estimatedTokPerSec: '85–165 tok/s',
    notes: 'Flagship refusal-removed Qwen4 MoE (7M+ HF downloads) for 32 GB+ GPUs and high-RAM Macs.',
    pros: ['Top-tier unfiltered intelligence, coding, and Screen Look vision', 'Fast 3B-active MoE generation'],
    cons: ['Large 35.2 GB two-part download', 'Best on 32 GB+ VRAM or 48 GB+ Apple Silicon'],
  },
];

export const HARDWARE_TIERS: readonly HardwareTierSpec[] = [
  {
    id: 'no_gpu',
    label: 'No GPU (CPU)',
    badge: 'Lite',
    hardwareHint: 'CPU-only, integrated graphics, or under 4 GB VRAM (8–16 GB RAM)',
    primary: NO_GPU_MODELS[0]!,
    alternative: NO_GPU_MODELS.find((m) => m.id === 'llama3.2-3b')!,
    models: NO_GPU_MODELS,
    estimatedTokPerSec: '10–35 tok/s',
    recommendedForGames: true,
  },
  {
    id: 'weak_gpu',
    label: 'Weak GPU',
    badge: 'Compact',
    hardwareHint: '4–6 GB VRAM (GTX 1650/1660, RTX 2060/3050) or 8 GB Apple Silicon',
    primary: WEAK_GPU_MODELS[0]!,
    alternative: WEAK_GPU_MODELS[1]!,
    models: WEAK_GPU_MODELS,
    estimatedTokPerSec: '25–65 tok/s',
    recommendedForGames: true,
  },
  {
    id: 'moderate_gpu',
    label: 'Moderate GPU',
    badge: 'Balanced',
    hardwareHint: '8–12 GB VRAM (RTX 3060/4060/4070, RX 6600/7600) or 16 GB Apple Silicon',
    primary: MODERATE_GPU_MODELS[0]!,
    alternative: MODERATE_GPU_MODELS.find((m) => m.id === 'qwen3.5-9b')!,
    models: MODERATE_GPU_MODELS,
    estimatedTokPerSec: '35–105 tok/s',
    recommendedForGames: false,
  },
  {
    id: 'strong_gpu',
    label: 'Strong GPU',
    badge: 'Pro',
    hardwareHint: '16–32+ GB VRAM (RTX 4080/4090/5070 Ti/5090) or 32+ GB Apple Silicon',
    primary: STRONG_GPU_MODELS[0]!,
    alternative: STRONG_GPU_MODELS[1]!,
    models: STRONG_GPU_MODELS,
    estimatedTokPerSec: '75–180 tok/s',
    recommendedForGames: false,
  },
];

export function tierSpec(id: HardwareTierId): HardwareTierSpec {
  return HARDWARE_TIERS.find((t) => t.id === id) ?? HARDWARE_TIERS[0]!;
}

/** Returns every curated model option once, although some are listed in several hardware tiers. */
export function allModelOptions(): HardwareModelOption[] {
  const byId = new Map<string, HardwareModelOption>([GEMMA4_E2B, GEMMA4_E4B].map((m) => [m.id, m]));
  for (const model of HARDWARE_TIERS.flatMap((tier) => tier.models)) {
    if (!byId.has(model.id)) byId.set(model.id, model);
  }
  return [...byId.values()];
}

/** Looks up a curated model option by its stable catalog ID. */
export function findModelOptionById(modelId: string): HardwareModelOption | undefined {
  const clean = modelId.trim().toLowerCase();
  if (!clean) return undefined;
  return allModelOptions().find((opt) => opt.id.toLowerCase() === clean);
}

/** Resolves the selected model inside a tier from an optional `modelId` or legacy `useAlternative` flag. */
export function resolveTierModel(
  tier: HardwareTierSpec,
  modelId?: string,
  useAlternative?: boolean,
): HardwareModelOption {
  if (modelId) {
    const clean = modelId.trim().toLowerCase();
    const inTier = tier.models.find((m) => m.id.toLowerCase() === clean);
    if (inTier) return inTier;
    const anyTier = findModelOptionById(clean);
    if (anyTier) return anyTier;
  }
  return useAlternative ? tier.alternative : tier.primary;
}

/** Finds a catalog model entry matching an installed GGUF filename (either local or upstream Hugging Face basename). */
export function findModelOptionByGguf(ggufFilename: string): HardwareModelOption | undefined {
  const base = ggufFilename.split(/[\\/]/).pop()?.trim().toLowerCase() ?? '';
  if (!base) return undefined;
  for (const opt of allModelOptions()) {
    const localName = opt.ggufFilename.toLowerCase();
    const urlName = opt.ggufUrl.split('/').pop()?.toLowerCase() ?? '';
    if (base === localName || (urlName && base === urlName)) return opt;
  }
  return undefined;
}

export function isHardwareTierId(value: unknown): value is HardwareTierId {
  return value === 'no_gpu' || value === 'weak_gpu' || value === 'moderate_gpu' || value === 'strong_gpu';
}

function detectVendor(gpuName: string, unifiedApple: boolean): HardwareProfile['gpuVendor'] {
  if (unifiedApple) return 'apple';
  const low = gpuName.trim().toLowerCase();
  if (!low || low === 'none' || /microsoft basic render|llvmpipe|swiftshader/.test(low)) return 'none';
  if (/nvidia|geforce|rtx|gtx|quadro|tesla/.test(low)) return 'nvidia';
  if (/amd|radeon|rx\s*\d|firepro/.test(low)) return 'amd';
  if (/intel|arc\b|iris|uhd|hd graphics/.test(low)) return 'intel';
  if (/apple|m1|m2|m3|m4|m5/.test(low)) return 'apple';
  return 'unknown';
}

export interface RawHardwareInput {
  platform: string;
  arch: string;
  cpuModel: string;
  cpuCores: number;
  ramGb: number;
  gpuName: string;
  vramGb: number;
  freeDiskGb: number;
}

/**
 * Classifies raw hardware measurements into a HardwareProfile and selects the
 * safest recommended tier after reserving ~1.5 GB for the Three.js avatar,
 * OS, and CPU speech models (Whisper + Pocket TTS).
 */
export function classifyHardware(raw: RawHardwareInput): HardwareProfile {
  const ramGb = Math.max(0, Math.round(raw.ramGb * 10) / 10);
  const freeDiskGb = Math.max(0, Math.round(raw.freeDiskGb * 10) / 10);
  const cpuCores = Math.max(1, Math.round(raw.cpuCores));
  const unifiedMemory = raw.platform === 'darwin' && raw.arch === 'arm64';
  const gpuVendor = detectVendor(raw.gpuName, unifiedMemory);
  const gpuName = raw.gpuName.trim() || (unifiedMemory ? 'Apple Silicon GPU' : 'Integrated / CPU');

  // Apple Silicon shares unified memory; ~65% is safely usable by Metal alongside OS + app.
  const effectiveVramGb = unifiedMemory
    ? Math.round(ramGb * 0.65 * 10) / 10
    : gpuVendor === 'none'
      ? 0
      : Math.max(0, Math.round(raw.vramGb * 10) / 10);

  let recommendedTier: HardwareTierId;
  if (effectiveVramGb >= 15.5) {
    recommendedTier = 'strong_gpu';
  } else if (effectiveVramGb >= 7.5) {
    recommendedTier = 'moderate_gpu';
  } else if (effectiveVramGb >= 4) {
    recommendedTier = 'weak_gpu';
  } else {
    recommendedTier = 'no_gpu';
  }

  // Clamp down if system RAM or disk space is tight.
  if (recommendedTier === 'strong_gpu' && ramGb > 0 && ramGb < 16) recommendedTier = 'moderate_gpu';
  if (recommendedTier === 'strong_gpu' && freeDiskGb > 0 && freeDiskGb < 18) recommendedTier = 'moderate_gpu';

  const gpuPart = unifiedMemory
    ? `${gpuName} (${ramGb} GB unified)`
    : gpuVendor === 'none' || effectiveVramGb <= 0
      ? `CPU only (${cpuCores} cores)`
      : `${gpuName} (${effectiveVramGb} GB VRAM)`;
  const ramPart = unifiedMemory ? '' : ` · ${ramGb} GB RAM`;
  const summary = `${gpuPart}${ramPart}`;

  return {
    platform: raw.platform,
    arch: raw.arch,
    cpuModel: raw.cpuModel.trim() || 'Unknown CPU',
    cpuCores,
    ramGb,
    gpuName,
    gpuVendor,
    vramGb: effectiveVramGb,
    unifiedMemory,
    freeDiskGb,
    recommendedTier,
    summary,
  };
}

export interface ModelRecommendation {
  modelId: string;
  /** What to pick instead when a game needs the graphics card, if that differs. */
  gamingModelId: string;
  /** One sentence for the person. */
  reason: string;
}

/** Free disk space to leave alone after a download, in GB. */
const DISK_RESERVE_GB = 2;
/** Both Gemma 4 picture readers are about 1 GB, on top of `downloadGb`. */
const PICTURE_READER_GB = 1;
/** Below this, Gemma 4 E2B and Windows do not fit in memory together. */
const MIN_RAM_FOR_E2B_GB = 6;
/** Below this, a game and Gemma 4 E4B compete for graphics memory. */
const ROOMY_VRAM_GB = 12;

/**
 * The model to suggest for a PC, from the runs in `bench/`. Zero memory or disk
 * means it could not be read, and is not held against the PC.
 */
export function recommendModel(
  hardware: Pick<HardwareProfile, 'recommendedTier' | 'ramGb' | 'vramGb' | 'freeDiskGb'>,
): ModelRecommendation {
  const { recommendedTier, ramGb, vramGb, freeDiskGb } = hardware;
  const fits = (model: HardwareModelOption): boolean =>
    freeDiskGb <= 0 || freeDiskGb >= model.downloadGb + PICTURE_READER_GB + DISK_RESERVE_GB;
  const small = (reason: string): ModelRecommendation => ({ modelId: 'llama3.2-3b', gamingModelId: 'llama3.2-3b', reason });

  if (!fits(GEMMA4_E2B)) {
    return small('Llama 3.2 3B fits the free space on this PC. It is text only, so it cannot look at your screen.');
  }
  const onCard = recommendedTier !== 'no_gpu';
  if (!onCard && ramGb > 0 && ramGb < MIN_RAM_FOR_E2B_GB) {
    return small('Llama 3.2 3B fits the memory on this PC. It is text only, so it cannot look at your screen.');
  }
  const e2b = { modelId: GEMMA4_E2B.id, gamingModelId: GEMMA4_E2B.id };
  if (!onCard) return { ...e2b, reason: 'Gemma 4 E2B runs without a graphics card and can look at your screen.' };
  if (recommendedTier === 'weak_gpu') return { ...e2b, reason: 'Gemma 4 E2B fits your graphics card and can look at your screen.' };
  if (!fits(GEMMA4_E4B)) return { ...e2b, reason: 'Gemma 4 E2B fits the free space on this PC and can look at your screen.' };
  return {
    modelId: GEMMA4_E4B.id,
    gamingModelId: vramGb > 0 && vramGb < ROOMY_VRAM_GB ? GEMMA4_E2B.id : GEMMA4_E4B.id,
    reason: recommendedTier === 'strong_gpu'
      ? 'Gemma 4 E4B is the best model tested with HeySimp so far. Your card can also run the larger ones below.'
      : 'Gemma 4 E4B gave the best answers on a card like yours and can look at your screen.',
  };
}

const ABBREVIATIONS = /(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e)\.$/i;

/**
 * Splits a streaming LLM token buffer into natural speakable chunks so Pocket TTS
 * can synthesize sentence 1 while sentence 2 is still streaming.
 */
export function splitSpeakableSentences(buffer: string, flush = false): { sentences: string[]; remainder: string } {
  const sentences: string[] = [];
  let rest = buffer;

  for (;;) {
    const trimmedStart = rest.replace(/^\s+/, '');
    if (!trimmedStart) {
      rest = '';
      break;
    }

    // Check for paragraph/newline break first.
    const nl = trimmedStart.indexOf('\n');
    let cut = -1;

    // Look for sentence-ending punctuation followed by whitespace or end-of-flush.
    const punctRe = /([.!?…]+)(?=\s|$)/g;
    let match: RegExpExecArray | null;
    while ((match = punctRe.exec(trimmedStart)) !== null) {
      const end = match.index + match[0].length;
      const candidate = trimmedStart.slice(0, end).trim();
      if (ABBREVIATIONS.test(candidate)) continue;
      // Only break inside streaming mode when followed by whitespace (not mid-ellipsis/decimal).
      if (!flush && end >= trimmedStart.length) break;
      // Avoid ultra-short fragments unless flush or followed by newline.
      if (candidate.length < 18 && !flush && trimmedStart.length < 48) continue;
      cut = end;
      break;
    }

    if (nl !== -1 && (cut === -1 || nl < cut)) {
      const candidate = trimmedStart.slice(0, nl).trim();
      if (candidate) sentences.push(candidate);
      rest = trimmedStart.slice(nl + 1);
      continue;
    }

    if (cut !== -1) {
      const candidate = trimmedStart.slice(0, cut).trim();
      if (candidate) sentences.push(candidate);
      rest = trimmedStart.slice(cut);
      continue;
    }

    // Soft-split very long clauses without terminal punctuation at a comma/semicolon/dash.
    if (trimmedStart.length >= 180) {
      const windowSlice = trimmedStart.slice(0, 180);
      const pause = Math.max(windowSlice.lastIndexOf(', '), windowSlice.lastIndexOf('; '), windowSlice.lastIndexOf(' — '), windowSlice.lastIndexOf(' - '));
      const splitAt = pause >= 60 ? pause + 1 : windowSlice.lastIndexOf(' ');
      if (splitAt >= 40) {
        const candidate = trimmedStart.slice(0, splitAt).trim();
        if (candidate) sentences.push(candidate);
        rest = trimmedStart.slice(splitAt);
        continue;
      }
    }

    rest = trimmedStart;
    break;
  }

  if (flush && rest.trim()) {
    sentences.push(rest.trim());
    rest = '';
  }

  return { sentences, remainder: rest };
}
