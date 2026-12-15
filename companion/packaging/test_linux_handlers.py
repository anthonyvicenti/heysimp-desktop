"""Exercise real desktop dispatch without starting Electron or accessing personal settings."""
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
import unittest


SCRIPT = Path(__file__).resolve().with_name('linux_handlers.py')
APP = 'org.heysimp.OpenCompanion.desktop'
MIME = 'application/x-heysimp-module'
SCHEME = 'x-scheme-handler/heysimp'
# The first process stays alive while the second receives the next Gio handoff.
DUMMY = """#!/usr/bin/python3
import json, os, sys, time
os.close(1)
os.close(2)
from pathlib import Path
home = Path(os.environ['HOME'])
first = home / 'waiting'
warm = first.exists()
if not warm:
  first.touch()
(home / ('warm' if warm else 'cold')).write_text(json.dumps(sys.argv[1:]))
if not warm:
  for _ in range(200):
    if (home / 'warm').exists():
      break
    time.sleep(0.025)
  first.unlink(missing_ok=True)
"""


class LinuxHandlers(unittest.TestCase):
  def setUp(self):
    directory = TemporaryDirectory(prefix='heysimp-handlers-')
    self.addCleanup(directory.cleanup)
    self.home = Path(directory.name)
    self.env = {
      'HOME': str(self.home), 'LANG': 'C.UTF-8', 'PATH': '/usr/bin:/bin',
      'GIO_USE_VFS': 'local', 'GSETTINGS_BACKEND': 'memory', 'DBUS_SESSION_BUS_ADDRESS': 'disabled:',
      'TMPDIR': str(self.home), 'PYTHONDONTWRITEBYTECODE': '1',
    }
    for key in ('DATA_HOME', 'CONFIG_HOME', 'CACHE_HOME', 'STATE_HOME', 'RUNTIME_DIR', 'DATA_DIRS', 'CONFIG_DIRS'):
      path = self.home / key
      path.mkdir(mode=0o700)
      self.env['XDG_' + key] = str(path)
    self.executable = self.home / 'Open Companion' / 'electron'
    self.executable.parent.mkdir()
    self.executable.write_text(DUMMY)
    self.executable.chmod(0o700)
    self.apps = self.home / 'DATA_HOME' / 'applications'
    self.apps.mkdir()
    self.settings = self.home / 'CONFIG_HOME' / 'mimeapps.list'
    self.desktop = self.apps / APP

  def command(self, *argv, success=True):
    result = subprocess.run(argv, env=self.env, cwd=self.home, stdout=subprocess.PIPE,
      stderr=subprocess.PIPE, text=True, timeout=10)
    self.assertEqual(result.returncode == 0, success, result.stderr)
    return result.stdout

  def register(self, action, success=True):
    self.command(sys.executable, '-B', SCRIPT, action, self.executable, success=success)

  def launch(self, scenario, argument):
    self.command('gio', 'open', str(argument))
    outcome = self.home / scenario
    for _ in range(100):
      if outcome.exists() and outcome.stat().st_size:
        self.assertEqual(json.loads(outcome.read_text()), [str(argument)])
        return
      time.sleep(0.02)
    self.fail('No handler dispatch for ' + scenario)

  def handoffs(self, cold, warm):
    self.launch('cold', cold)
    self.assertTrue((self.home / 'waiting').exists())
    self.launch('warm', warm)
    for _ in range(100):
      if not (self.home / 'waiting').exists():
        break
      time.sleep(0.02)
    self.assertFalse((self.home / 'waiting').exists())

  def test_cold_link_and_warm_file_with_empty_profile(self):
    self.register('install')
    sample = self.home / 'Soup for two.heymod'
    sample.write_text('{"example":true}')
    self.handoffs('heysimp://module/example.kitchen.cooking?version=1.0.0', sample)
    self.register('remove')

  def test_cold_file_and_warm_link_with_prior_defaults(self):
    previous = self.apps / 'previous.desktop'
    previous.write_text('[Desktop Entry]\nType=Application\nName=Previous\nExec=/bin/false %u\n'
      'MimeType=' + MIME + ';' + SCHEME + ';\n')
    old = '# keep\n[Default Applications]\n' + MIME + '=previous.desktop;\n' + SCHEME + '=previous.desktop;\n'
    self.settings.write_text(old)
    self.register('install')
    self.register('install')
    self.command('desktop-file-validate', self.desktop)
    sample = self.home / 'A close finish.heymod'
    sample.write_text('{"example":true}')
    self.assertIn(MIME, self.command('gio', 'info', '-a', 'standard::content-type', sample))
    for key in (MIME, SCHEME):
      self.assertIn(APP, self.command('gio', 'mime', key).splitlines()[0])
    self.handoffs(sample, 'heysimp://module/example.studio.battlegrounds?version=1.0.0')
    self.register('remove')
    self.assertEqual(self.settings.read_text(), old)
    self.assertFalse(self.desktop.exists())
    for key in (MIME, SCHEME):
      self.assertIn(previous.name, self.command('gio', 'mime', key).splitlines()[0])

  def test_rejects_registration_collisions_and_retains_later_user_choice(self):
    self.desktop.write_text('Another app')
    self.register('install', success=False)
    self.assertEqual(self.desktop.read_text(), 'Another app')
    self.assertFalse(self.settings.exists())
    self.desktop.unlink()
    self.register('install')
    self.settings.write_text('[Default Applications]\n' + SCHEME + '=later.desktop;\n')
    self.register('remove')
    self.assertEqual(self.settings.read_text(), '[Default Applications]\n' + SCHEME + '=later.desktop;\n')

  def test_fresh_install_rejects_modified_registration_and_removes_own_entries(self):
    self.register('install')
    defaults = self.settings.read_bytes()
    installed = self.desktop.read_bytes()
    self.desktop.write_text('Changed externally')
    self.register('remove', success=False)
    self.assertEqual(self.desktop.read_text(), 'Changed externally')
    self.assertEqual(self.settings.read_bytes(), defaults)
    self.desktop.write_bytes(installed)
    self.register('remove')
    self.assertFalse(self.settings.exists())
    self.assertFalse(self.desktop.exists())
    existing = '# local\n[Added Associations]\ntext/plain=previous.desktop;\n'
    self.settings.write_text(existing)
    self.register('install')
    self.register('remove')
    self.assertEqual(self.settings.read_text(), existing)


if __name__ == '__main__':
  unittest.main(verbosity=2)
