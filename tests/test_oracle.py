import json
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
from scipy.io import wavfile

TEST_DIR = Path(__file__).resolve().parent
if str(TEST_DIR) not in sys.path:
    sys.path.insert(0, str(TEST_DIR))
from oracle import SR, process, process_wav
from parity_fixture import fixture
from dirac_to_hesuvi import DiagnosticError


class OracleInputNormalizationTests(unittest.TestCase):
    def test_prefix_noise_threshold_preserves_significant_audio_guard(self):
        samples, _, _ = fixture(6)
        samples=samples.astype(np.float64)
        samples[samples==0]=2e-5
        samples[92000,0]=6*2e-5
        _,report=process(samples,SR)
        self.assertEqual(report['shift_samples'],6)
        samples[92000,0]=15e-5
        with self.assertRaisesRegex(DiagnosticError,'noise threshold'):
            process(samples,SR)

    def test_integer_samples_are_normalized_like_reference_reader(self):
        samples, _, _ = fixture(6)
        pcm = np.rint(samples * 32768).astype(np.int16)
        normalized = pcm.astype(np.float64) / 32768
        actual, _ = process(pcm, SR)
        expected, _ = process(normalized, SR)
        np.testing.assert_array_equal(actual, expected)

    def test_process_wav_normalizes_integer_pcm(self):
        samples, _, _ = fixture(6)
        pcm = np.rint(samples * 32768).astype(np.int16)
        expected, _ = process(pcm, SR)
        with tempfile.TemporaryDirectory() as directory:
            directory = Path(directory)
            source, output, report = directory / "input.wav", directory / "output.wav", directory / "qa.json"
            wavfile.write(source, SR, pcm)
            process_wav(source, output, report)
            rate, written = wavfile.read(output)
            self.assertEqual(rate, SR)
            np.testing.assert_array_equal(written, expected)
            self.assertEqual(json.loads(report.read_text())["shift_samples"], 6)


if __name__ == "__main__":
    unittest.main()
