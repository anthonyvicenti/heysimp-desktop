"""Portable packaging checks with synthetic data. No executable is run."""
from io import BytesIO
from pathlib import Path
import struct
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

from windows import NAME, check_executable, check_runtime, verify, write_archive


class WindowsPackage(unittest.TestCase):
  def setUp(self):
    folder = TemporaryDirectory()
    self.addCleanup(folder.cleanup)
    self.path = Path(folder.name) / 'preview.zip'
    self.exe = b'MZ' + bytes(58) + struct.pack('<I', 64) + b'PE\0\0\x64\x86'
    with ZipFile(BytesIO(), 'w') as runtime:
      runtime.writestr('electron.exe', self.exe)
      runtime.writestr('LICENSE', b'license')
      runtime.writestr('resources/default_app.asar', b'default')
      self.expected = write_archive(self.path, runtime, {'resources/app/package.json': b'{}'})

  def test_runtime_and_layout(self):
    verify(self.path, self.expected)
    with ZipFile(self.path) as archive:
      self.assertCountEqual(archive.namelist(), [
        NAME + '/HeySimp.exe', NAME + '/LICENSE', NAME + '/resources/app/package.json'])
      self.assertEqual(archive.read(NAME + '/HeySimp.exe'), self.exe)
    with self.assertRaises(ValueError):
      check_runtime(BytesIO(b'wrong runtime'))
    with self.assertRaises(ValueError):
      check_executable(BytesIO(self.exe[:-2] + b'\x4c\x01'))

  def test_modified_contents(self):
    expected = dict(self.expected)
    expected[NAME + '/LICENSE'] = '0' * 64
    with self.assertRaisesRegex(ValueError, 'Archive mismatch'):
      verify(self.path, expected)
    with ZipFile(self.path, 'a') as archive:
      archive.writestr(NAME + '/resources/app/dist/overlay-input.node', b'unwanted')
    with self.assertRaisesRegex(ValueError, 'Unexpected archive contents'):
      verify(self.path, self.expected)


if __name__ == '__main__':
  unittest.main()
