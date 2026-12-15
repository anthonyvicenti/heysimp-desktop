"""Build a portable Windows x64 preview from the reviewed desktop bundle on Linux."""
import argparse
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import struct
import subprocess
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED


ROOT = Path(__file__).resolve().parents[1]
NAME = 'HeySimp-Windows-x64'
RUNTIME_SHA256 = '2ae572a87778952c472c2e66a8dc9c7c137c6f6cfcd7b6236d30fa46f2d661ac'


def digest(stream):
  checksum = sha256()
  for block in iter(lambda: stream.read(1024 * 1024), b''):
    checksum.update(block)
  return checksum.hexdigest()


def check_runtime(stream):
  if digest(stream) != RUNTIME_SHA256:
    raise ValueError('Expected the pinned Electron 43.7.6 Windows x64 ZIP')


def check_executable(stream):
  header = stream.read(4096)
  if len(header) < 64 or header[:2] != b'MZ':
    raise ValueError('Missing Windows executable header')
  offset = struct.unpack_from('<I', header, 0x3c)[0]
  if header[offset:offset+6] != b'PE\0\0\x64\x86':
    raise ValueError('Expected PE x86-64')


def app_files():
  # Reuse the desktop allowlist, policy checks, preload pins and package manifest.
  script = """
    import { inventory, app } from './packaging/inventory.ts'
    const { manifest, info } = await inventory()
    const files = info.files.filter(f => f.path.startsWith(app + '/'))
    console.log(JSON.stringify({ manifest, files, electron: info.electron }))
  """
  info = json.loads(subprocess.check_output(
    ['node', '--input-type=module', '--eval', script], cwd=ROOT))
  files = {}
  for entry in info['files']:
    path = entry['path']
    if path == 'resources/app/dist/overlay-input.node':
      continue  # X11 only. The overlay falls back to ordinary window input.
    if path == 'resources/app/package.json':
      data = info['manifest'].encode()
    else:
      data = (ROOT / path.removeprefix('resources/app/')).read_bytes()
    if sha256(data).hexdigest() != entry['sha256']:
      raise ValueError('Application file changed during packaging: ' + path)
    files[path] = data
  files['START-HERE.txt'] = (ROOT / 'packaging/windows-quickstart.txt').read_bytes()
  return info['electron'], files


def write_archive(archive, runtime, files):
  expected = {}
  with ZipFile(archive, 'x', compression=ZIP_DEFLATED) as target:
    def add(path, source):
      name = NAME + '/' + path
      if name in expected:
        raise ValueError('Duplicate file: ' + name)
      entry = ZipInfo(name)  # Fixed timestamp, independent of the local checkout.
      entry.compress_type = ZIP_DEFLATED
      with target.open(entry, 'w') as dest:
        checksum = sha256()
        for block in iter(lambda: source.read(1024 * 1024), b''):
          checksum.update(block)
          dest.write(block)
        expected[name] = checksum.hexdigest()

    for path in sorted(runtime.namelist()):
      if path == 'resources/default_app.asar' or path.endswith('/'):
        continue
      with runtime.open(path) as source:
        add('HeySimp.exe' if path == 'electron.exe' else path, source)
    for path, data in sorted(files.items()):
      add(path, BytesIO(data))
  return expected


def verify(archive, expected):
  with ZipFile(archive) as result:
    if sorted(result.namelist()) != sorted(expected):
      raise ValueError('Unexpected archive contents')
    with result.open(NAME + '/HeySimp.exe') as exe:
      check_executable(exe)
    for path, checksum in expected.items():
      with result.open(path) as source:
        if digest(source) != checksum:
          raise ValueError('Archive mismatch: ' + path)


def build(runtime_path, output):
  output = output.resolve()
  markers = (parent / '.git' for parent in (output, *output.parents))
  if any(git.is_file() or (git / 'HEAD').exists() for git in markers):
    raise ValueError('Keep release files outside source control')
  archive = output / (NAME + '.zip')
  with runtime_path.open('rb') as stream:
    check_runtime(stream)
    electron, files = app_files()
    with ZipFile(stream) as runtime:
      if runtime.read('version').decode() != electron:
        raise ValueError('Windows and build runtimes differ')
      output.mkdir()
      expected = write_archive(archive, runtime, files)
  verify(archive, expected)
  with archive.open('rb') as stream:
    receipt = digest(stream) + '  ' + archive.name + '\n'
  (output / 'SHA256SUMS.txt').write_text(receipt, encoding='ascii')
  print(receipt, end='')


if __name__ == '__main__':
  parser = argparse.ArgumentParser(description=__doc__)
  parser.add_argument('runtime', type=Path, help='electron-v43.7.6-win32-x64.zip')
  parser.add_argument('output', type=Path, help='New directory outside the checkout')
  args = parser.parse_args()
  build(args.runtime, args.output)
