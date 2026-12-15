# Open Companion for Windows x64

On the [HeySimp download page](https://heysimp.ai/download), find **Open Companion**
and choose **Download preview ZIP**. The [direct Windows x64 download](https://heysimp.ai/get/windows-companion)
requires no sign-in. Choose **Extract All** in File Explorer.
Open the extracted folder and double-click **HeySimp.exe**. Keep its neighboring
files in place. See the [offline walkthrough](windows-quickstart.txt) for the
two sample replays, profile location and limitations. This build is unsigned
by HeySimp and has no installer or updater.

## Rebuild on Linux x64

Use the [Linux build prerequisites](../../docs/open-companion/modules/evidence/candidate/reproduce.md)
and Python 3.9 or later. The cross-packager runs the same Linux bundle inventory
checks as the Linux packager. It discards the X11 extension, keeps the application
manifest and checks the digest of every remaining application file. Supply the
original Electron 43.7.6 Windows x64 release ZIP, whose SHA-256 is pinned from
the checksums in the locked Electron npm package. No network requests are made by
the packager.

From `companion/` with dependencies already installed, set `runtime` to that ZIP.

```sh
npm run typecheck
npm run build
python3 -B packaging/test_windows.py
work=$(mktemp -d)
python3 -B packaging/windows.py "$runtime" "$work/first"
python3 -B packaging/windows.py "$runtime" "$work/second"
cmp "$work/first/HeySimp-Windows-x64.zip" "$work/second/HeySimp-Windows-x64.zip"
(cd "$work/first" && sha256sum -c SHA256SUMS.txt)
```

## Preview 1 verification

The website serves the same ZIP as the GitHub prerelease
`companion-v0.1.0-windows-preview.1`. The website route uses a separate
versioned object in the downloads bucket so the connected Windows, Android
and Linux releases can change independently. For each new preview, verify
the staged ZIP, update the object path in your release hosting server and its
download test, and refresh the size and support notes in your release notes.

Two local builds matched byte for byte. The ZIP contains 94 files and measures
151,415,536 bytes. SHA-256 is
`8cfa41e89d4c93f2231a8f7acff8855b49f0a9a4cf47ef9233ea6ff35ae3480c`.
The executable matches the original x64 Electron binary. The packager verifies
the PE header and each file after compression. The Linux X11 extension and
Electron's default app are absent.

The extracted application matched the verified S5 application except for the
omitted extension. The headless bundle check passed. In a private Linux virtual
display with Electron 43.7.6, the extracted application preserved the test
conversation across rollback and restart, installed both examples, showed the
expected captions on Battlegrounds step 3 and Cooking step 4, and stopped both
overlays. Tests used a synthetic profile and muted audio.

The Windows executable has not been run on a Windows device. Before wider use,
verify first launch, overlay input and placement, both replays, Stop, file
import and persistence after restarting on Windows x64. This build does not
enable live game assistance or change the production release decisions.
