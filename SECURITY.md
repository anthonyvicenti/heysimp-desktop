# Security Policy

## Trust Boundaries

HeySimp Desktop is designed around strict process and capability isolation:

1. **Renderer / Stage isolation:** Every Electron window (`overlay`, `welcome`, `models`, `studio`, `providers`, `signin`, and the avatar `stage` iframe) runs with `contextIsolation: true`, `nodeIntegration: false`, and strict Content Security Policies blocking arbitrary web requests and inline scripts.
2. **Secret storage:** Account tokens, BYOK provider API keys, and saved voice prints are encrypted at rest with Electron `safeStorage` (OS keychain). When no OS keychain is available, credentials remain in memory only and are never written in plaintext to disk.
3. **Module & connector sandboxing:**
   - `.heymod` archives are purely declarative JSON bundles validated against strict schema and size bounds; they contain no executable code.
   - Installed modules and optional sidecar connectors are verified by SHA-256 on load (fail-closed on mismatch or corruption).
   - Executable connectors require explicit user review and opt-in approval before launch and execute with `safeConnectorEnv`, which scrubs sensitive environment variables (API keys, tokens, cloud credentials) from the child process environment.
4. **Local speech & privacy:** On-device Whisper and sherpa-onnx models are verified against pinned SHA-256 digests. Audio is transcribed locally and never written to disk unless the user explicitly enables Call Notes.

## Supported Versions

Security fixes are applied to the `main` branch and the latest tagged release.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report vulnerabilities privately via **GitHub Security Advisories** ("Report a vulnerability" under the **Security** tab of this repository).

Please include:
- A clear description of the vulnerability and affected component (`desktop/`, `companion/`, or `engine/`)
- Steps to reproduce or a minimal proof of concept
- Potential impact and any suggested remediation

We aim to acknowledge reports within 72 hours and coordinate a fix before public disclosure.
