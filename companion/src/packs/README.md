# Read a portable setup or module

Call `parsePack(input)` to inspect either F2 format. Use `parseSetup` or `parseModule` when a specific format is required. Supply raw JSON text or UTF-8 bytes for external files so duplicate keys and file size can be checked. Plain data records from the host also work. Parsers return detached data. Treat all prose as text, including anything that looks like a command.

```ts
const setup = parseSetup(bytes)
const report = compatibility(setup, {
  hostVersion: 1,
  supported: ['writer', 'voice', 'portrait', 'activity'],
  installed: [parseModule(portraitManifest)],
  providers: [{ id: 'local-writer', kind: 'writer' }],
})
```

An invalid document throws `PackError`. Show its `message` for a correction or use `field` to highlight the problem. Examples include `$` for invalid JSON or size, `version` for an unknown revision, `character.pins` for private data, `capabilities[3].start` for an automatic launch, `assets[0]` for a path or script and `installed[1].edition` for a duplicate local edition. Unsupported host versions of otherwise valid manifests produce a report.

## Version 1 limits

- Files and compact validated JSON each fit in `packByteLimit` (256 KiB). Name and creator fields allow 256 UTF-16 units each, character prose allows 16,384 per field. Each setup choice kind may appear once. An empty list is a character alone.
- Public IDs use lowercase ASCII letters, digits, hyphens and dots. `moduleIdentity` combines publisher `example.studio` with module `harbor` or accepts its fully qualified form `example.studio.harbor` under the same publisher. Setups reference this full name, up to 128 characters. Editions such as `1.0` allow 64 characters. Different editions can coexist. A module lists 1–32 positive host versions and at least one capability.
- A module can name up to 256 distinct data files using plain filenames of up to 128 characters. Allowed extensions are JSON, TXT, PNG, JPG, JPEG, GIF, WebP, AVIF and WAV. Validation checks names only. It never opens a file, checks asset content or verifies publisher ownership.

## Compatibility

The inventory defaults to host version 1 with all F2 capabilities supported and nothing installed. The host supplies actual platform support and its trusted inventory. Include a provider language to confirm a voice match. For example, `en-US` satisfies `en`. A module alone cannot declare a language in F2.

| F3 lighthouse inventory or module check | Compatible | Usable | Missing or unsupported |
| --- | --- | --- | --- |
| Empty | No | Iris as a character | Writer, voice, portrait, activity |
| Writer only | Yes | Character and text | Voice, portrait, activity |
| Writer, harbor and match | Yes | Character, text, portrait and external activity option | Voice |
| Same with English voice | Yes | All declared options | None |
| Portrait edition requiring host 2 on host 1 | No | None for that edition | Portrait unsupported |

`compatible` requires all required features. For a setup, `characterOnly` always permits offering a character-only review. For a module the check covers every declared capability against the host. `missing` includes both unavailable and unsupported features. Each feature lists alternatives of the same kind, including any matching options. Different public pack IDs or voice languages remain alternatives. An activity always needs a separate start.

Keep the report local. It may contain provider IDs from the recipient's inventory. It makes no selections, installs, grants, payments or claims about runtime readiness. M2 and the host own review and use.

Run `npm run typecheck` and `npm run test:area -- src/packs` from `companion/`. The A11 preview tests check the optional voice and missing artwork cases. A12 tests reject hooks and report an incompatible edition. The last test traps fetch and recurring discovery, checks F3's zero-effect counters and preserves command-like prose. Installation and recovery are tested separately downstream.

## Version 2 activities

Use `parseDocument(bytes)` when the file might be either version. The original `parsePack`, `parseSetup` and `parseModule` remain v1 only. For activity files use `compileModule(bytes)`. It returns a frozen plan with the qualified identity, normalized public document and derived access. Preserve the original bytes for signature and digest verification. Use `encodeModule(plan.document)` only for new exports. `moduleDiagnostic(error)` maps a thrown PackError to a path and suggested correction.

The portable `moduleSchema` gives editor hints and structural constraints. Always compile too. The compiler checks relationships between reader fields, phase-specific rows, predicates and examples. It accepts the synthetic input plus visual image/window or facts connector options. `moduleCompatibility(plan, availableInputs)` reports missing options separately. Use the activity engine to compare the expected rule IDs with actual decisions.

The sample rows use one slot per visible item. Keep duplicates and use null for an unknown item. Omit unseen rows. Times increase strictly within a run. The default remix policy when omitted is closed. A permitted remix carries a different identity and derivedFrom with qualifiedId, edition and credit. References use the host's `referenceIds` list. No compilation step needs a profile, a model, a clock or a network.
