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

export interface HardwareModelOption {
  id: string;
  name: string;
  ollamaTag: string;
  ggufFilename: string;
  ggufUrl: string;
  /** Companion multimodal projector GGUF required by llama-server for vision models. */
  mmprojFilename?: string;
  mmprojUrl?: string;
  downloadGb: number;
  ramOrVramGb: number;
  supportsVision: boolean;
  ctxSize: number;
  notes: string;
}

export interface HardwareTierSpec {
  id: HardwareTierId;
  label: string;
  badge: string;
  hardwareHint: string;
  primary: HardwareModelOption;
  alternative: HardwareModelOption;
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

export const HARDWARE_TIERS: readonly HardwareTierSpec[] = [
  {
    id: 'no_gpu',
    label: 'No GPU (CPU)',
    badge: 'Lite',
    hardwareHint: 'CPU-only, integrated graphics, or under 4 GB VRAM (8 GB+ RAM)',
    primary: {
      id: 'qwen3.5-2b',
      name: 'Qwen3.5 2B',
      ollamaTag: 'qwen3.5:2b',
      ggufFilename: 'Qwen3.5-2B-Q4_K_M.gguf',
      ggufUrl: 'https://huggingface.co/bartowski/Qwen_Qwen3.5-2B-GGUF/resolve/main/Qwen_Qwen3.5-2B-Q4_K_M.gguf',
      downloadGb: 1.4,
      ramOrVramGb: 2.5,
      supportsVision: false,
      ctxSize: 4096,
      notes: 'Ultra-lightweight and fast on modern CPUs with minimal RAM impact.',
    },
    alternative: {
      id: 'llama3.2-3b',
      name: 'Llama 3.2 3B',
      ollamaTag: 'llama3.2:3b',
      ggufFilename: 'Llama-3.2-3B-Instruct-Q4_K_M.gguf',
      ggufUrl: 'https://huggingface.co/bartowski/Llama-3.2-3B-Instruct-GGUF/resolve/main/Llama-3.2-3B-Instruct-Q4_K_M.gguf',
      downloadGb: 2.0,
      ramOrVramGb: 3.4,
      supportsVision: false,
      ctxSize: 4096,
      notes: 'Natural conversational tone for CPU-only PCs and thin laptops.',
    },
    estimatedTokPerSec: '12–30 tok/s',
    recommendedForGames: true,
  },
  {
    id: 'weak_gpu',
    label: 'Old / Weak GPU',
    badge: 'Compact',
    hardwareHint: '4–6 GB VRAM (GTX 1650/1660, RTX 2060/3050) or 8 GB Apple Silicon',
    primary: {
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
      notes: 'Fits comfortably inside 4–6 GB VRAM alongside the avatar stage.',
    },
    alternative: {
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
      notes: 'Native vision support for offline Screen Look in a compact footprint.',
    },
    estimatedTokPerSec: '25–55 tok/s',
    recommendedForGames: true,
  },
  {
    id: 'moderate_gpu',
    label: 'Moderate GPU',
    badge: 'Balanced',
    hardwareHint: '8–12 GB VRAM (RTX 3060/4060/4070, RX 6600/7600) or 16 GB Apple Silicon',
    primary: {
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
      notes: 'Best daily driver: expressive character voice, native screen vision, fast responses.',
    },
    alternative: {
      id: 'qwen3-8b',
      name: 'Qwen3 8B',
      ollamaTag: 'qwen3:8b',
      ggufFilename: 'Qwen3-8B-Q4_K_M.gguf',
      ggufUrl: 'https://huggingface.co/bartowski/Qwen_Qwen3-8B-GGUF/resolve/main/Qwen_Qwen3-8B-Q4_K_M.gguf',
      downloadGb: 5.0,
      ramOrVramGb: 6.2,
      supportsVision: false,
      ctxSize: 8192,
      notes: 'Strong reasoning and instruction following for modules and coding help.',
    },
    estimatedTokPerSec: '45–95 tok/s',
    recommendedForGames: false,
  },
  {
    id: 'strong_gpu',
    label: 'Strong GPU',
    badge: 'Pro',
    hardwareHint: '16–24+ GB VRAM (RTX 4080/4090/5070 Ti/5090) or 32+ GB Apple Silicon',
    primary: {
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
      ctxSize: 16384,
      notes: 'Mixture-of-Experts (3.8B active): near-cloud roleplay quality at blazing speed + vision.',
    },
    alternative: {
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
      ctxSize: 16384,
      notes: 'Smaller download with generous VRAM headroom while gaming.',
    },
    estimatedTokPerSec: '90–180 tok/s',
    recommendedForGames: false,
  },
];

export function tierSpec(id: HardwareTierId): HardwareTierSpec {
  return HARDWARE_TIERS.find((t) => t.id === id) ?? HARDWARE_TIERS[0]!;
}

/** Finds a catalog model entry matching an installed GGUF filename (either local or upstream Hugging Face basename). */
export function findModelOptionByGguf(ggufFilename: string): HardwareModelOption | undefined {
  const base = ggufFilename.split(/[\\/]/).pop()?.trim().toLowerCase() ?? '';
  if (!base) return undefined;
  for (const tier of HARDWARE_TIERS) {
    for (const opt of [tier.primary, tier.alternative]) {
      const localName = opt.ggufFilename.toLowerCase();
      const urlName = opt.ggufUrl.split('/').pop()?.toLowerCase() ?? '';
      if (base === localName || (urlName && base === urlName)) return opt;
    }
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
