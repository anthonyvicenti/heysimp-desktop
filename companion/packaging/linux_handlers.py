"""Opt in to Linux module links for one unpacked Open Companion directory."""
import argparse
import os
from pathlib import Path
from shutil import which
import subprocess
from tempfile import NamedTemporaryFile


MIME = 'application/x-heysimp-module'
SCHEME = 'x-scheme-handler/heysimp'
APP = 'org.heysimp.OpenCompanion.desktop'
DEFAULTS = '[Default Applications]'
ADDED = '# Section added by Open Companion\n' + DEFAULTS + '\n'
XML = f"""<?xml version="1.0" encoding="UTF-8"?>
<mime-info xmlns="http://www.freedesktop.org/standards/shared-mime-info">
  <mime-type type="{MIME}">
    <comment>HeySimp activity module</comment>
    <glob pattern="*.heymod"/>
  </mime-type>
</mime-info>
"""


def defaults(original, install):
  """Prepend our ID. On removal drop only that ID, retaining other entries."""
  lines = original.splitlines(keepends=True)
  headers = [i for i, line in enumerate(lines) if line.strip() == DEFAULTS]
  if not headers:
    entries = ''.join(key + '=' + APP + ';\n' for key in (MIME, SCHEME))
    return ADDED + entries + original if install else original
  if len(headers) != 1:
    raise ValueError('Multiple default application sections. Resolve them first.')
  start = headers[0] + 1
  end = next((i for i in range(start, len(lines)) if lines[i].lstrip().startswith('[')), len(lines))
  additions = []
  for key in (MIME, SCHEME):
    found = [i for i in range(start, end) if lines[i].partition('=')[0].strip() == key]
    if len(found) > 1:
      raise ValueError('Duplicate default setting for ' + key)
    if not found:
      if install:
        additions.append(key + '=' + APP + ';\n')
      continue
    index = found[0]
    line = lines[index]
    before, _, after = line.partition('=')
    value = after.rstrip('\r\n')
    rest = ';'.join(item for item in value.split(';') if item.strip() != APP)
    if install:
      rest = APP + ';' + rest
    if install or value != rest:
      lines[index] = before + '=' + rest + after[len(value):] if rest else ''
  if additions and not lines[start - 1].endswith('\n'):
    lines[start - 1] += '\n'
  lines[start:start] = additions
  if not install and original.startswith(ADDED):
    lines[0] = ''
    if not any(line.strip() and not line.lstrip().startswith('#') for line in lines[start:end]):
      lines[1] = ''
  return ''.join(lines)


def replace_settings(path, old, new):
  if old == new:
    return
  with NamedTemporaryFile(dir=path.parent, delete=False) as temp:
    temp.write(new.encode())
  staging = Path(temp.name)
  try:
    if path.is_symlink() or (path.read_bytes() if path.exists() else b'') != old.encode():
      raise ValueError('Default applications changed. Retry after checking them.')
    if not new and old.startswith(ADDED):
      path.unlink()
      return
    if path.exists():
      staging.chmod(path.stat().st_mode & 0o777)
    os.replace(staging, path)
  finally:
    staging.unlink(missing_ok=True)


def change(executable, install):
  if not executable.is_absolute() or executable.name != 'electron' or any(
      char in str(executable) for char in '\n\r\t"$`\\%'):
    raise ValueError('Use an absolute path ending in electron without reserved desktop-entry characters.')
  if install and not (executable.is_file() and os.access(executable, os.X_OK)):
    raise ValueError('The unpacked electron executable is missing or cannot run.')
  data = Path(os.environ.get('XDG_DATA_HOME') or Path.home() / '.local/share')
  config = Path(os.environ.get('XDG_CONFIG_HOME') or Path.home() / '.config')
  if not data.is_absolute() or not config.is_absolute():
    raise ValueError('Use absolute XDG directories.')
  apps = data / 'applications'
  mime = data / 'mime'
  settings = config / 'mimeapps.list'
  if settings.is_symlink():
    raise ValueError('Cannot safely edit a symlinked mimeapps.list.')
  for tool in ('update-desktop-database', 'update-mime-database'):
    if not which(tool):
      raise ValueError('Missing command ' + tool)
  old = settings.read_bytes().decode() if settings.exists() else ''
  new = defaults(old, install)
  desktop = f"""[Desktop Entry]
Type=Application
Name=HeySimp Open Companion
NoDisplay=true
Terminal=false
Exec="{executable}" %u
MimeType={MIME};{SCHEME};
"""
  files = {apps / APP: desktop, mime / 'packages/org.heysimp.OpenCompanion.xml': XML}
  for path, content in files.items():
    if path.is_symlink() or (path.exists() and path.read_bytes() != content.encode()):
      raise ValueError('A different registration already owns ' + str(path))
  if not install and not all(path.exists() for path in files):
    raise ValueError('The matching registration is missing. No settings changed.')
  if install:
    settings.parent.mkdir(parents=True, exist_ok=True)
    for path, content in files.items():
      if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open('x') as handle:
          handle.write(content)
  else:
    replace_settings(settings, old, new)
    for path in files:
      path.unlink()
  subprocess.run(['update-mime-database', mime], check=True)
  subprocess.run(['update-desktop-database', apps], check=True)
  if install:
    replace_settings(settings, old, new)


if __name__ == '__main__':
  parser = argparse.ArgumentParser(description=__doc__)
  parser.add_argument('action', choices=['install', 'remove'])
  parser.add_argument('electron', type=Path)
  args = parser.parse_args()
  try:
    change(args.electron, args.action == 'install')
  except (OSError, ValueError, subprocess.CalledProcessError) as problem:
    parser.exit(1, str(problem) + '\n')
