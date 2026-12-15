import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch
from datetime import date
from pathlib import Path

from collect import month_windows, read_download, configuration, collect, collect_months, CollectError
from kdp_report import ReportError


class CollectTests(unittest.TestCase):
    def test_rolls_year_and_leap_month_without_inventing_a_daily_date(self):
        self.assertEqual(month_windows(date(2028, 3, 2)), [('2028-01', '2028-01-31'), ('2028-02', '2028-02-29'), ('2028-03', '2028-03-02')])
        self.assertEqual(month_windows(date(2026, 1, 2)), [('2025-11', '2025-11-30'), ('2025-12', '2025-12-31'), ('2026-01', '2026-01-02')])
        with self.assertRaises(CollectError): month_windows(date(2026, 1, 2), '2027-01')

    def test_reads_the_download_once_and_always_removes_the_local_file(self):
        with tempfile.TemporaryDirectory() as directory:
            raw = Path(directory) / 'raw.xlsx'
            raw.write_bytes(b'fixture')
            self.assertEqual(read_download(raw), (b'fixture', 'f16d05ec6b29248d2c61adb1e9263f78e4f7bace1b955014a2d17872cfe4064d'))
            self.assertFalse(raw.exists())
            raw.write_bytes(b'')
            with self.assertRaises(ReportError): read_download(raw)
            self.assertFalse(raw.exists())

    def test_collects_without_any_archive_folder_and_keeps_no_download(self):
        with tempfile.TemporaryDirectory() as directory:
            def download(lease, source, timeout):
                raw = Path(directory) / 'kdp.xlsx'
                raw.write_bytes(b'fixture')
                return {'path': str(raw)}
            client = Mock()
            client.run_source.side_effect = download
            windows = [('2026-11', '2026-11-30'), ('2026-12', '2026-12-16')]
            for parsed, state in [([], 'empty'), (ReportError('KDP_REPORT_INVALID'), 'failed')]:
                with patch.dict('sys.modules', {'agent_browser': SimpleNamespace(BrowserClient=lambda **kwargs: client)}), patch('collect.parse_report', **({'side_effect': parsed} if isinstance(parsed, Exception) else {'return_value': parsed})):
                    result = collect_months(SimpleNamespace(dry_run=True, session=None), None, windows, None)
                self.assertEqual([row['state'] for row in result['results']], [state, state])
                self.assertEqual(list(Path(directory).iterdir()), [])
                self.assertNotIn('archive', result['results'][0])

    def test_reads_registered_environment_as_data_and_rejects_token_redirect_target(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'test.env'
            path.write_text('export INTERNAL_ADMIN_TOKEN="fixture-token"\nBACKOFFICE_URL=https://backoffice.vzyx.xyz\n')
            self.assertEqual(configuration(path), ('https://backoffice.vzyx.xyz', 'fixture-token'))
            path.write_text('INTERNAL_ADMIN_TOKEN=fixture\nBACKOFFICE_URL=https://example.com\n')
            with self.assertRaises(CollectError): configuration(path)

    def test_auth_failure_marks_current_month_even_if_the_first_old_month_fails(self):
        client = Mock()
        client.run_source.return_value = {'errorCode': 'KDP_AUTH_REQUIRED'}
        with patch.dict('sys.modules', {'agent_browser': SimpleNamespace(BrowserClient=lambda **kwargs: client)}):
            result = collect(SimpleNamespace(since=None, dry_run=True, session=None))
        self.assertFalse(result['ok'])
        self.assertEqual(len(result['results']), 3)
        self.assertTrue(all(row['state'] == 'needs_input' for row in result['results']))
        client.release.assert_called_once()


if __name__ == '__main__':
    unittest.main()

class BatchResultTests(unittest.TestCase):
    def test_one_batch_id_tracks_start_and_verified_finish(self):
        with patch('collect.configuration', return_value=('https://backoffice.vzyx.xyz', 'fixture')), patch('collect.api', return_value={'ok': True}) as api_mock, patch('collect.collect_months', return_value={'ok': True, 'results': [{'state': 'observed'}, {'state': 'empty'}, {'state': 'empty'}]}):
            self.assertTrue(collect(SimpleNamespace(since=None, dry_run=False, session=None))['ok'])
        batches = [call.kwargs['payload']['run'] for call in api_mock.call_args_list if call.kwargs.get('path')]
        self.assertEqual([run['status'] for run in batches], ['running', 'succeeded'])
        self.assertEqual(batches[0]['id'], batches[1]['id'])
        self.assertEqual(batches[1]['verified'], 3)

    def test_exception_records_failure_without_inventing_verified_months(self):
        with patch('collect.configuration', return_value=('https://backoffice.vzyx.xyz', 'fixture')), patch('collect.api', return_value={'ok': True}) as api_mock, patch('collect.collect_months', side_effect=CollectError('KDP_READBACK_MISMATCH')):
            with self.assertRaises(CollectError): collect(SimpleNamespace(since=None, dry_run=False, session=None))
        batches = [call.kwargs['payload']['run'] for call in api_mock.call_args_list if call.kwargs.get('path')]
        self.assertEqual(batches[-1]['status'], 'failed')
        self.assertEqual(batches[-1]['verified'], 0)
        self.assertEqual(batches[-1]['errorCode'], 'KDP_READBACK_MISMATCH')
