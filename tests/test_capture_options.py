import contextlib
import csv
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
from scipy.io import wavfile

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
import dirac_to_hesuvi as d
from align_hrir import align_capture, DETECTION


class CaptureOptionTests(unittest.TestCase):
    def fixture(self,lfe_index=7):
        labels=list(d.ROUTING)
        labels.insert(lfe_index,'LFE')
        events=[{'label':label,'sample':(index+1)*48000} for index,label in enumerate(labels)]
        capture=np.zeros((480000,2))
        reference=np.zeros((1000,14))
        for event in events:
            capture[event['sample']+1300]=(.3,.15)
        for channels in d.ROUTING.values():
            reference[300,channels[0]]=.4
            reference[307,channels[1]]=.2
        return capture,reference,events

    def test_missing_lfe_at_each_source_position_and_weak_lfe(self):
        for position in range(8):
            for level in (0.,5e-8):
                with self.subTest(position=position,level=level):
                    capture,reference,events=self.fixture(position)
                    lfe=next(event for event in events if event['label']=='LFE')
                    capture[lfe['sample']+1300]=level
                    with self.assertRaises(d.DiagnosticError):
                        align_capture(capture,reference,events)
                    output,prefix,report=align_capture(capture,reference,events,allow_missing_lfe=True)
                    self.assertEqual(report['detection']['lfe_status'],'missing')
                    self.assertEqual(report['detection']['ignored_leading_events'],0)
                    self.assertFalse(report['leading_audio_override'])
                    self.assertEqual(next(row for row in report['events'] if row['label']=='LFE'),dict(lfe,detected=False))
                    self.assertEqual(report['alignment']['selected_shift_samples'],1000)
                    self.assertFalse(prefix.any())
                    for channels in d.ROUTING.values():
                        self.assertGreater(output[300,channels[0]],.7)

    def test_full_schedule_precedes_optional_missing_lfe(self):
        capture,reference,events=self.fixture()
        _,_,report=align_capture(capture,reference,events,True,True)
        self.assertEqual(report['detection']['lfe_status'],'detected')
        self.assertFalse(report['leading_audio_override'])

    def test_quiet_padding_retries_using_noise_near_strongest_response(self):
        capture,reference,events=self.fixture()
        padded=np.zeros((len(capture)*3,2))
        padded[:len(capture)]=capture
        active=padded[:412000]
        active[active==0]=2e-5
        padded[-6,0]=4e-4
        output,prefix,report=align_capture(padded,reference,events)
        diagnostics=report['detection']
        self.assertEqual(diagnostics['event_count'],8)
        self.assertEqual(diagnostics['median_abs_pair_noise'],0)
        self.assertEqual(diagnostics['effective_noise_floor'],2e-5)
        self.assertTrue(diagnostics['used_local_noise'])
        self.assertAlmostEqual(diagnostics['activity_threshold'],32*2e-5)
        self.assertEqual(report['alignment']['selected_shift_samples'],1000)
        self.assertFalse(report['leading_audio_override'])
        gain=report['extraction']['gain_scalar']
        for event in events[:-1]:
            start=event['sample']+1000
            channels=d.ROUTING[event['label']]
            np.testing.assert_array_equal(output[:,channels],(padded[start:start+24000]*gain).astype(np.float32))
            np.testing.assert_array_equal(prefix[:,channels],(padded[start-1024:start]*gain).astype(np.float32))
        rows,diagnostics=d.detect(padded,48000,dict(DETECTION,noise_multiplier=40))
        self.assertAlmostEqual(diagnostics['activity_threshold'],40*2e-5)
        self.assertTrue(all(row['noise_floor']==2e-5 for row in rows))

    def test_prefix_omissions_tolerate_only_estimated_capture_noise(self):
        capture,reference,events=self.fixture()
        capture[capture==0]=2e-5
        capture[92000,0]=6*2e-5
        _,_,report=align_capture(capture,reference,events)
        self.assertFalse(report['leading_audio_override'])
        self.assertFalse(report['detection']['used_local_noise'])
        self.assertEqual(report['detection']['effective_noise_floor'],2e-5)
        capture[92000,0]=15e-5
        with self.assertRaisesRegex(d.DiagnosticError,'SL: .*prefix archive'):
            align_capture(capture,reference,events,ignore_leading_audio=True)

    def test_local_noise_keeps_existing_seven_regions_and_higher_threshold(self):
        for event_count in (7,6):
            with self.subTest(event_count=event_count):
                capture,_,events=self.fixture()
                for event in events[event_count:]:
                    capture[event['sample']+1300]=0
                padded=np.zeros((len(capture)*3,2))
                padded[:len(capture)]=capture
                active=padded[:412000]
                active[active==0]=2e-5
                rows,diagnostics=d.detect(padded,48000,dict(DETECTION,activity_floor=.001))
                self.assertEqual(len(rows),event_count)
                self.assertEqual(diagnostics['activity_threshold'],.001)
                self.assertEqual(diagnostics['effective_noise_floor'],0)
                self.assertFalse(diagnostics['used_local_noise'])
                self.assertTrue(all(row['noise_floor']==0 for row in rows))

    def test_leading_event_override_preserves_waveforms(self):
        capture,reference,events=self.fixture()
        expected,prefix,_=align_capture(capture,reference,events)
        capture[12000]=(.2,.1)
        with self.assertRaises(d.DiagnosticError):align_capture(capture,reference,events)
        output,actual_prefix,report=align_capture(capture,reference,events,ignore_leading_audio=True)
        self.assertEqual(report['detection']['ignored_leading_events'],1)
        self.assertTrue(report['leading_audio_override'])
        np.testing.assert_array_equal(output,expected)
        np.testing.assert_array_equal(actual_prefix,prefix)

    def test_low_level_first_prefix_omission_requires_override(self):
        capture,reference,events=self.fixture()
        capture[40000]=5e-9
        with self.assertRaisesRegex(d.DiagnosticError,'prefix archive'):
            align_capture(capture,reference,events)
        _,_,report=align_capture(capture,reference,events,ignore_leading_audio=True)
        self.assertEqual(report['detection']['ignored_leading_events'],0)
        self.assertTrue(report['leading_audio_override'])
        self.assertEqual(report['ignored_leading_audio'][0]['end_exclusive'],47976)

    def test_other_direction_omissions_and_later_events_still_fail(self):
        for sample,value,error in [(90000,5e-9,'prefix archive'),(430000,.2,'schedule'),
                                   (120000,.2,'schedule')]:
            capture,reference,events=self.fixture()
            capture[sample]=value
            with self.subTest(sample=sample),self.assertRaisesRegex(d.DiagnosticError,error):
                align_capture(capture,reference,events,True,True)
        capture,reference,events=self.fixture()
        capture[events[2]['sample']+1300]=0
        with self.assertRaises(d.DiagnosticError):align_capture(capture,reference,events,True,True)

    def test_truncated_capture_cannot_claim_missing_lfe(self):
        capture,reference,events=self.fixture()
        capture=capture[:360000]
        with self.assertRaisesRegex(d.DiagnosticError,'does not cover'):
            align_capture(capture,reference,events,allow_missing_lfe=True)

    def test_late_reflection_and_tail_guards_remain_enabled(self):
        capture,reference,events=self.fixture()
        capture[events[0]['sample']+1700]=(.8,.4)
        with self.assertRaisesRegex(d.DiagnosticError,'ambiguous peak'):
            align_capture(capture,reference,events,True,True)
        capture,reference,events=self.fixture()
        capture[events[2]['sample']+26000]=.01
        with self.assertRaises(d.DiagnosticError):align_capture(capture,reference,events,True,True)

    def write_inputs(self,folder):
        capture,reference,events=self.fixture()
        channel_map=['FL','FR','FC','LFE','BL','BR','SL','SR']
        source=np.zeros((432000,8),np.int16)
        for event in events:source[event['sample'],channel_map.index(event['label'])]=32767
        # Match the CLI's verified bundled schedule.
        order=['FL','SL','BL','FC','FR','SR','BR','LFE']
        source[:]=0
        for index,label in enumerate(order):source[(index+1)*48000,channel_map.index(label)]=32767
        for name,samples in [('capture',capture),('reference',reference),('stimulus',source)]:
            wavfile.write(folder/(name+'.wav'),48000,samples.astype(np.float32) if name!='stimulus' else samples)
        return channel_map

    def test_align_batch_continues_and_protects_existing_artifacts(self):
        with tempfile.TemporaryDirectory() as temporary:
            folder=Path(temporary);self.write_inputs(folder)
            second=folder/'other';second.mkdir()
            (second/'capture.wav').write_bytes((folder/'capture.wav').read_bytes())
            output=folder/'out';output.mkdir()
            existing=output/'capture_aligned.json';existing.write_text('preserve')
            command=[sys.executable,str(ROOT/'align_hrir.py'),'--capture',
                     '--stimulus',str(folder/'stimulus.wav'),'--reference',str(folder/'reference.wav'),
                     '--batch',str(folder/'capture.wav'),str(folder/'missing.wav'),str(second/'capture.wav'),
                     '--output-dir',str(output)]
            result=subprocess.run(command,capture_output=True,text=True)
            self.assertEqual(result.returncode,2,result.stderr)
            self.assertEqual(existing.read_text(),'preserve')
            results=json.loads((output/'batch_results.json').read_text())['results']
            self.assertEqual([row['status'] for row in results],['failed','failed','passed'])
            self.assertTrue((output/'capture_2_aligned.wav').exists())
            self.assertFalse((output/'capture_aligned.wav').exists())

    def test_dirac_batch_continues_with_relative_capture_paths(self):
        with tempfile.TemporaryDirectory() as temporary:
            folder=Path(temporary);channel_map=self.write_inputs(folder)
            wavfile.write(folder/'apple.wav',48000,wavfile.read(folder/'capture.wav')[1])
            config=dict(json.loads((ROOT/'config.json').read_text()),stimulus='stimulus.wav',
                        apple='apple.wav',capture='unused.wav',source_channel_map=channel_map)
            (folder/'settings.json').write_text(json.dumps(config))
            out=folder/'out';out.mkdir();(out/'capture').mkdir()
            result=subprocess.run([sys.executable,str(ROOT/'dirac_to_hesuvi.py'),
                '--config','settings.json','--batch','capture.wav','missing.wav','capture.wav',
                '--output-dir','out','--allow-missing-lfe','--ignore-leading-audio'],
                cwd=folder,capture_output=True,text=True)
            self.assertEqual(result.returncode,2,result.stderr)
            results=json.loads((out/'batch_results.json').read_text())['results']
            self.assertEqual([row['status'] for row in results],['failed','failed','passed'])
            self.assertTrue((out/'capture_2'/'Far_HeSuVi_peak.wav').exists())
            self.assertFalse((out/'capture'/'qa.json').exists())

    def test_config_entrypoint_reports_missing_and_leading_audio(self):
        with tempfile.TemporaryDirectory() as temporary:
            folder=Path(temporary);channel_map=self.write_inputs(folder)
            rate,capture=wavfile.read(folder/'capture.wav')
            wavfile.write(folder/'apple.wav',rate,capture)
            capture[384000+1300]=0;capture[12000]=.2
            capture[40000]=5e-9
            wavfile.write(folder/'capture.wav',rate,capture)
            config=dict(json.loads((ROOT/'config.json').read_text()),stimulus='stimulus.wav',
                        apple='apple.wav',capture='capture.wav',source_channel_map=channel_map,
                        allow_missing_lfe=True,ignore_leading_audio=True)
            with patch.object(d,'plots'),contextlib.redirect_stdout(io.StringIO()),self.assertRaises(d.DiagnosticError):
                d.run(dict(config,allow_missing_lfe=False,ignore_leading_audio=False),folder,folder,False)
            candidates=json.loads((folder/'Far_detected_candidates.json').read_text())
            self.assertEqual(candidates['detection']['event_count'],8)
            self.assertEqual(len(candidates['candidates']),8)
            with patch.object(d,'plots'),contextlib.redirect_stdout(io.StringIO()):
                d.run(config,folder,folder,False)
            report=json.loads((folder/'qa.json').read_text())
            self.assertEqual(report['captures']['Apple']['detection']['lfe_status'],'detected')
            row=report['captures']['Far']
            self.assertEqual(row['detection']['lfe_status'],'missing')
            self.assertEqual(row['detection']['ignored_leading_events'],1)
            self.assertTrue(row['leading_audio_override'])
            with (folder/'events.csv').open(newline='') as source:
                lfe=next(row for row in csv.DictReader(source) if row['direction']=='LFE')
            self.assertEqual(lfe['Apple_onset'],'385300')
            self.assertEqual(lfe['Far_onset'],'')


if __name__=='__main__':unittest.main()
