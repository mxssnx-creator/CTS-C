"""Contract checks for the offline, percentage-based stage tape projector."""
import csv
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path


@unittest.skipUnless(shutil.which('g++'), 'C++17 compiler required')
class WindowScreen(unittest.TestCase):
    def test_full_signed_grid_and_cash_units(self):
        with tempfile.TemporaryDirectory() as root:
            binary = Path(root) / 'screen'
            subprocess.run(['g++', '-std=c++17', Path(__file__).with_name('window-screen.cpp'),
                            '-o', binary], check=True)
            # Twelve earlier closes, followed by +2% on 50 and -1% on 200.
            tape = '24 40 60\n14 1.1\n' + ''.join(
                f'{2*i} {2*i+1} 1 1\n' for i in range(12))
            tape += '24 25 2 50\n26 27 -1 200\n'
            for stage, count in [('base', 3331), ('real', 1998)]:
                text = subprocess.check_output([binary, '--tapes', '12', stage, '--all'],
                                               input=tape, text=True)
                rows = list(csv.reader(text.splitlines()))
                self.assertEqual(len(rows), 2*count)
                self.assertEqual(len({tuple(r[:6]) for r in rows}), len(rows))
                self.assertEqual([float(v) for v in rows[0][-4:]], [2, 1, 1, 2])
                for i in range(1, 6):
                    for j in range(1, 6):
                        for sign in (-1, 1):
                            self.assertTrue(any(r[2:5] == [str(i*sign), str(j), '0'] for r in rows))
                            self.assertTrue(any(r[2:5] == [str(i*sign), '0', str(j)] for r in rows))
